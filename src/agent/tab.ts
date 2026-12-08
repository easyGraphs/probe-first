/**
 * The editor tab's side of the link to an agent (server/agent-link.mjs). While linked, the agent's
 * tools run here, on the design and the simulation the user is looking at: an edit goes through the
 * store like one made by hand, so it can be undone and a running simulation carries on with it.
 *
 * Loaded only when the user connects, so the editor does not carry it otherwise.
 */
import type { Design } from '../core/types';
import type { Engine } from '../sim/engine';
import { applyDesign, getEngine, liveView, replaceDesign, resetSimulation, startSimulation, stopSimulation, updateParams, useStore } from '../store';
import { Workspace, type Host } from './workspace';

/** Timers are slowed to one a second in a hidden tab; a message is not. */
const nextTask = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(0);
  });
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const host: Host = {
  where: 'In the editor tab the user has open: they see every change as it happens and may edit too.',
  design: () => useStore.getState().design,
  apply: applyDesign,
  replace: replaceDesign,
  poke: (part, patch) => updateParams(part, patch, false),
  engine: getEngine,
  // A hidden tab draws no frames, so what the last frame showed is stale there.
  view: (part) => (document.hidden ? getEngine()?.view(part) : liveView(part)),
  async start() {
    await startSimulation();
    if (!getEngine()) throw new Error(useStore.getState().notice ?? 'The simulation did not start.');
  },
  stop: stopSimulation,
  reset: resetSimulation,
  async advance(engine: Engine, end: number, waitMs: number) {
    const started = performance.now();
    while (getEngine() === engine && engine.time < end - 1e-12 && !engine.fault && performance.now() - started < waitMs) {
      if (document.hidden) {
        // A hidden tab draws no frames, so its simulation stands still: step it from here instead.
        engine.advance(end - engine.time, 50);
        await nextTask();
      } else {
        await wait(30); // the editor's own frames advance it, in real time
      }
    }
  },
};

export type LinkState = { state: 'waiting' } | { state: 'working'; tool: string } | { state: 'closed'; why: string };

const post = (path: string, body: unknown) =>
  fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** The agent's own circuit, if it has built one without a tab; null if it has none or there is no agent endpoint. */
export async function agentDesign(): Promise<Design | null> {
  const res = await fetch('/api/agent/state');
  return res.ok ? ((await res.json()).design ?? null) : null;
}

/** Links this tab to the agent endpoint. Returns what ends the link. */
export function openLink(report: (state: LinkState) => void): () => void {
  const tab = crypto.randomUUID();
  const workspace = new Workspace(host);
  const stream = new EventSource(`/api/agent/events?tab=${tab}`);
  let queue = Promise.resolve();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // The server keeps the circuit as last shown, to carry on with when this tab goes.
  const show = () => void post('/api/agent/design', { tab, design: useStore.getState().design }).catch(() => {});
  const unsubscribe = useStore.subscribe((now, before) => {
    if (now.design === before.design) return;
    clearTimeout(timer);
    timer = setTimeout(show, 400);
  });

  const close = (why?: string) => {
    if (closed) return;
    closed = true;
    stream.close();
    unsubscribe();
    clearTimeout(timer);
    if (why) report({ state: 'closed', why });
  };

  stream.onopen = () => {
    show(); // also after the stream was lost and found again
    report({ state: 'waiting' });
  };
  stream.onmessage = (message) => {
    const event = JSON.parse(message.data);
    if (event.type === 'replaced') return close('Another tab was connected to the agent in place of this one.');
    if (event.type !== 'call') return;
    // One at a time, in the order they came.
    queue = queue.then(async () => {
      if (closed) return;
      report({ state: 'working', tool: event.tool });
      let answer: object;
      try {
        answer = { result: (await workspace.call(event.tool, event.args)) ?? null };
      } catch (e) {
        answer = { error: e instanceof Error ? e.message : String(e) };
      }
      await post('/api/agent/reply', { tab, id: event.id, ...answer }).catch(() => {});
    });
  };
  stream.onerror = () => {
    // The browser retries by itself unless the server refused outright.
    if (stream.readyState === EventSource.CLOSED) close('The link to the agent endpoint was lost.');
  };
  return () => close();
}
