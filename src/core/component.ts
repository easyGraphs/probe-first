/**
 * The component plugin contract.
 *
 * A component is one object describing everything the app needs to know about
 * a part: how it appears in the palette, where its pins are, how it is drawn,
 * how it behaves electrically, and any custom UI. The editor and the simulation
 * engine only ever talk to this interface; they contain no part-specific code.
 * Register one with registerComponent() and it is available everywhere.
 */
import type { ComponentType } from 'react';
import type { Circuit, Device } from '../sim/circuit';
import type { Part } from './types';

export interface PinDef {
  id: string;
  /** Text drawn inside a chip body next to the pin. */
  label?: string;
  /** Position relative to the part origin, unrotated. Must sit on the 10 px grid. */
  x: number;
  y: number;
}

export interface ParamDef {
  key: string;
  label: string;
  /** value: number with SI suffixes (4.7k, 100n) · slider: 0..1 · select: one of options · text: free text */
  kind: 'value' | 'select' | 'text' | 'slider';
  unit?: string;
  /** Slider range and step. Defaults to 0..1 in steps of 0.01. */
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

/** Services the engine hands to a device when it is created. */
export interface DeviceContext {
  part: Part;
  /** Electrical node index for one of this part's pins (-1 is ground). Throws for an id that is not in `pins`. */
  node(pin: string): number;
  /** Emit a byte on this part's serial console. */
  serialOut(byte: number): void;
}

/** The electrical/behavioural model of one placed part. All hooks beyond stamp() are optional. */
export interface SimDevice extends Device {
  /**
   * Take over state from the device that modelled this part before the circuit was rebuilt.
   *
   * The circuit is rebuilt, and every device created afresh, on each change to the design while
   * simulating: a wire added, but also every step of a slider and every press of a button. Whatever
   * should survive that (a capacitor's charge, a shift register's contents, the last input levels)
   * must be copied here. `previous` belonged to the part with the same id, which may have had other
   * params or even another type: check it with `instanceof`, and do not copy an operating point
   * that only makes sense for the old params.
   */
  adopt?(previous: SimDevice): void;
  /**
   * Processors: execute for up to `seconds`, returning early when an output
   * changes. Returns the time actually consumed, which must be more than zero.
   */
  run?(seconds: number): number;
  /** Return to power-on state. */
  reset?(): void;
  /** A byte typed into this part's serial console. */
  serialIn?(byte: number): void;
  /**
   * Live data for the symbol and panel (brightness, status...). Called exactly once per frame,
   * so a device may use it to average over the frame and start a new average.
   */
  view?(c: Circuit): unknown;
}

export interface SymbolProps<V = any> {
  part: Part;
  /** The device's view() result while simulating, otherwise undefined. */
  live: V | undefined;
  /** Voltage at one of the part's pins while simulating. */
  voltage: ((pin: string) => number) | null;
}

export interface PanelProps<V = any> {
  part: Part;
  live: V | undefined;
  running: boolean;
  /** Merge a patch into the part's params. */
  update(patch: Record<string, any>): void;
  serial: { text: string; send(text: string): void };
  /** For probes: this part's recorded voltage (live, or kept from the last run) and the time it runs up to. */
  scope: { time: number; trace: { t: number[]; v: number[] } } | null;
}

/**
 * Param patches produced by pointer interaction on the canvas. Return null to do nothing.
 *
 * `press` runs on pointer-down; if it returns a patch the gesture belongs to the part, `drag`
 * follows the pointer, and no click is reported. `release` runs at the end of every gesture on
 * the part, whether or not `press` took it, so it should return null when nothing is held.
 * `click` runs for a press-and-release without movement, in the editor as well as while
 * simulating: check `running` if the part should only respond to a running circuit. The
 * params a gesture changes are saved with the design; list momentary ones in `transient`.
 */
export interface Interaction {
  /** `at` is the pointer position in the part's own, unrotated coordinates. */
  press?(part: Part, running: boolean, at: { x: number; y: number }): Record<string, any> | null;
  /** The pointer moved while a press that returned a patch is still held. */
  drag?(part: Part, running: boolean, at: { x: number; y: number }): Record<string, any> | null;
  release?(part: Part, running: boolean): Record<string, any> | null;
  click?(part: Part, running: boolean, at: { x: number; y: number }): Record<string, any> | null;
}

/** A rating of a part that the running circuit goes beyond, e.g. 45 mA through an LED rated for 30 mA. */
export interface Exceeded {
  /** What is too much, in a few words: "current", "power", "voltage at pin IO4". */
  what: string;
  value: number;
  rated: number;
  /** SI unit of both numbers: "A", "W", "V". */
  unit: string;
}

/** What a part can look at to judge whether it is within its ratings. */
export interface LimitProbe {
  /** The device's latest view(), if it has one. */
  view: unknown;
  voltage(pin: string): number;
  /** Power the part dissipates, averaged over the engine's last measuring window; undefined before the first. */
  watts: number | undefined;
}

export interface ComponentDefinition {
  /** Unique id stored in saved designs. Namespace third-party parts, e.g. "acme/ne555". */
  type: string;
  name: string;
  /** Palette group. Any string; new groups appear automatically. */
  category: string;
  hint: string;
  /** Reference-designator prefix: R, C, U... */
  prefix: string;
  pins: PinDef[];
  /** Body rectangle (unrotated, part-local) used for selection and hit testing. */
  box: { x: number; y: number; w: number; h: number };
  defaults: Record<string, any>;
  params: ParamDef[];
  /**
   * Keys in `defaults` that describe what a hand is doing to the part right now (a held button, a
   * deflected stick) rather than how it is set up. A pasted copy gets the default for these.
   */
  transient?: string[];
  /** All pins of this part are the 0 V reference node. */
  ground?: boolean;
  /**
   * Net label: every part that returns the same name here has its pins joined into one
   * electrical node, as if wired together. Return null for an unnamed label.
   */
  net?(part: Part): string | null;
  /** The first pin's voltage is recorded and plotted on the scope. */
  probe?: boolean;
  /** Do not draw the reference designator (R1, U2...) beside the part. */
  hideLabel?: boolean;
  /** Put the label to the right of the body rather than under it, for parts with a lead leaving downwards. */
  labelBeside?: boolean;
  /** Short text drawn beside the part, e.g. "220Ω". */
  valueLabel?(part: Part): string;
  /** Draws the part around (0,0). Rotation is applied by the canvas. */
  Symbol: ComponentType<SymbolProps>;
  /**
   * Palette picture for parts too large to show as a scaled-down symbol. Drawn in a
   * 48 × 32 box centred on (0,0). Without it large parts get a generic chip outline.
   */
  Icon?: ComponentType;
  /** Creates the simulation model. Omit for parts with no electrical behaviour. */
  createDevice?(ctx: DeviceContext): SimDevice | null;
  /**
   * Runs before a simulation starts, e.g. to compile firmware. Resolve with a
   * params patch to apply, or null. A rejection is shown to the user.
   */
  prepare?(part: Part): Promise<Record<string, any> | null>;
  /**
   * The key in `params` of the text that `prepare` builds: a sketch, a configuration. It lets
   * firmware be replaced without knowing how this part stores it.
   */
  source?(part: Part): string;
  /**
   * The ratings of the real part that the running circuit exceeds right now; empty when it is
   * within them. The model itself carries on regardless: nothing burns out here, so this is the
   * only place where "works in the simulator, dies on the bench" can be said.
   */
  limits?(part: Part, now: LimitProbe): Exceeded[];
  interaction?: Interaction;
  /** Extra inspector UI shown when the part is selected. */
  Panel?: ComponentType<PanelProps>;
}
