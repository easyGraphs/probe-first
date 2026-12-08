import type { ComponentDefinition, DeviceContext, Exceeded, SimDevice } from '../../core/component';
import type { Circuit } from '../../sim/circuit';
import { PinState, type McuCore } from './core';

export interface McuConfig {
  /** I/O pins: component pin id, the core's index for it, and its ADC channel if it has one. */
  io: { id: string; index: number; adc?: number }[];
  vcc: string;
  gnd: string;
  /** Active-low reset (or active-high enable) pin, pulled up internally. */
  reset: string;
  minVcc: number;
  /** Above this the chip refuses to run, as the real one would be damaged. */
  maxVcc: number;
  /** The most one pin may source or sink, in amps: the datasheet's absolute maximum. */
  maxPinAmps: number;
  /** Output driver resistance and internal pull resistor, in ohms. */
  rOut: number;
  rPull: number;
  /** What the chip itself draws while running, apart from its pin loads. */
  supply: { amps: number; volts: number };
  /** The part's param that holds the firmware text. Defaults to `hex`. */
  firmwareParam?: string;
  /** Decodes the stored firmware text into a program image. Throws if it is not valid for this chip. */
  loadFirmware(text: string): Uint8Array;
  createCore(program: Uint8Array, serialOut: (byte: number) => void): McuCore;
}

export interface McuView {
  /** Why the chip is not executing, or null when it is. */
  status: string | null;
  /** The output pin that carried the most current since the last view, if any pin drove a load. */
  pin?: { id: string; amps: number };
}

/** The limits of a chip described by `config`: supply, current per pin, voltage on its pins. */
export function mcuLimits(config: Pick<McuConfig, 'io' | 'vcc' | 'gnd' | 'minVcc' | 'maxVcc' | 'maxPinAmps'>): NonNullable<ComponentDefinition['limits']> {
  return (_part, now) => {
    const out: Exceeded[] = [];
    const gnd = now.voltage(config.gnd);
    const supply = now.voltage(config.vcc) - gnd;
    if (supply > config.maxVcc) out.push({ what: 'supply voltage', value: supply, rated: config.maxVcc, unit: 'V' });
    const pin = (now.view as McuView | undefined)?.pin;
    if (pin && pin.amps > config.maxPinAmps) out.push({ what: `current at pin ${pin.id}`, value: pin.amps, rated: config.maxPinAmps, unit: 'A' });
    // A pin above the supply conducts through the chip's protection diode: 5 V into a 3.3 V chip.
    if (supply > config.minVcc) {
      for (const io of config.io) {
        const volts = now.voltage(io.id) - gnd;
        if (volts > supply + 0.5) out.push({ what: `voltage at pin ${io.id}`, value: volts, rated: supply + 0.5, unit: 'V' });
      }
    }
    return out;
  };
}

// Circuits are rebuilt on every edit; avoid re-decoding the same firmware each time.
const decoded = new Map<string, Uint8Array | null>();
function decode(config: McuConfig, text: string): Uint8Array | null {
  if (!text) return null;
  if (!decoded.has(text)) {
    if (decoded.size > 8) decoded.clear();
    try {
      decoded.set(text, config.loadFirmware(text));
    } catch {
      decoded.set(text, null);
    }
  }
  return decoded.get(text)!;
}

/**
 * The electrical side of any microcontroller: pin drivers, pull resistors,
 * input thresholds, ADC sampling, power and reset. The processor itself is a
 * McuCore supplied by the chip's config.
 */
export class McuDevice implements SimDevice {
  private core: McuCore | null = null;
  private readonly program: Uint8Array | null;
  private readonly firmware: string;
  private readonly nVcc: number;
  private readonly nGnd: number;
  private readonly nReset: number;
  private readonly nodes: number[];
  private drive: PinState[];
  private level: (boolean | undefined)[];
  private status: string | null = 'No power';
  private peakAmps = 0;
  private peakPin = 0;

