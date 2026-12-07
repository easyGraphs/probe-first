/** Floating power sources: a battery and a solar panel. Unlike the supply rail, both have two terminals. */
import type { ComponentDefinition, PanelProps, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Part } from '../core/types';
import type { Circuit } from '../sim/circuit';
import { limit } from './diode';
import { Label, line, Readout } from './kit';

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp01 = (v: unknown, fallback: number) => Math.min(1, Math.max(0, num(v, fallback)));

// ---------------------------------------------------------------- battery

/**
 * How the open-circuit voltage falls as each chemistry runs down: pairs of
 * [state of charge, voltage relative to the nominal voltage], full to empty.
 */
const CHEMISTRY: Record<string, [number, number][]> = {
  alkaline: [[1, 1.07], [0.5, 0.83], [0.1, 0.73], [0, 0.6]],
  NiMH: [[1, 1.17], [0.9, 1.08], [0.2, 1], [0, 0.83]],
  'Li-ion': [[1, 1.135], [0.5, 1], [0.1, 0.95], [0, 0.81]],
  LiFePO4: [[1, 1.125], [0.9, 1.03], [0.2, 1], [0, 0.78]],
  'lead-acid': [[1, 1.058], [0.5, 1.008], [0, 0.875]],
  'lithium coin': [[1, 1.07], [0.8, 1], [0.2, 0.95], [0, 0.67]],
  ideal: [[1, 1], [0, 1]],
};

interface BatteryPreset {
  name: string;
  params: { kind: string; v: number; r: number; capacity: number };
}

const BATTERY_PRESETS: BatteryPreset[] = [
  { name: 'AA', params: { kind: 'alkaline', v: 1.5, r: 0.15, capacity: 2500 } },
  { name: '2 × AA', params: { kind: 'alkaline', v: 3, r: 0.3, capacity: 2500 } },
  { name: '4 × AA', params: { kind: 'alkaline', v: 6, r: 0.6, capacity: 2500 } },
  { name: '9 V block', params: { kind: 'alkaline', v: 9, r: 1.7, capacity: 550 } },
  { name: 'CR2032', params: { kind: 'lithium coin', v: 3, r: 15, capacity: 220 } },
  { name: '4 × NiMH', params: { kind: 'NiMH', v: 4.8, r: 0.12, capacity: 2000 } },
  { name: 'Li-ion 3.7 V', params: { kind: 'Li-ion', v: 3.7, r: 0.05, capacity: 2600 } },
  { name: 'LiPo 2S 7.4 V', params: { kind: 'Li-ion', v: 7.4, r: 0.08, capacity: 1500 } },
  { name: 'LiFePO4 3.2 V', params: { kind: 'LiFePO4', v: 3.2, r: 0.03, capacity: 1500 } },
  { name: '12 V lead-acid', params: { kind: 'lead-acid', v: 12, r: 0.02, capacity: 7000 } },
];

/** How much faster than real time the charge moves, so a cell fills or empties while you watch. */
const SPEEDS: Record<string, number> = { 'real time': 1, '1 s = 1 min': 60, '1 s = 10 min': 600, '1 s = 1 hour': 3600 };
const DEFAULT_SPEED = '1 s = 10 min';

/** How far past full or empty the stored charge can be pushed, as a share of the capacity. */
const BEYOND = 0.03;
/** Relative rise of the voltage per unit of charge forced into a full cell. */
const OVERCHARGE_RISE = 7;

/**
 * Open-circuit voltage for a part's type and nominal voltage at a state of charge (0-1).
 * Slightly outside that range it describes an overcharged or deeply discharged cell.
 */
function openCircuit(part: Part, charge = clamp01(part.params.charge, 1)): number {
  const curve = CHEMISTRY[part.params.kind] ?? CHEMISTRY.ideal;
  const nominal = num(part.params.v, 0);
  if (curve !== CHEMISTRY.ideal) {
    // Past either end the voltage runs away: a full cell stops taking charge and a flat one collapses.
    if (charge > 1) return nominal * curve[0][1] * (1 + (charge - 1) * OVERCHARGE_RISE);
    if (charge < 0) return nominal * curve[curve.length - 1][1] * Math.max(0, 1 + charge / BEYOND);
  }
  let factor = curve[curve.length - 1][1];
  for (let i = 0; i < curve.length - 1; i++) {
    const [hi, vHi] = curve[i];
    const [lo, vLo] = curve[i + 1];
    if (charge <= hi && charge >= lo) {
      factor = vLo + ((charge - lo) / (hi - lo)) * (vHi - vLo);
      break;
    }
  }
  return nominal * factor;
}

