import type { ComponentDefinition, PanelProps, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Part } from '../core/types';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

/** Output resistance while regulating: 50 mΩ, about a real part's load regulation. */
const G_PASS = 20;
/** What a linear regulator in a small package can dissipate before it overheats and shuts down. */
const MAX_LINEAR_HEAT = 1.5;

type Kind = 'linear' | 'switching';

export interface Spec {
  kind: Kind;
  /** Regulated output voltage. */
  vout: number;
  /** How far the input must stay above the output. */
  dropout: number;
  /** Maximum output current. */
  limit: number;
  /** Switching only: output power / input power, 0-1. */
  efficiency: number;
}

const PRESETS: { name: string; params: Record<string, string | number> }[] = [
  { name: 'AMS1117-3.3', params: { kind: 'linear', vout: 3.3, dropout: 1.1, limit: 1, efficiency: 90 } },
  { name: 'AMS1117-5.0', params: { kind: 'linear', vout: 5, dropout: 1.1, limit: 1, efficiency: 90 } },
  { name: 'DC-DC 3.3 V', params: { kind: 'switching', vout: 3.3, dropout: 0.5, limit: 3, efficiency: 90 } },
  { name: 'DC-DC 5 V', params: { kind: 'switching', vout: 5, dropout: 0.5, limit: 3, efficiency: 90 } },
];

/** The preset a part's settings correspond to, if any. Efficiency is ignored for linear parts. */
function presetOf(part: Part) {
  return PRESETS.find(({ params }) =>
    Object.keys(params).every((key) => (key === 'efficiency' && params.kind === 'linear') || part.params[key] === params[key]),
  );
}

function specOf(part: Part): Spec {
  const number = (key: string, fallback: number) => (Number.isFinite(Number(part.params[key])) ? Number(part.params[key]) : fallback);
  return {
    kind: part.params.kind === 'linear' ? 'linear' : 'switching',
    vout: Math.max(0, number('vout', 3.3)),
    dropout: Math.max(0, number('dropout', 0.5)),
    limit: Math.max(0, number('limit', 1)),
    efficiency: Math.min(1, Math.max(0.1, number('efficiency', 90) / 100)),
  };
}

const enum Mode {
  /** Output above its target, or no input. The regulator cannot sink current. */
  Off,
  Regulating,
  /** Input too low: the output follows the input, one dropout voltage below it. */
  Dropout,
  CurrentLimit,
}

interface RegulatorView {
  /** Output current, in amps. */
  amps: number;
  /** Power lost in the regulator as heat, in watts. */
  heat: number;
  limiting: boolean;
  dropout: boolean;
}

/**
 * A fixed-output regulator, either linear or switching (step-down). Both
 * deliver the same output current,
 *
 *   I = clamp(G · (min(Vout, Vin − dropout) − Vo), 0, limit)
 *
 * and differ in where it comes from. A linear regulator passes it straight
 * through from the input, wasting (Vin − Vo) · I. A switching converter is
 * modelled by its average behaviour: it takes just enough input current for
 *
 *   Vin · Iin = Vo · I / efficiency
 *
 * so at a high input voltage it draws far less current than its load does.
 * There is no ripple and no inductor; voltages, currents and power are right.
 */
export class Regulator implements SimDevice {
  private mode = Mode.Off;
  // Linearisation point of the switching input current, relative to the ground pin.
  private vi = 0;
  private vo = 0;
  /** Set for the rest of a solve in which plain Newton steps were going round in circles. */
  private careful = false;
  private amps = 0;
  private heat = 0;
  private charge = 0;
  private energy = 0;
  private elapsed = 0;
  private readonly bleed: number;

  constructor(
    private nIn: number,
    private nOut: number,
    private nGnd: number,
    private spec: Spec,
    /** Current the output pin itself draws at the rated voltage. */
    bleedAmps = spec.kind === 'linear' ? 0.005 : 0.001,
  ) {
    // Feedback divider and bias: gives the output a defined level with no load.
    this.bleed = bleedAmps / Math.max(spec.vout, 0.1);
  }

  /** Output current at the last accepted step. */
  get current() {
    return this.amps;
  }

  /** The operating region for input and output voltages `vi` and `vo`, and the output current there. */
  private evaluate(vi: number, vo: number): { mode: Mode; amps: number } {
    const { spec } = this;
    const headroom = vi - spec.dropout;
    const amps = G_PASS * (Math.min(spec.vout, headroom) - vo);
    if (amps <= 0 || spec.limit <= 0) return { mode: Mode.Off, amps: 0 };
    if (amps >= spec.limit) return { mode: Mode.CurrentLimit, amps: spec.limit };
    return { mode: headroom < spec.vout ? Mode.Dropout : Mode.Regulating, amps };
  }

  /** Input current of the switching converter for output current `amps`. */
  private inputAmps(vi: number, vo: number, amps: number) {
    return (Math.max(vo, 0) * amps) / (this.spec.efficiency * Math.max(vi, 0.05));
  }

