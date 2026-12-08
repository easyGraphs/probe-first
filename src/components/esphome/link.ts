/**
 * The page's side of the Home Assistant bridge (server/esphome.mjs).
 *
 * A simulated device reports what it is and every change of state with a POST, and receives
 * commands from Home Assistant over a server-sent event stream. The stream doubles as the device's
 * presence: the bridge takes the device offline when it closes. Devices are not told when the
 * simulation stops, so a link closes itself when its device has not run for a moment.
 */
export interface Description {
  name: string;
  friendlyName: string;
  model: string;
  entities: { type: string; id: string; name: string; deviceClass?: string; unit?: string; decimals?: number; dimmable?: boolean }[];
  states: Record<string, unknown>;
}

export interface Command {
  id: string;
  state?: boolean;
  brightness?: number;
}

export type LinkStatus =
  | { kind: 'off' }
  /** No bridge behind this page (the hosted site, a static build). */
  | { kind: 'unavailable'; reason: string }
  | { kind: 'online'; port: number; addresses: string[]; clients: number; discoverable: boolean };

export interface Link {
  /** Sends the device's description and states; coalesces bursts into one request. */
  publish(description: Description): void;
  /** The device calls this whenever it runs, to stay online. */
  alive(): void;
  onCommand: ((command: Command) => void) | null;
}

const OFF: LinkStatus = { kind: 'off' };
/** Identifies this page to the bridge, which lets only one page at a time simulate a device name. */
const session = Math.random().toString(36).slice(2);
const statuses = new Map<string, LinkStatus>();
const listeners = new Set<() => void>();

function setStatus(name: string, status: LinkStatus) {
  statuses.set(name, status);
  for (const l of listeners) l();
}
/** For useSyncExternalStore: the bridge status of the device with this name. */
export const linkStatus = (name: string): LinkStatus => statuses.get(name) ?? OFF;
export function subscribeLinkStatus(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

class BridgeLink implements Link {
  onCommand: ((command: Command) => void) | null = null;
  private events: EventSource | null = null;
  private last: Description | null = null;
  private pending = false;
  private sending = false;
  private ran = false;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  /** Set when there is no bridge; nothing is tried again until the page is reloaded. */
  private dead = false;
  private retryAt = 0;

  constructor(private name: string) {}

  publish(description: Description) {
    this.last = description;
    this.pending = true;
    this.alive();
    if (this.watchdog && !this.sending) void this.send();
  }

  alive() {
    this.ran = true;
    if (this.watchdog || this.dead || Date.now() < this.retryAt) return;
    // Two quiet seconds mean the simulation was stopped or paused: unplug the device.
    this.watchdog = setInterval(() => {
      if (this.ran) return void (this.ran = false);
      this.close();
    }, 2000);
    // Back after a stop: describe the device again, which brings it online.
    if (this.last) {
      this.pending = true;
      if (!this.sending) void this.send();
    }
  }

  private async send() {
    this.sending = true;
    try {
      while (this.pending && !this.dead && this.last) {
        this.pending = false;
        const res = await fetch('/api/esphome/device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...this.last, session }),
        });
        if (!res.headers.get('content-type')?.includes('json')) {
          this.dead = true;
          throw new Error('This page has no bridge. Run Probe First on your own machine with "npm run dev".');
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!this.watchdog) return; // stopped while the request was under way
        setStatus(this.name, { kind: 'online', ...data });
        if (!this.events) this.listen();
      }
    } catch (e) {
      this.close();
      setStatus(this.name, { kind: 'unavailable', reason: e instanceof Error ? e.message : String(e) });
      // Anything but a missing bridge may pass (the dev server restarting): alive() tries again later.
      this.retryAt = Date.now() + 5000;
    } finally {
      this.sending = false;
    }
  }

  private listen() {
    const events = new EventSource(`/api/esphome/events?name=${encodeURIComponent(this.name)}&session=${session}`);
    this.events = events;
    events.addEventListener('command', (e) => this.onCommand?.(JSON.parse((e as MessageEvent).data)));
    events.addEventListener('status', (e) => {
      if (this.events === events) setStatus(this.name, { kind: 'online', ...JSON.parse((e as MessageEvent).data) });
    });
    // The bridge forgot the device (dev server restarted): describe it again, which reconnects.
    events.onerror = () => {
      if (this.events !== events) return;
      events.close();
      this.events = null;
      setTimeout(() => this.watchdog && this.last && this.publish(this.last), 1000);
    };
  }

  private close() {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.events?.close();
    this.events = null;
    setStatus(this.name, OFF);
  }
}

const links = new Map<string, Link>();
let factory: ((name: string) => Link | null) | null = null;

/** Tests put a stand-in here; pass null to restore the real bridge. */
export function setLinkFactory(f: typeof factory) {
  factory = f;
  links.clear();
}

/** The link for a device name, or null where there is no browser (tests, scripts). */
export function linkFor(name: string): Link | null {
  if (factory) return factory(name);
  if (typeof EventSource === 'undefined' || typeof fetch === 'undefined') return null;
  let link = links.get(name);
  if (!link) links.set(name, (link = new BridgeLink(name)));
  return link;
}