  constructor(private ctx: DeviceContext, private config: McuConfig) {
    this.firmware = ctx.part.params[config.firmwareParam ?? 'hex'] || '';
    this.program = decode(config, this.firmware);
    this.nVcc = ctx.node(config.vcc);
    this.nGnd = ctx.node(config.gnd);
    this.nReset = ctx.node(config.reset);
    this.nodes = config.io.map((p) => ctx.node(p.id));
    this.drive = config.io.map(() => PinState.Input);
    this.level = config.io.map(() => undefined);
  }

  stamp(c: Circuit) {
    const { rOut, rPull } = this.config;
    c.G(this.nReset, this.nVcc, 1 / 50_000);
    if (this.core) c.G(this.nVcc, this.nGnd, this.config.supply.amps / this.config.supply.volts);
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      switch (this.drive[i]) {
        case PinState.Low:
          c.G(node, this.nGnd, 1 / rOut);
          break;
        case PinState.High:
          c.G(node, this.nVcc, 1 / rOut);
          break;
        case PinState.InputPullUp:
          c.G(node, this.nVcc, 1 / rPull);
          break;
        case PinState.InputPullDown:
          c.G(node, this.nGnd, 1 / rPull);
          break;
      }
    }
  }

  run(seconds: number): number {
    if (!this.core) return seconds;
    const cycles = Math.max(1, Math.round(seconds * this.core.clockHz));
    return this.core.run(cycles) / this.core.clockHz;
  }

  reset() {
    this.core = null;
  }

  serialIn(byte: number) {
    this.core?.serialWrite(byte);
  }

  /** Remembers the hardest-driven pin, for the chip's current rating. */
  accept(c: Circuit) {
    if (!this.core) return;
    const vcc = c.v(this.nVcc);
    const gnd = c.v(this.nGnd);
    for (let i = 0; i < this.nodes.length; i++) {
      const drive = this.drive[i];
      if (drive !== PinState.High && drive !== PinState.Low) continue;
      const amps = Math.abs((drive === PinState.High ? vcc : gnd) - c.v(this.nodes[i])) / this.config.rOut;
      if (amps > this.peakAmps) {
        this.peakAmps = amps;
        this.peakPin = i;
      }
    }
  }

  view(): McuView {
    const pin = this.peakAmps > 0 ? { id: this.config.io[this.peakPin].id, amps: this.peakAmps } : undefined;
    this.peakAmps = 0;
    return { status: this.core?.fault ? `Crashed: ${this.core.fault}` : this.status, ...(pin && { pin }) };
  }

  digital(c: Circuit): boolean {
    const { config } = this;
    const gnd = c.v(this.nGnd);
    const span = c.v(this.nVcc) - gnd;
    const powered = span > config.minVcc;
    const inReset = powered && c.v(this.nReset) - gnd < 0.3 * span;
    this.status = !this.program
      ? 'No firmware'
      : !powered
        ? 'No power'
        : span > config.maxVcc
          ? `Supply over ${config.maxVcc} V`
          : inReset
            ? 'Held in reset'
            : null;

    if (this.status) {
      this.core = null;
    } else if (!this.core) {
      this.core = config.createCore(this.program!, this.ctx.serialOut);
      this.level.fill(undefined);
    }

    const core = this.core;
    let changed = false;
    for (let i = 0; i < this.nodes.length; i++) {
      const pin = config.io[i];
      if (core) {
        const volts = c.v(this.nodes[i]) - gnd;
        const rel = volts / span;
        // Schmitt-trigger thresholds, as on a real chip's inputs.
        const level = rel > 0.6 ? true : rel < 0.3 ? false : this.level[i] ?? false;
        if (level !== this.level[i]) {
          this.level[i] = level;
          core.setInput(pin.index, level);
        }
        if (pin.adc !== undefined) core.setAnalog(pin.adc, Math.max(0, volts), span);
      }
      const state = core ? core.pinState(pin.index) : PinState.Input;
      if (state !== this.drive[i]) {
        this.drive[i] = state;
        changed = true;
      }
    }
    return changed;
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof McuDevice) || prev.firmware !== this.firmware || prev.config !== this.config) return;
    this.core = prev.core;
    this.drive = prev.drive;
    this.level = prev.level;
    this.status = prev.status;
  }
}