  stamp(c: Circuit) {
    const { nIn, nOut, nGnd, spec, mode } = this;
    c.G(nOut, nGnd, this.bleed);
    if (mode === Mode.Off) return;

    // Output current as a linear function of the pin voltages in this region: I = i·Vin + o·Vout + g·Vgnd + k.
    const out =
      mode === Mode.Regulating
        ? { i: 0, o: -G_PASS, g: G_PASS, k: G_PASS * spec.vout }
        : mode === Mode.Dropout
          ? { i: G_PASS, o: -G_PASS, g: 0, k: -G_PASS * spec.dropout }
          : { i: 0, o: 0, g: 0, k: spec.limit };
    /** Adds `sign` × that current to what leaves `node` through the device. */
    const flow = (node: number, sign: number, f: { i: number; o: number; g: number; k: number }) => {
      c.transfer(node, nIn, sign * f.i);
      c.transfer(node, nOut, sign * f.o);
      c.transfer(node, nGnd, sign * f.g);
      c.out(node, sign * f.k);
    };
    flow(nOut, -1, out);
    // A step-down converter whose input has sagged to its output is switched fully on: like the linear
    // regulator, it then just passes its output current through.
    if (spec.kind === 'linear' || mode === Mode.Dropout) {
      flow(nIn, 1, out);
      return;
    }

    // Switching: the output current returns through ground, and the input draws Vo·I / (η·Vin),
    // linearised around the last solution.
    flow(nGnd, 1, out);
    const { vi } = this;
    // While regulating the output can only be between its target and where the current limit starts;
    // linearising anywhere else (0 V on the first pass) would badly misjudge the input current.
    const vo = mode === Mode.Regulating ? Math.min(spec.vout, Math.max(spec.vout - spec.limit / G_PASS, this.vo)) : this.vo;
    const amps = mode === Mode.Regulating ? G_PASS * (spec.vout - vo) : spec.limit;
    const scale = Math.max(vo, 0) / (spec.efficiency * Math.max(vi, 0.05));
    // Slopes of the output current against vi and vo (both measured from the ground pin).
    const dI = mode === Mode.Regulating ? { vi: 0, vo: -G_PASS } : { vi: 0, vo: 0 };
    // Drawing more current as the input falls is a negative resistance. Next to a source that is close
    // to its power limit, following that slope overshoots; holding the current instead always closes in.
    const dVi = (this.careful ? 0 : -(scale * amps) / Math.max(vi, 0.05)) + scale * dI.vi;
    const dVo = amps / (spec.efficiency * Math.max(vi, 0.05)) + scale * dI.vo;
    const input = { i: dVi, o: dVo, g: -(dVi + dVo), k: scale * amps - dVi * vi - dVo * vo };
    flow(nIn, 1, input);
    flow(nGnd, -1, input);
  }

  update(c: Circuit): boolean {
    const gnd = c.v(this.nGnd);
    const vi = c.v(this.nIn) - gnd;
    const vo = c.v(this.nOut) - gnd;
    let { mode } = this.evaluate(vi, vo);
    // Leave "off" or "current limit" only by way of the voltage-controlled regions. Jumping straight
    // between the two (off: output at 0 V, so maximum demand; limit: output far too high, so off)
    // would never settle.
    if (mode !== this.mode && (this.mode === Mode.Off || this.mode === Mode.CurrentLimit)) {
      mode = vi - this.spec.dropout < this.spec.vout ? Mode.Dropout : Mode.Regulating;
    }
    // A source too weak for the current being drawn collapses, which reads as "off"; off lets it recover,
    // and round it goes. The input has become the limit, so let the output follow it instead.
    if (mode === Mode.Off && this.mode === Mode.Regulating && vi - this.spec.dropout < this.spec.vout) mode = Mode.Dropout;
    // In dropout the output can end up above its target once the input has recovered. That reads as
    // "off", but it is the regulating region that comes next.
    if (mode === Mode.Off && this.mode === Mode.Dropout && this.spec.limit > 0 && vi - this.spec.dropout >= this.spec.vout) mode = Mode.Regulating;
    // Back from dropout within one solve: the source is near its limit, so approach the answer cautiously.
    if (this.mode === Mode.Dropout && mode === Mode.Regulating) this.careful = true;
    let settled = mode === this.mode;
    // Within a region the linear regulator is exactly linear; the switching one is not.
    if (this.spec.kind === 'switching' && (Math.abs(vi - this.vi) > 1e-5 || Math.abs(vo - this.vo) > 1e-5)) settled = false;
    this.mode = mode;
    this.vi = vi;
    this.vo = vo;
    return settled;
  }

