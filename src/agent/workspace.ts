/**
 * A circuit an agent works on without a browser: the design, edits to it, and a simulation of it.
 *
 * This is everything the MCP endpoint (server/mcp.mjs) offers, as plain methods that take and
 * return JSON, so it can be tested without the protocol around it. It uses the same registry,
 * netlist and engine as the editor.
 */
import type { ComponentDefinition, Exceeded } from '../core/component';
import { normalizeDesign } from '../core/design';
import { formatSI, parseSI } from '../core/geometry';
import { buildNetlist, GROUND, pinKey } from '../core/netlist';
import { getComponent, listComponents } from '../core/registry';
import type { Design, Part, PinRef } from '../core/types';
import { Engine } from '../sim/engine';
import { traceStats } from '../sim/trace';
import { arrange, layoutFaults, tidy } from './layout';
import { picture } from './picture';

/** One step of an edit. Pins are written "U1.D13". */
export type Operation =
  | { op: 'add'; type: string; id?: string; params?: Record<string, unknown> }
  | { op: 'remove'; part: string }
  | { op: 'set'; part: string; params: Record<string, unknown> }
  | { op: 'connect'; a: string; b: string }
  | { op: 'disconnect'; a: string; b?: string }
  | { op: 'rename'; part: string; to: string };

/** Something done at a moment of a run: operate a part, type into a serial console, take a reading. */
export interface ScriptStep {
  /** Seconds from the start of the run. */
  at: number;
  set?: { part: string; params: Record<string, unknown> };
  send?: { part: string; text: string };
  measure?: { pins?: string[]; parts?: string[]; window?: number };
}

/** How many times during a run the parts are asked whether they are within their ratings. */
const LIMIT_CHECKS = 20;

/** Longest simulated time one run call covers, and the longest it may take in real time. */
const MAX_RUN_SECONDS = 60;
const MAX_WAIT_MS = 30_000;
/** A run is worked off in slices, so the server it runs in keeps answering. */
const SLICE_MS = 100;
const SERIAL_TAIL = 2000;
/** Parts with more pins than this are chips, whose unused pins are not reported one by one. */
const MAX_PINS_CHECKED = 4;
/** Params that hold what a build produced; reported by size, not by content. */
const BULKY = 400;