interface BatteryView {
  /** Current delivered; negative while being charged. */
  amps: number;
  volts: number;
  /** State of charge now, 0-1. */
  level: number;
}

/**
 * A voltage behind the battery's internal resistance. The current in and out
 * is counted against the capacity, so the cell fills and empties and its
 * voltage moves along the curve for its type.
 */
class Battery implements SimDevice {
  private level: number;
  private voc: number;
  private charge = 0;
  private elapsed = 0;
  private amps = 0;
  private volts = 0;

  constructor(
    private pos: number,
    private neg: number,
    private ohms: number,
    /** The level the part is set to start from. */
    private start: number,
    /** Capacity in coulombs, already divided by the time-lapse factor. */
    private coulombs: number,
    private vocAt: (level: number) => number,
  ) {
    this.level = start;
    this.voc = vocAt(start);
  }

  stamp(c: Circuit) {
    c.G(this.pos, this.neg, 1 / this.ohms);
    c.I(this.neg, this.pos, this.voc / this.ohms);
  }

  accept(c: Circuit, dt: number) {
    this.volts = c.v(this.pos) - c.v(this.neg);
    this.amps = (this.voc - this.volts) / this.ohms;
    this.charge += this.amps * dt;
    this.elapsed += dt;
    if (this.coulombs > 0 && dt > 1e-9) {
      // Implicit step: the voltage moves with the level, which matters where the curve is steep
      // (a full or flat cell) and for small capacities, where a plain step would overshoot.
      const h = 1e-4;
      const slope = Math.max(0, (this.vocAt(this.level + h) - this.vocAt(this.level - h)) / (2 * h));
      const k = dt / (this.ohms * this.coulombs);
      const change = (-(this.voc - this.volts) * k) / (1 + slope * k);
      this.level = Math.min(1 + BEYOND, Math.max(-BEYOND, this.level + change));
      this.voc = this.vocAt(this.level);
    }
  }

  view(): BatteryView {
    const amps = this.elapsed > 1e-7 ? this.charge / this.elapsed : this.amps;
    this.charge = this.elapsed = 0;
    return { amps, volts: this.volts, level: Math.min(1, Math.max(0, this.level)) };
  }

  adopt(prev: SimDevice) {
    // Keep the level reached so far, unless the starting level itself was just changed.
    if (!(prev instanceof Battery) || prev.start !== this.start) return;
    this.level = prev.level;
    this.voc = this.vocAt(this.level);
  }
}

