import type { SimDevice } from '../core/component';
import { buildNetlist, pinKey, type Netlist } from '../core/netlist';
import { getComponent } from '../core/registry';
import type { Design, Wire } from '../core/types';
import { Circuit } from './circuit';
import { traceStats, type Trace } from './trace';

/** Longest analog time step. Short enough for smooth RC curves and prompt input sampling. */
const MAX_DT = 0.0005;
/** Shortest step taken to reach a device's scheduled event. */
const MIN_DT = 1e-7;
const MAX_TRACE_POINTS = 24_000;
const MAX_SERIAL_CHARS = 20_000;

/** Power figures are averages over windows of this length, so PWM reads as a steady value. */
const POWER_WINDOW = 0.2;

export interface PowerReport {
  /** Total drawn from every source, in watts. */
  total: number;
  /** Per part, in watts: positive is consumed, negative is supplied. */
  parts: Map<string, number>;
  /** Energy drawn since the simulation started, in joules. */
  energy: number;
}

/** A node counts as switching once its voltage has swung this far back and forth. */
const EDGE_VOLTS = 0.8;
/** Fewer reversals than this per window is a level change, not a signal. */
const MIN_EDGES = 4;

/** A wire carrying a switching signal. */
export interface WireSignal {
  /** Transitions per second. */
  rate: number;
  /** True if the signal travels from the wire's `a` end to its `b` end. */
  forward: boolean;
  /** Measurement windows since it last switched; bursts stay marked briefly so they do not blink. */
  idle: number;
}

export type { Trace };

/**
 * Mixed-signal co-simulation. Processors execute firmware until one of their
 * pins changes (or the step limit is reached); the analog network is then
 * solved for that interval, and the resulting voltages are fed back into every
 * chip's inputs.
 *
 * The engine knows nothing about individual parts: devices come from the
 * component registry and are driven only through the SimDevice interface.
 */
export class Engine {
  time = 0;
  private circuit = new Circuit(0);
  private netlist: Netlist = { nodeOf: new Map(), nodeCount: 0, links: [] };
  private devices = new Map<string, SimDevice>();
  private processors: { id: string; device: SimDevice }[] = [];
  /** How far each processor has already executed beyond `time`, by part id. */
  private lead = new Map<string, number>();
  private timers: SimDevice[] = [];
  /**
   * A part's model threw an error and the simulation cannot go on: which part
   * (if known) and what it said. Nothing advances while this is set.
   */
  fault: { part: string | null; message: string } | null = null;
  private probes: { id: string; node: number }[] = [];
  readonly traces = new Map<string, Trace>();
  readonly serial = new Map<string, string>();
  /** Set when the solver could not settle on a solution for the last step. */
  unstable = false;
  /** Latest power measurement, or null until the first window has elapsed. */
  power: PowerReport | null = null;
  /** Wires that carried a switching signal during the last measurement window, by wire id. */
  signals = new Map<string, WireSignal>();
  private wiresByNode = new Map<number, Wire[]>();
  private linksByNode = new Map<number, { a: string; b: string }[]>();
  private edgeRef = new Float64Array(0);
  private edgeDir = new Int8Array(0);
  private edges = new Uint32Array(0);
  private meterIds: string[] = [];
  private meterTime = 0;
  private energy = 0;

  constructor(design: Design) {
    this.load(design);
  }