const copy = <T>(value: T): T => structuredClone(value);
const round = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(6)) : v);
const yieldToServer = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function nextId(prefix: string, parts: Part[]): string {
  const used = new Set(parts.map((p) => p.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function describePart(def: ComponentDefinition) {
  return {
    type: def.type,
    name: def.name,
    category: def.category,
    about: def.hint,
    pins: def.pins.map((p) => (p.label && p.label !== p.id ? `${p.id} (${p.label})` : p.id)),
    params: Object.keys(def.defaults).map((key) => {
      const param = def.params.find((p) => p.key === key);
      const value = def.defaults[key];
      return {
        key,
        ...(param && { label: param.label, ...(param.unit && { unit: param.unit }), ...(param.options && { options: param.options }) }),
        default: typeof value === 'string' && value.length > BULKY ? `(${value.length} characters)` : value,
      };
    }),
  };
}

/**
 * Where the circuit lives and what simulates it. The tools are the same either way: with no
 * browser it is held here in memory (MemoryHost); with an editor tab linked it is the tab's own
 * design and simulation (src/agent/tab.ts), so the agent works on what the user sees.
 */
export interface Host {
  /** Told to the agent with the design, so it knows whether somebody is watching. */
  readonly where: string;
  design(): Design;
  /** Puts a changed design in place: one undo step in the editor. A running simulation carries on. */
  apply(design: Design): void;
  /** Puts a different design in place, stopping the simulation. */
  replace(design: Design): void;
  /** Changes a part's params the way a hand on the part does: no undo step of its own. */
  poke(part: string, patch: Record<string, unknown>): void;
  engine(): Engine | null;
  /** What a part's device shows right now. */
  view(part: string): unknown;
  /** Builds firmware that is new or edited, then starts. Throws what the compiler said. */
  start(): Promise<void>;
  stop(): void;
  reset(): void;
  /** Lets `engine` run until its time is `end`, for at most `waitMs` of real time. */
  advance(engine: Engine, end: number, waitMs: number): Promise<void>;
}

export class MemoryHost implements Host {
  readonly where = 'Held by the server; no editor tab is connected, so nobody sees it until it is exported or a tab connects.';
  private current: Design = { parts: [], wires: [] };
  private running: Engine | null = null;

  design = () => this.current;
  engine = () => this.running;
  apply(design: Design) {
    this.current = design;
    this.running?.load(design);
  }
  replace(design: Design) {
    this.running = null;
    this.current = normalizeDesign(design);
  }
  poke(id: string, patch: Record<string, unknown>) {
    this.apply({ ...this.current, parts: this.current.parts.map((p) => (p.id === id ? { ...p, params: { ...p.params, ...patch } } : p)) });
  }
  view = (id: string) => this.running?.view(id);
  async start() {
    for (const part of this.current.parts) {
      const prepare = getComponent(part.type)?.prepare;
      if (!prepare) continue;
      try {
        const patch = await prepare(part);
        if (patch) Object.assign(part.params, patch);
      } catch (e) {
        throw new Error(`${part.id} could not be built:\n${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.running = new Engine(this.current);
  }
  stop() {
    this.running = null;
  }
  reset() {
    this.running?.reset();
  }
  async advance(engine: Engine, end: number, waitMs: number) {
    const started = performance.now();
    // The engine may have been replaced by a stop or an import while this call was waiting its turn.
    while (this.running === engine && engine.time < end - 1e-12 && !engine.fault && performance.now() - started < waitMs) {
      engine.advance(end - engine.time, SLICE_MS);
      await yieldToServer();
    }
  }
}

const short = (value: unknown) => (typeof value === 'string' && value.length > 40 ? `(${value.length} characters)` : JSON.stringify(value));

/** What differs between two states of a circuit, in words. Moves and held buttons are left out. */
export function changes(before: Design, after: Design): string[] {
  if (before === after) return [];
  const out: string[] = [];
  const old = new Map(before.parts.map((p) => [p.id, p]));
  const now = new Set(after.parts.map((p) => p.id));
  for (const part of after.parts) {
    const was = old.get(part.id);
    if (!was || was.type !== part.type) {
      out.push(`added ${part.id} (${part.type})`);
      continue;
    }
    const held = new Set(getComponent(part.type)?.transient ?? []);
    const keys = Object.keys(part.params).filter((k) => !held.has(k) && JSON.stringify(was.params[k]) !== JSON.stringify(part.params[k]));
    if (keys.length) out.push(`changed ${part.id}: ${keys.map((k) => `${k} = ${short(part.params[k])}`).join(', ')}`);
  }
  for (const part of before.parts) if (!now.has(part.id)) out.push(`removed ${part.id}`);
  const name = (w: Design['wires'][number]) => [pinKey(w.a.part, w.a.pin), pinKey(w.b.part, w.b.pin)].sort().join(' and ');
  const had = new Set(before.wires.map(name));
  const has = new Set(after.wires.map(name));
  for (const w of after.wires) if (!had.has(name(w))) out.push(`connected ${name(w)}`);
  // The wires of a removed part went with it; only wires taken out on their own are news.
  for (const w of before.wires) if (!has.has(name(w)) && now.has(w.a.part) && now.has(w.b.part)) out.push(`disconnected ${name(w)}`);
  return out;
}

export class Workspace {
  /** The circuit as this agent last saw it, to tell it what somebody else changed since. */
  private seen: Design;

  constructor(private host: Host = new MemoryHost()) {
    this.seen = host.design();
  }

  get design(): Design {
    return this.host.design();
  }
  private get engine(): Engine | null {
    return this.host.engine();
  }

  /** The user's edits since the last time this was asked. */
  private news() {
    const list = changes(this.seen, this.design);
    this.seen = this.design;
    return list.length ? { changedByUser: list } : {};
  }

  private put(design: Design) {
    this.host.apply(design);
    this.seen = this.design;
  }

  /** A tool by its name in the protocol (server/mcp.mjs), so the server and a linked tab answer alike. */
  async call(tool: string, args: any = {}): Promise<unknown> {
    switch (tool) {
      case 'find_parts':
        return this.findParts(args);
      case 'get_design':
        return this.describe();
      case 'edit':
        return this.edit(args.operations);
      case 'tidy':
        return this.tidy();
      case 'picture':
        return this.picture();
      case 'set_firmware':
        return this.setFirmware(args);
      case 'simulate':
        return this.simulate(args.action);
      case 'run':
        return this.run(args);
      case 'measure':
        return this.measure(args);
      case 'export_design':
        return this.exportDesign();
      case 'import_design':
        return this.importDesign(args.design);
      default:
        throw new Error(`There is no tool "${tool}".`);
    }
  }

  /**
   * The component library. Without arguments: every part in one line each. With `query` (words
   * matched against type, name, category and description) or exact `types`: pins and parameters too.
   */
  findParts({ query, types }: { query?: string; types?: string[] } = {}) {
    const all = listComponents();
    if (!query && !types?.length) {
      return { parts: all.map((d) => `${d.type}: ${d.name} [${d.category}]`), note: 'Ask with query or types for pins and parameters.' };
    }
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matches = all.filter(
      (d) =>
        types?.includes(d.type) ||
        (words.length > 0 && words.every((w) => `${d.type} ${d.name} ${d.category} ${d.hint}`.toLowerCase().includes(w))),
    );
    const unknown = (types ?? []).filter((t) => !getComponent(t));
    return { parts: matches.map(describePart), ...(unknown.length && { unknown }) };
  }

  /** The circuit as parts and nets, with what is wrong with its wiring. */
  describe() {
    const news = this.news();
    const { design } = this;
    const netlist = buildNetlist(design);
    const nets = new Map<number, string[]>();
    const open: string[] = [];
    for (const part of design.parts) {
      const def = getComponent(part.type);
      if (!def || def.ground) continue;
      for (const pin of def.pins) {
        const key = pinKey(part.id, pin.id);
        const node = netlist.nodeOf.get(key)!;
        if (!nets.has(node)) nets.set(node, []);
        nets.get(node)!.push(key);
      }
    }
    const named: Record<string, string[]> = {};
    let n = 0;
    for (const [node, pins] of nets) {
      if (node !== GROUND && pins.length === 1 && !this.wired(pins[0])) open.push(pins[0]);
      else named[node === GROUND ? 'GND' : `N${++n}`] = pins;
    }
    return {
      parts: design.parts.map((part) => {
        const def = getComponent(part.type);
        const params: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(part.params)) {
          params[key] = typeof value === 'string' && value.length > BULKY ? `(${value.length} characters)` : value;
        }
        return { id: part.id, type: part.type, ...(def ? {} : { problem: 'unknown part type' }), ...(Object.keys(params).length && { params }) };
      }),
      nets: named,
      warnings: this.wiringWarnings(open),
      simulating: !!this.engine,
      where: this.host.where,
      ...news,
    };
  }

  private wired(key: string) {
    return this.design.wires.some((w) => pinKey(w.a.part, w.a.pin) === key || pinKey(w.b.part, w.b.pin) === key);
  }

  private wiringWarnings(open: string[]): string[] {
    const { design } = this;
    const warnings: string[] = [];
    if (design.parts.length && !design.parts.some((p) => getComponent(p.type)?.ground)) {
      warnings.push('No ground: add a "gnd" part, or no voltage has a reference.');
    }
    // A part with nothing connected is more likely forgotten than deliberate; name it once, not pin by pin.
    const loose = design.parts.filter((p) => {
      const def = getComponent(p.type);
      return def && !def.ground && def.pins.length > 0 && def.pins.every((pin) => open.includes(pinKey(p.id, pin.id)));
    });
    if (loose.length) warnings.push(`Not connected to anything: ${loose.map((p) => p.id).join(', ')}.`);
    // On a chip, pins left free are normal; on a part with a few pins, each one is there to be used.
    const small = new Set(design.parts.filter((p) => (getComponent(p.type)?.pins.length ?? 0) <= MAX_PINS_CHECKED).map((p) => p.id));
    const rest = open.filter((key) => small.has(key.slice(0, key.indexOf('.'))) && !loose.some((p) => key.startsWith(`${p.id}.`)));
    if (rest.length) warnings.push(`Unconnected pins: ${rest.join(', ')}.`);
    return warnings;
  }

  private ref(text: string, design: Design): PinRef {
    const dot = String(text).indexOf('.');
    const part = design.parts.find((p) => p.id === String(text).slice(0, dot));
    const pin = String(text).slice(dot + 1);
    if (dot < 1) throw new Error(`"${text}" is not a pin; write it as Part.Pin, for example U1.D13.`);
    if (!part) throw new Error(`"${text}": there is no part "${String(text).slice(0, dot)}".`);
    const def = getComponent(part.type);
    if (!def || def.pins.some((p) => p.id === pin)) return { part: part.id, pin };
    // A chip's pins are also known by what is printed beside them: the Uno's PB5 is "D13", PC0 is "A0".
    const printed = def.pins.filter((p) => p.label?.split(/\s+/).includes(pin));
    if (printed.length === 1) return { part: part.id, pin: printed[0].id };
    const names = def.pins.map((p) => (p.label && p.label !== p.id ? `${p.id} (${p.label})` : p.id));
    throw new Error(`${part.id} (${part.type}) has no pin "${pin}". Its pins: ${names.join(', ')}.`);
  }

  private params(def: ComponentDefinition, given: Record<string, unknown>, where: string) {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(given ?? {})) {
      if (!(key in def.defaults)) {
        throw new Error(`${where}: ${def.type} has no parameter "${key}". It has: ${Object.keys(def.defaults).join(', ') || 'none'}.`);
      }
      const param = def.params.find((p) => p.key === key);
      let value = raw;
      // "4.7k" and "100n" are how values are written everywhere else.
      if (typeof def.defaults[key] === 'number' && typeof raw === 'string') {
        value = parseSI(raw);
        if (value === null) throw new Error(`${where}: "${raw}" is not a number for "${key}".`);
      }
      if (param?.options && !param.options.includes(String(value))) {
        throw new Error(`${where}: "${key}" must be one of ${param.options.join(', ')}.`);
      }
      out[key] = value;
    }
    return out;
  }

  /**
   * Applies the operations in order, all or none. On a mistake the error names the step, and the
   * circuit is left as it was. New parts are then given a place beside what they connect to and
   * new wires a path; nothing that was already on the sheet moves.
   */
  edit(operations: Operation[]) {
    if (!Array.isArray(operations) || operations.length === 0) throw new Error('Give at least one operation.');
    // Taken before the edit, so the user's changes are not mistaken for this one's.
    const before = this.design;
    const design = copy(this.design);
    const added: string[] = [];
    const wired: string[] = [];
    operations.forEach((step, index) => {
      const where = `Step ${index + 1} (${step?.op})`;
      const find = (id: string) => {
        const part = design.parts.find((p) => p.id === id);
        if (!part) throw new Error(`${where}: there is no part "${id}".`);
        return part;
      };
      try {
        switch (step?.op) {
          case 'add': {
            const def = getComponent(step.type);
            if (!def) throw new Error(`there is no part type "${step.type}". Use find_parts to see the library.`);
            const id = step.id ?? nextId(def.prefix, design.parts);
            if (!/^[A-Za-z][\w-]{0,15}$/.test(id)) throw new Error(`"${id}" is not usable as a name: a letter, then letters, digits, _ or -.`);
            if (design.parts.some((p) => p.id === id)) throw new Error(`there is already a part "${id}".`);
            const params = { ...def.defaults, ...this.params(def, step.params ?? {}, where) };
            design.parts.push({ id, type: def.type, x: 0, y: 0, rot: 0, params });
            added.push(id);
            break;
          }
          case 'remove': {
            const part = find(step.part);
            design.parts = design.parts.filter((p) => p !== part);
            design.wires = design.wires.filter((w) => w.a.part !== part.id && w.b.part !== part.id);
            break;
          }
          case 'set': {
            const part = find(step.part);
            const def = getComponent(part.type);
            if (!def) throw new Error(`${part.id} is of an unknown type.`);
            Object.assign(part.params, this.params(def, step.params, where));
            break;
          }
          case 'connect': {
            const a = this.ref(step.a, design);
            const b = this.ref(step.b, design);
            if (a.part === b.part && a.pin === b.pin) throw new Error('a pin cannot be connected to itself.');
            const same = (w: { a: PinRef; b: PinRef }, x: PinRef, y: PinRef) =>
              w.a.part === x.part && w.a.pin === x.pin && w.b.part === y.part && w.b.pin === y.pin;
            if (!design.wires.some((w) => same(w, a, b) || same(w, b, a))) {
              let n = 1;
              while (design.wires.some((w) => w.id === `w${n}`)) n++;
              design.wires.push({ id: `w${n}`, a, b, pts: [] });
              wired.push(`w${n}`);
            }
            break;
          }
          case 'disconnect': {
            const a = this.ref(step.a, design);
            const b = step.b === undefined ? null : this.ref(step.b, design);
            const at = (end: PinRef, pin: PinRef) => end.part === pin.part && end.pin === pin.pin;
            const before = design.wires.length;
            design.wires = design.wires.filter((w) =>
              b ? !((at(w.a, a) && at(w.b, b)) || (at(w.a, b) && at(w.b, a))) : !(at(w.a, a) || at(w.b, a)),
            );
            if (design.wires.length === before) throw new Error(b ? `no wire joins ${step.a} and ${step.b} directly.` : `no wire ends at ${step.a}.`);
            break;
          }
          case 'rename': {
            const part = find(step.part);
            if (!/^[A-Za-z][\w-]{0,15}$/.test(step.to ?? '')) throw new Error(`"${step.to}" is not usable as a name.`);
            if (design.parts.some((p) => p.id === step.to)) throw new Error(`there is already a part "${step.to}".`);
            for (const w of design.wires) for (const end of [w.a, w.b]) if (end.part === part.id) end.part = step.to;
            part.id = step.to;
            break;
          }
          default:
            throw new Error('unknown operation. Use add, remove, set, connect, disconnect or rename.');
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        throw new Error(message.startsWith('Step ') ? message : `${where}: ${message}`);
      }
    });
    // A part added and removed again in the same batch needs no place.
    arrange(design, added.filter((id) => design.parts.some((p) => p.id === id)), wired);
    const news = changes(this.seen, before);
    // A running simulation carries on with the changed circuit, as it does in the editor.
    this.put(design);
    const { warnings } = this.describe();
    return { applied: operations.length, ...(added.length && { added }), warnings, ...(news.length && { changedByUser: news }) };
  }

  /** The circuit as an SVG image; while simulating, with live colours and readings. */
  picture(): string {
    return picture(this.design, this.engine);
  }

  /** Arranges the whole circuit afresh: every part may move. The circuit itself does not change. */
  tidy() {
    const design = copy(this.design);
    tidy(design);
    this.put(design);
    return { parts: design.parts.length, wires: design.wires.length, ...layoutFaults(design) };
  }

  exportDesign(): Design {
    return copy(this.design);
  }

  /** Replaces the circuit. A running simulation is stopped. */
  importDesign(design: unknown) {
    const given = typeof design === 'string' ? JSON.parse(design) : design;
    if (!given || typeof given !== 'object' || !Array.isArray((given as Design).parts)) {
      throw new Error('That is not a design: expected { "parts": [...], "wires": [...] } as the editor exports it.');
    }
    this.host.replace(copy(given as Design));
    this.seen = this.design;
    const unknown = [...new Set(this.design.parts.filter((p) => !getComponent(p.type)).map((p) => p.type))];
    const { warnings } = this.describe();
    if (unknown.length) warnings.unshift(`Unknown part types, kept but not simulated: ${unknown.join(', ')}.`);
    return { parts: this.design.parts.length, wires: this.design.wires.length, warnings };
  }

  /** Start builds firmware that is new or edited first, as pressing Simulate does. */
  async simulate(action: 'start' | 'stop' | 'reset') {
    if (action === 'stop') {
      this.host.stop();
    } else if (action === 'reset') {
      if (!this.engine) throw new Error('The simulation is not running.');
      this.host.reset();
    } else if (action === 'start') {
      if (!this.engine) {
        const before = this.design;
        const news = changes(this.seen, before);
        await this.host.start();
        // Building stores the firmware in the design; that is this call's doing, not the user's.
        this.seen = news.length ? this.seen : this.design;
      }
    } else {
      throw new Error('The action is start, stop or reset.');
    }
    return this.state();
  }

  private state() {
    const { engine } = this;
    if (!engine) return { simulating: false };
    return {
      simulating: true,
      time: round(engine.time),
      ...(engine.fault && { fault: `${engine.fault.part ?? 'A part'} failed: ${engine.fault.message}` }),
      ...(engine.unstable && { unstable: 'The solver did not settle on the last step; voltages may be wrong.' }),
    };
  }

  /**
   * Advances the simulation, starting it if need be. `send` types text into serial consoles first.
   * Stops early when the time allowed in real life runs out, and says how far it got.
   */
  async run({ seconds, send, script }: { seconds: number; send?: { part: string; text: string }[]; script?: ScriptStep[] }) {
    if (!(seconds > 0) || seconds > MAX_RUN_SECONDS) throw new Error(`Run between 0 and ${MAX_RUN_SECONDS} seconds at a time.`);
    // The whole script is checked before anything moves, so a mistake in step 5 does not leave a half-played run.
    const steps = (script ?? []).map((step, index) => {
      const where = `Script step ${index + 1}`;
      if (!(step?.at >= 0) || step.at > seconds) throw new Error(`${where}: "at" is a time from the start of this run, 0 to ${seconds} s.`);
      if (!step.set && !step.send && !step.measure) throw new Error(`${where}: give "set", "send" or "measure".`);
      let patch: Record<string, unknown> | undefined;
      for (const target of [step.set?.part, step.send?.part]) {
        if (target !== undefined && !this.design.parts.some((p) => p.id === target)) throw new Error(`${where}: there is no part "${target}".`);
      }
      if (step.set) {
        const def = getComponent(this.design.parts.find((p) => p.id === step.set!.part)!.type);
        if (!def) throw new Error(`${where}: ${step.set.part} is of an unknown type.`);
        patch = this.params(def, step.set.params, where);
      }
      return { ...step, patch };
    });
    for (const item of send ?? []) {
      if (!this.design.parts.some((p) => p.id === item.part)) throw new Error(`There is no part "${item.part}" to send to.`);
    }
    if (!this.engine) await this.simulate('start');
    const engine = this.engine!;
    for (const item of send ?? []) engine.serialWrite(item.part, String(item.text));

    const start = engine.time;
    const end = start + seconds;
    // Stops along the way: where the script acts, and often enough to catch a rating being exceeded.
    const stops = new Set(steps.map((s) => s.at));
    for (let i = 1; i <= LIMIT_CHECKS; i++) stops.add((seconds * i) / LIMIT_CHECKS);
    const exceeded = new Map<string, Exceeded>();
    const measurements: Record<string, unknown>[] = [];
    const deadline = performance.now() + MAX_WAIT_MS;
    for (const at of [...stops].sort((a, b) => a - b)) {
      if (at > 0) await this.host.advance(engine, start + at, Math.max(0, deadline - performance.now()));
      if (this.engine !== engine || engine.fault || engine.time < start + at - 1e-9) break;
      this.checkLimits(engine, exceeded);
      for (const step of steps) {
        if (step.at !== at) continue;
        if (step.patch) this.host.poke(step.set!.part, step.patch);
        if (step.send) engine.serialWrite(step.send.part, String(step.send.text));
        if (step.measure) measurements.push({ at, ...this.measure(step.measure) });
      }
    }
    this.seen = this.design; // what the script set is this call's doing, not the user's
    const limits = [...exceeded].map(([key, e]) => `${key}: ${formatSI(e.value)}${e.unit}, rated for ${formatSI(e.rated)}${e.unit}`);
    const results = { ...(measurements.length && { measurements }), limits };
    if (this.engine !== engine) return { ...this.state(), ...results, stoppedEarly: 'The simulation was stopped or restarted during the run.' };
    const reached = engine.time >= end - 1e-9;
    return {
      ...this.state(),
      ...results,
      ...(!reached && !engine.fault && { stoppedEarly: `Simulated ${round(seconds - (end - engine.time))} of ${seconds} s before the time allowed ran out. Run again to continue.` }),
    };
  }

  /** Asks every part whether it is within its ratings, keeping the worst seen of each. */
  private checkLimits(engine: Engine, worst: Map<string, Exceeded>) {
    for (const part of this.design.parts) {
      const limits = getComponent(part.type)?.limits;
      if (!limits) continue;
      try {
        const found = limits(part, { view: this.host.view(part.id), voltage: (pin) => engine.voltage(part.id, pin), watts: engine.power?.parts.get(part.id) });
        for (const e of found) {
          const key = `${part.id} ${e.what}`;
          if (!(worst.get(key)!?.value >= e.value)) worst.set(key, e);
        }
      } catch {
        // a part that cannot judge itself is not a reason to lose the run
      }
    }
  }

  /**
   * Replaces a board's sketch or configuration and builds it now, so a mistake in it comes back
   * here rather than at the next start. A running board restarts with the new firmware.
   */
  async setFirmware({ part: id, source }: { part: string; source: string }) {
    const part = this.design.parts.find((p) => p.id === id);
    if (!part) throw new Error(`There is no part "${id}".`);
    const def = getComponent(part.type);
    if (!def?.source || !def.prepare) throw new Error(`${id} (${part.type}) does not run firmware.`);
    if (typeof source !== 'string' || !source.trim()) throw new Error('Give the whole source text.');
    const design = copy(this.design);
    const mine = design.parts.find((p) => p.id === id)!;
    mine.params[def.source(mine)] = source;
    this.put(design);
    let patch: Record<string, unknown> | null;
    try {
      patch = await def.prepare(this.design.parts.find((p) => p.id === id)!);
    } catch (e) {
      throw new Error(`${id} could not be built; the source is kept as you gave it:\n${e instanceof Error ? e.message : String(e)}`);
    }
    if (patch) this.host.poke(id, patch);
    this.seen = this.design;
    return { built: true, ...this.state(), ...(this.engine && { note: `${id} restarted with the new firmware.` }) };
  }

  /**
   * Reads the running circuit. `pins`: voltages against ground. `parts`: what each shows (an LED's
   * current, a motor's speed, a chip's status, a probe's signal), its power and its serial output.
   * With neither, every part that has something to show. `window`: how many seconds back a probe's
   * signal is summed up over.
   */
  measure({ pins, parts, window }: { pins?: string[]; parts?: string[]; window?: number } = {}) {
    const { engine, design } = this;
    if (!engine) throw new Error('The simulation is not running. Call run or simulate first.');
    if (window !== undefined && !(window > 0)) throw new Error('The window is a time in seconds, more than zero.');
    const out: Record<string, unknown> = { ...this.state() };
    if (pins?.length) {
      out.volts = Object.fromEntries(
        pins.map((text) => {
          const ref = this.ref(text, design);
          return [text, round(engine.voltage(ref.part, ref.pin))];
        }),
      );
    }
    const wanted = parts?.length ? parts : pins?.length ? [] : design.parts.map((p) => p.id);
    const shown: Record<string, unknown> = {};
    for (const id of wanted) {
      const part = design.parts.find((p) => p.id === id);
      if (!part) throw new Error(`There is no part "${id}".`);
      const entry: Record<string, unknown> = {};
      // A probe's signal is summed up over the last 50 ms unless another stretch is asked for.
      const trace = window === undefined ? undefined : engine.traces.get(id);
      const view = trace ? traceStats(trace, engine.time, window) : this.host.view(id);
      if (view !== undefined && view !== null) entry.shows = JSON.parse(JSON.stringify(view, (_, v) => (typeof v === 'number' ? round(v) : v)));
      const watts = engine.power?.parts.get(id);
      if (watts !== undefined && Math.abs(watts) >= 1e-6) entry.watts = round(watts);
      const serial = engine.serial.get(id);
      if (serial) entry.serial = serial.length > SERIAL_TAIL ? `…${serial.slice(-SERIAL_TAIL)}` : serial;
      // Asked for by name, a part is listed even with nothing to show, so the answer is not mistaken for an omission.
      if (Object.keys(entry).length || parts?.length) shown[id] = entry;
    }
    if (Object.keys(shown).length) out.parts = shown;
    if (engine.power) out.totalWatts = round(engine.power.total);
    return out;
  }
}