const hours = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : h >= 1 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${Math.max(1, Math.round(h * 60))} min`);

function BatteryPanel({ part, live, running, update }: PanelProps) {
  const view = live as BatteryView | undefined;
  const active = BATTERY_PRESETS.find((p) => Object.entries(p.params).every(([key, value]) => part.params[key] === value));
  const level = view?.level ?? clamp01(part.params.charge, 1);
  const stored = (num(part.params.capacity, 0) / 1000) * level; // amp-hours left
  return (
    <>
      <div className="section-title">Presets</div>
      <div className="row presets">
        {BATTERY_PRESETS.map((preset) => (
          <button
            key={preset.name}
            className={preset === active ? 'primary' : ''}
            disabled={running}
            onClick={() => update(preset.params)}
            title={`${preset.params.kind}, ${preset.params.v} V, ${preset.params.capacity} mAh`}
          >
            {preset.name}
          </button>
        ))}
      </div>
      <div className="readings">
        <div>
          <span>Open-circuit voltage</span>
          <b>{`${openCircuit(part, level).toFixed(2)} V`}</b>
        </div>
        {view && (
          <>
            <div>
              <span>Charge now</span>
              <b>{`${(level * 100).toFixed(1)} %`}</b>
            </div>
            <div>
              <span>At the terminals</span>
              <b>{`${view.volts.toFixed(2)} V`}</b>
            </div>
            <div>
              <span>{view.amps < -1e-6 ? 'Charging at' : 'Delivering'}</span>
              <b>{Math.abs(view.amps) < 1e-6 ? '0 A' : `${formatSI(Math.abs(view.amps))}A`}</b>
            </div>
            {view.amps > 1e-6 && stored > 0 && (
              <div>
                <span>Lasts about</span>
                <b>{hours(stored / view.amps)}</b>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

export const battery: ComponentDefinition = {
  type: 'battery',
  name: 'Battery',
  category: 'Power',
  hint: 'Two-terminal battery. Pick a preset or set the type and nominal voltage yourself: the type decides how far the voltage sits above nominal when full and how it sags as the charge runs down. Connect one terminal to ground.',
  prefix: 'BT',
  pins: [
    { id: '+', x: -20, y: 0 },
    { id: '-', x: 20, y: 0 },
  ],
  box: { x: -12, y: -12, w: 24, h: 24 },
  defaults: { kind: 'Li-ion', v: 3.7, r: 0.05, capacity: 2600, charge: 1, speed: DEFAULT_SPEED },
  params: [
    { key: 'kind', label: 'Type', kind: 'select', options: Object.keys(CHEMISTRY) },
    { key: 'v', label: 'Output voltage (nominal)', kind: 'value', unit: 'V' },
    { key: 'charge', label: 'Charge at start', kind: 'slider' },
    { key: 'r', label: 'Internal resistance', kind: 'value', unit: 'Ω' },
    { key: 'capacity', label: 'Capacity', kind: 'value', unit: 'mAh' },
    { key: 'speed', label: 'Charge time lapse', kind: 'select', options: Object.keys(SPEEDS) },
  ],
  valueLabel: (part) => `${formatSI(num(part.params.v, 0))}V`,
  Symbol: ({ part, live }) => {
    const view = live as BatteryView | undefined;
    const level = view?.level ?? clamp01(part.params.charge, 1);
    const flow = !view || Math.abs(view.amps) < 1e-4 ? '' : view.amps < 0 ? ' ↑' : ' ↓';
    return (
      <>
        <path d="M-20 0H-7M7 0H20M-7 -10V10M2.5 -10V10" {...line} />
        <path d="M-2.5 -5V5M7 -5V5" {...line} strokeWidth={3} />
        <Label x={-13} y={-7} rot={part.rot} size={8} fill="var(--power)" weight={600}>
          +
        </Label>
        <Readout rot={part.rot} flat={[0, -18, 'middle']} upright={[19, 0, 'start']} size={7.5} fill={view ? (level < 0.1 ? 'var(--warn)' : 'var(--ok)') : 'var(--ink-soft)'}>
          {`${view ? (level * 100).toFixed(1) : Math.round(level * 100)}%${flow}`}
        </Readout>
      </>
    );
  },
  createDevice: ({ part, node }) => {
    const speed = SPEEDS[part.params.speed] ?? SPEEDS[DEFAULT_SPEED];
    const coulombs = part.params.kind === 'ideal' ? 0 : (Math.max(num(part.params.capacity, 0), 0) * 3.6) / speed;
    return new Battery(node('+'), node('-'), Math.max(num(part.params.r, 0.05), 0.001), clamp01(part.params.charge, 1), coulombs, (level) => openCircuit(part, level));
  },
  Panel: BatteryPanel,
};

// ---------------------------------------------------------------- solar panel

/** Open-circuit voltage divided by the junction slope: sets how square the I-V curve is. */
const KNEE = 18;

interface SolarView {
  volts: number;
  amps: number;
}

/**
 * Photovoltaic panel as the single-diode model: a current source proportional
 * to the light, in parallel with the cells' own diode. Lightly loaded it sits
 * near its open-circuit voltage; heavily loaded it delivers its short-circuit
 * current; the most power comes out in between.
 */
class SolarPanel implements SimDevice {
  private readonly nvt: number;
  private readonly is: number;
  private readonly vcrit: number;
  private vd = 0;
  private charge = 0;
  private elapsed = 0;
  private volts = 0;

  constructor(private pos: number, private neg: number, voc: number, isc: number, private light: number) {
    this.nvt = voc / KNEE;
    this.is = isc / (Math.exp(KNEE) - 1);
    this.vcrit = this.nvt * Math.log(this.nvt / (Math.SQRT2 * this.is));
    this.photo = isc * light;
  }
  private readonly photo: number;

  private current(v: number) {
    return this.photo - this.is * (Math.exp(v / this.nvt) - 1);
  }

  stamp(c: Circuit) {
    const e = Math.exp(this.vd / this.nvt);
    const g = (this.is / this.nvt) * e;
    c.G(this.pos, this.neg, g);
    c.I(this.pos, this.neg, this.is * (e - 1) - g * this.vd - this.photo);
  }

  update(c: Circuit): boolean {
    const old = this.vd;
    this.vd = limit(c.v(this.pos) - c.v(this.neg), old, this.nvt, this.vcrit);
    return Math.abs(this.vd - old) < 1e-5;
  }

  accept(c: Circuit, dt: number) {
    this.volts = c.v(this.pos) - c.v(this.neg);
    this.charge += this.current(this.volts) * dt;
    this.elapsed += dt;
  }

  view(): SolarView {
    const amps = this.elapsed > 1e-7 ? this.charge / this.elapsed : this.current(this.volts);
    this.charge = this.elapsed = 0;
    return { volts: this.volts, amps };
  }

  adopt(prev: SimDevice) {
    if (prev instanceof SolarPanel) this.vd = prev.vd;
  }
}

function SolarReadings({ live }: PanelProps) {
  const view = live as SolarView | undefined;
  if (!view) return null;
  const watts = view.volts * view.amps;
  return (
    <div className="readings">
      <div>
        <span>Voltage</span>
        <b>{`${view.volts.toFixed(2)} V`}</b>
      </div>
      <div>
        <span>Current</span>
        <b>{Math.abs(view.amps) < 1e-6 ? '0 A' : `${formatSI(view.amps)}A`}</b>
      </div>
      <div>
        <span>Power</span>
        <b>{Math.abs(watts) < 1e-6 ? '0 W' : `${formatSI(watts)}W`}</b>
      </div>
    </div>
  );
}

export const solarPanel: ComponentDefinition = {
  type: 'solar',
  name: 'Solar panel',
  category: 'Power',
  hint: 'Photovoltaic panel. Set its open-circuit voltage and short-circuit current (both are printed on real panels) and the light falling on it. In the dark it conducts backwards like a diode, so put a diode in series when it charges a battery.',
  prefix: 'PV',
  hideLabel: true,
  pins: [
    { id: '+', x: -40, y: 0 },
    { id: '-', x: 40, y: 0 },
  ],
  box: { x: -28, y: -20, w: 56, h: 40 },
  defaults: { voc: 6, isc: 0.5, light: 0.8 },
  params: [
    { key: 'voc', label: 'Open-circuit voltage', kind: 'value', unit: 'V' },
    { key: 'isc', label: 'Short-circuit current', kind: 'value', unit: 'A' },
    { key: 'light', label: 'Sunlight', kind: 'slider' },
  ],
  Symbol: ({ part, live }) => {
    const view = live as SolarView | undefined;
    const light = clamp01(part.params.light, 0.8);
    return (
      <>
        <path d="M-40 0H-28M28 0H40" {...line} />
        <rect x={-28} y={-20} width={56} height={40} rx={3} {...line} fill="var(--chip)" />
        <path d="M-14 -20V20M0 -20V20M14 -20V20M-28 0H28" stroke="var(--ink)" strokeWidth={0.7} opacity={0.55} />
        <rect x={-28} y={-20} width={56} height={40} rx={3} fill="#5aa9ff" opacity={0.08 + 0.3 * light} pointerEvents="none" />
        <Label x={-22} y={-13} rot={part.rot} size={8} fill="var(--power)" weight={600}>
          +
        </Label>
        <path d="M-22 -36L-16 -26M-18.6 -26.2L-16 -26L-15.6 -28.6M-10 -36L-4 -26M-6.6 -26.2L-4 -26L-3.6 -28.6" fill="none" stroke="#ffd23f" strokeWidth={1.3} strokeLinecap="round" opacity={0.15 + 0.85 * light} />
        <Readout rot={part.rot} flat={[0, 29, 'middle']} upright={[-27, 0, 'end']} size={7.5} fill={view ? 'var(--ok)' : 'var(--ink-soft)'}>
          {view ? `${formatSI(Math.max(view.volts * view.amps, 0))}W` : `${formatSI(num(part.params.voc, 6))}V · ${Math.round(light * 100)}%`}
        </Readout>
      </>
    );
  },
  createDevice: ({ part, node }) =>
    new SolarPanel(node('+'), node('-'), Math.max(num(part.params.voc, 6), 0.1), Math.max(num(part.params.isc, 0.5), 1e-6), clamp01(part.params.light, 0.8)),
  Panel: SolarReadings,
};