  /** (Re)builds the circuit. Devices keep their state if the part still exists. */
  load(design: Design) {
    const previous = this.devices;
    this.fault = null;
    const netlist = buildNetlist(design);
    const circuit = new Circuit(netlist.nodeCount);
    this.devices = new Map();
    const meterIds: string[] = [];
    this.processors = [];
    this.timers = [];
    this.probes = [];
    for (const part of design.parts) {
      const def = getComponent(part.type);
      if (!def) continue;
      const node = (pin: string) => {
        // A mistyped pin id would otherwise quietly read as ground.
        if (!def.pins.some((p) => p.id === pin)) {
          const error = new Error(`"${def.type}" has no pin "${pin}"`);
          this.fail(part.id, error); // names the part even when the model only asks while it is running
          throw error;
        }
        return netlist.nodeOf.get(pinKey(part.id, pin)) ?? -1;
      };
      if (def.probe) {
        this.probes.push({ id: part.id, node: node(def.pins[0].id) });
        if (!this.traces.has(part.id)) this.traces.set(part.id, { t: [], v: [] });
      }
      let device: SimDevice | null | undefined;
      try {
        device = def.createDevice?.({ part, node, serialOut: (byte) => this.onSerial(part.id, byte) });
        const old = previous.get(part.id);
        if (device && old) device.adopt?.(old);
      } catch (e) {
        // One broken part must not take the rest of the sheet down with it.
        this.fail(part.id, e);
        continue;
      }
      if (!device) continue;
      this.devices.set(part.id, device);
      circuit.devices.push(device);
      meterIds.push(part.id);
      if (device.run) this.processors.push({ id: part.id, device });
      if (device.due) this.timers.push(device);
    }
    for (const id of [...this.lead.keys()]) if (!this.processors.some((p) => p.id === id)) this.lead.delete(id);
    for (const id of [...this.traces.keys()]) {
      if (!this.probes.some((p) => p.id === id)) this.traces.delete(id);
    }
    circuit.time = this.time;
    circuit.energy = new Float64Array(meterIds.length);
    this.wiresByNode = new Map();
    for (const wire of design.wires) {
      const n = netlist.nodeOf.get(pinKey(wire.a.part, wire.a.pin));
      if (n === undefined || n < 0) continue;
      if (!this.wiresByNode.has(n)) this.wiresByNode.set(n, []);
      this.wiresByNode.get(n)!.push(wire);
    }
    this.linksByNode = new Map();
    for (const link of netlist.links) {
      const n = netlist.nodeOf.get(link.a);
      if (n === undefined || n < 0) continue;
      if (!this.linksByNode.has(n)) this.linksByNode.set(n, []);
      this.linksByNode.get(n)!.push(link);
    }
    this.edgeRef = new Float64Array(netlist.nodeCount);
    this.edgeDir = new Int8Array(netlist.nodeCount);
    this.edges = new Uint32Array(netlist.nodeCount);
    this.signals = new Map();
    this.meterIds = meterIds;
    this.meterTime = 0;
    this.netlist = netlist;
    this.circuit = circuit;
    // Establish voltages first so chips do not see a momentary power loss after a rebuild.
    try {
      circuit.solve(0);
      this.settle();
    } catch (e) {
      this.fail(null, e);
    }
    this.edgeRef.set(circuit.x);
    this.edges.fill(0);
  }

  private fail(part: string | null, error: unknown) {
    if (this.fault) return;
    console.error(part ? `Simulation model of ${part} failed` : 'Simulation failed', error);
    this.fault = { part, message: error instanceof Error ? error.message : String(error) };
  }

  /** Runs the simulation forward by `seconds`, giving up once `budgetMs` of real time is spent. */
  advance(seconds: number, budgetMs: number) {
    const end = this.time + seconds;
    const started = performance.now();
    let steps = 0;
    try {
      while (this.time < end && !this.fault) {
        this.step(Math.min(MAX_DT, end - this.time));
        if ((++steps & 7) === 0 && performance.now() - started > budgetMs) break;
      }
    } catch (e) {
      this.fail(null, e);
    }
  }

  private step(maxDt: number) {
    let dt = maxDt;
    for (const t of this.timers) {
      const wait = t.due!() - this.time;
      // A device reporting a time that has passed (or not a number) gets the shortest step, not a stalled clock.
      dt = Math.min(dt, wait > MIN_DT ? wait : MIN_DT);
    }
    // Each processor runs up to the end of the step and stops early when one of its pins changes. The
    // step then ends at the earliest such moment, and those that ran further keep that as a head start,
    // so several processors on one sheet all keep the same time.
    let reach = dt;
    for (const { id, device } of this.processors) {
      let ahead = this.lead.get(id) ?? 0;
      if (ahead < dt) {
        const ran = device.run!(dt - ahead);
        ahead += ran > 0 ? ran : dt - ahead;
      }
      this.lead.set(id, ahead);
      reach = Math.min(reach, ahead);
    }
    dt = reach;
    for (const { id } of this.processors) this.lead.set(id, this.lead.get(id)! - dt);
    // Solve the interval that just elapsed with the pin states that held during it...
    this.unstable = !this.circuit.solve(dt);
    this.time += dt;
    this.circuit.time = this.time;
    this.meterTime += dt;
    if (this.meterTime >= POWER_WINDOW) this.reportPower();
    this.record();
    // ...then apply whatever changed at the end of it.
    this.settle();
  }

  /** Lets digital parts react to the solved voltages until nothing changes any more. */
  private settle() {
    for (let round = 0; round < 64; round++) {
      let changed = false;
      for (const d of this.circuit.devices) if (d.digital?.(this.circuit)) changed = true;
      if (!changed) break;
      if (!this.circuit.solve(0)) this.unstable = true;
      this.record();
    }
  }