  accept(c: Circuit, dt: number) {
    const gnd = c.v(this.nGnd);
    const vi = c.v(this.nIn) - gnd;
    const vo = c.v(this.nOut) - gnd;
    this.careful = false;
    this.amps = this.evaluate(vi, vo).amps;
    const through = this.spec.kind === 'linear' || this.mode === Mode.Dropout;
    const pass = through ? (vi - vo) * this.amps : vi * this.inputAmps(vi, vo, this.amps) - vo * this.amps;
    this.heat = pass + vo * vo * this.bleed;
    this.charge += this.amps * dt;
    this.energy += this.heat * dt;
    this.elapsed += dt;
  }

  view(): RegulatorView {
    const averaged = this.elapsed > 1e-7;
    const view = {
      amps: averaged ? this.charge / this.elapsed : this.amps,
      heat: averaged ? this.energy / this.elapsed : this.heat,
      limiting: this.mode === Mode.CurrentLimit,
      dropout: this.mode === Mode.Dropout,
    };
    this.charge = this.energy = this.elapsed = 0;
    return view;
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Regulator)) return;
    this.mode = prev.mode;
    this.vi = prev.vi;
    this.vo = prev.vo;
  }
}

function RegulatorPanel({ part, live, running, update }: PanelProps) {
  const view = live as RegulatorView | undefined;
  const active = presetOf(part);
  return (
    <>
      <div className="section-title">Presets</div>
      <div className="row presets">
        {PRESETS.map((preset) => (
          <button
            key={preset.name}
            className={preset === active ? 'primary' : ''}
            disabled={running}
            onClick={() => update(preset.params)}
            title={`${preset.params.kind}, ${preset.params.vout} V, up to ${preset.params.limit} A`}
          >
            {preset.name}
          </button>
        ))}
      </div>
      {view && (
        <div className="readings">
          <div>
            <span>Output current</span>
            <b>{view.amps < 1e-6 ? '0 A' : `${formatSI(view.amps)}A`}</b>
          </div>
          <div>
            <span>Lost as heat</span>
            <b>{view.heat < 1e-6 ? '0 W' : `${formatSI(view.heat)}W`}</b>
          </div>
        </div>
      )}
    </>
  );
}

export const regulator: ComponentDefinition = {
  type: 'regulator',
  name: 'Voltage regulator',
  category: 'Power',
  hint: 'Turns a higher supply into a fixed output voltage. Linear: simple, burns the difference as heat. Switching (DC-DC step-down): wastes little, so it draws less input current than the load. The output cannot exceed the input minus the dropout.',
  prefix: 'U',
  // the symbol already says what it is, and a label underneath would sit on the ground wire
  hideLabel: true,
  pins: [
    { id: 'VIN', x: -50, y: 0 },
    { id: 'VOUT', x: 50, y: 0 },
    { id: 'GND', x: 0, y: 40 },
  ],
  box: { x: -30, y: -20, w: 60, h: 40 },
  defaults: { kind: 'switching', vout: 3.3, limit: 3, dropout: 0.5, efficiency: 90 },
  params: [
    { key: 'kind', label: 'Type', kind: 'select', options: ['linear', 'switching'] },
    { key: 'vout', label: 'Output voltage', kind: 'value', unit: 'V' },
    { key: 'limit', label: 'Maximum current', kind: 'value', unit: 'A' },
    { key: 'dropout', label: 'Dropout (input above output)', kind: 'value', unit: 'V' },
    { key: 'efficiency', label: 'Efficiency (switching only)', kind: 'value', unit: '%' },
  ],
  Symbol: ({ part, live }) => {
    const spec = specOf(part);
    const view = live as RegulatorView | undefined;
    const warning = !view
      ? null
      : spec.kind === 'linear' && view.heat > MAX_LINEAR_HEAT
        ? 'overheating'
        : view.limiting
          ? 'current limit'
          : view.dropout
            ? 'input too low'
            : null;
    return (
      <>
        <rect x={-30} y={-20} width={60} height={40} rx={4} {...line} fill="var(--chip)" />
        <path d="M-50 0H-30M30 0H50M0 20V40" {...line} />
        <Label x={0} y={-8} rot={part.rot} size={7} weight={600} fill="var(--ink)">
          {presetOf(part)?.name ?? `${spec.kind === 'linear' ? 'LDO' : 'DC-DC'} ${formatSI(spec.vout)}V`}
        </Label>
        <Label x={-26} y={3} rot={part.rot} anchor="start" size={6.5}>
          IN
        </Label>
        <Label x={26} y={3} rot={part.rot} anchor="end" size={6.5}>
          OUT
        </Label>
        <Label x={0} y={13} rot={part.rot} size={6.5}>
          GND
        </Label>
        {warning && (
          <Label x={0} y={-27} rot={part.rot} size={7.5} weight={600} fill="var(--warn)">
            {warning}
          </Label>
        )}
      </>
    );
  },
  createDevice: ({ part, node }) => new Regulator(node('VIN'), node('VOUT'), node('GND'), specOf(part)),
  Panel: RegulatorPanel,
};

export const REGULATOR_PRESETS = Object.fromEntries(PRESETS.map((p) => [p.name, p.params]));