  private reportPower() {
    const joules = this.circuit.energy!;
    const parts = new Map<string, number>();
    let total = 0;
    for (let i = 0; i < joules.length; i++) {
      const watts = joules[i] / this.meterTime;
      parts.set(this.meterIds[i], watts);
      if (watts < 0) total -= watts;
    }
    this.energy += total * this.meterTime;
    this.power = { total, parts, energy: this.energy };
    joules.fill(0);
    this.findSignals();
    this.meterTime = 0;
  }

  /** Picks out the nets that toggled during the window and works out which way each wire carries them. */
  private findSignals() {
    const { circuit, edges } = this;
    const signals = new Map<string, WireSignal>();
    for (const [node, wires] of this.wiresByNode) {
      if (edges[node] < MIN_EDGES) continue;
      const rate = edges[node] / this.meterTime;
      const driver = circuit.driveBy[node] >= 0 ? this.meterIds[circuit.driveBy[node]] : null;
      // Walk outwards from the driver's pins; every wire points away from where it was reached.
      const reached = new Set<string>();
      const queue: string[] = [];
      for (const w of wires) {
        for (const end of [w.a, w.b]) {
          const key = pinKey(end.part, end.pin);
          if (end.part === driver && !reached.has(key)) {
            reached.add(key);
            queue.push(key);
          }
        }
      }
      const links = this.linksByNode.get(node) ?? [];
      const reach = (key: string) => {
        if (reached.has(key)) return;
        reached.add(key);
        queue.push(key);
      };
      while (queue.length) {
        const from = queue.shift()!;
        for (const w of wires) {
          if (signals.has(w.id)) continue;
          const a = pinKey(w.a.part, w.a.pin);
          const b = pinKey(w.b.part, w.b.pin);
          if (a !== from && b !== from) continue;
          signals.set(w.id, { rate, forward: a === from, idle: 0 });
          reach(a === from ? b : a);
        }
        // A signal also carries on from every other label with the same name.
        for (const link of links) {
          if (link.a === from) reach(link.b);
          else if (link.b === from) reach(link.a);
        }
      }
      for (const w of wires) if (!signals.has(w.id)) signals.set(w.id, { rate, forward: true, idle: 0 });
    }
    for (const [id, old] of this.signals) {
      if (!signals.has(id) && old.idle < 2) signals.set(id, { ...old, idle: old.idle + 1 });
    }
    this.signals = signals;
    edges.fill(0);
    circuit.driveG.fill(0);
    circuit.driveBy.fill(-1);
  }

  private record() {
    const { x } = this.circuit;
    for (let i = 0; i < x.length; i++) {
      const change = x[i] - this.edgeRef[i];
      if (change > EDGE_VOLTS || change < -EDGE_VOLTS) {
        const dir = change > 0 ? 1 : -1;
        // Only reversals count, so a slow ramp is not mistaken for a signal.
        if (dir !== this.edgeDir[i]) this.edges[i]++;
        this.edgeDir[i] = dir;
        this.edgeRef[i] = x[i];
      }
    }
    for (const probe of this.probes) {
      const trace = this.traces.get(probe.id)!;
      trace.t.push(this.time);
      trace.v.push(this.circuit.v(probe.node));
      if (trace.t.length > MAX_TRACE_POINTS) {
        trace.t.splice(0, MAX_TRACE_POINTS / 4);
        trace.v.splice(0, MAX_TRACE_POINTS / 4);
      }
    }
  }

  private onSerial(partId: string, byte: number) {
    let text = (this.serial.get(partId) ?? '') + String.fromCharCode(byte);
    if (text.length > MAX_SERIAL_CHARS) text = text.slice(-MAX_SERIAL_CHARS / 2);
    this.serial.set(partId, text);
  }

  voltage(partId: string, pinId: string): number {
    const node = this.netlist.nodeOf.get(pinKey(partId, pinId));
    return node === undefined ? 0 : this.circuit.v(node);
  }

  /** Live data for a part's symbol and panel: its device's view, or measurements of its signal for a probe. */
  view(partId: string): unknown {
    const trace = this.traces.get(partId);
    if (trace) return traceStats(trace, this.time) ?? undefined;
    return this.devices.get(partId)?.view?.(this.circuit);
  }

  reset() {
    for (const d of this.devices.values()) d.reset?.();
    this.energy = 0;
    this.lead.clear();
    this.serial.clear();
    this.settle();
  }

  serialWrite(partId: string, text: string) {
    const d = this.devices.get(partId);
    if (d?.serialIn) for (const ch of text) d.serialIn(ch.charCodeAt(0) & 0xff);
  }
}
