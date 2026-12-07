import type { ComponentDefinition, PanelProps, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';
import { Regulator, type Spec } from './regulator';

/** The cell is charged up to this voltage. */
const FLOAT = 4.2;
/** Below this the cell is deeply discharged and only gets a tenth of the current. */
const TRICKLE_BELOW = 2.9;
/** Charging ends when the current has fallen to this share of the programmed value... */
const END_SHARE = 0.1;
/** ...and starts again once the cell has dropped to this voltage. */
const RECHARGE_BELOW = 4.05;
/** Input voltage needed to start. */
const START_ABOVE = 4.0;
/** The charger sleeps when the input is not at least this far above the cell. */
const SLEEP_MARGIN = 0.03;
/** Voltage lost across the pass transistor at small currents. */
const DROPOUT = 0.2;
/** Open-drain status outputs when on. */
const R_STATUS = 50;

/** With the charger switched off, a pin this low has no cell behind it. */
const NO_CELL_BELOW = 0.5;

type Stage = 'no input' | 'no battery' | 'trickle' | 'charging' | 'topping up' | 'full';

interface ChargerView {
  stage: Stage;
  amps: number;
  heat: number;
  /** The source cannot supply the programmed current. */
  starved: boolean;
}

/**
 * TP4056 single-cell Li-ion charger: a linear regulator from the input to the
 * battery that holds 4.2 V and limits the current to the programmed value
 * (constant current, then constant voltage), with a reduced current for a
 * deeply discharged cell and termination when the cell is full. Nothing flows
 * back from the battery when the input is missing.
 */
class Charger implements SimDevice {
  private readonly spec: Spec;
  private readonly pass: Regulator;
  private awake = false;
  private full = false;
  /** Nothing is connected to B+: the pin only reached 4.2 V because the charger itself drove it. */
  private absent = false;
  private stage: Stage = 'no input';
  private starved = false;

  constructor(private pins: { in: number; gnd: number; bat: number; batGnd: number; chrg: number; stdby: number }, private program: number) {
    this.spec = { kind: 'linear', vout: FLOAT, dropout: DROPOUT, limit: 0, efficiency: 1 };
    this.pass = new Regulator(pins.in, pins.bat, pins.gnd, this.spec, 2e-6);
  }

  stamp(c: Circuit) {
    const { pins } = this;
    this.pass.stamp(c);
    c.G(pins.batGnd, pins.gnd, 1000); // B− is the same copper as the input ground
    if (this.awake) c.G(pins.in, pins.gnd, 0.00015 / 5);
    if (this.stage === 'trickle' || this.stage === 'charging' || this.stage === 'topping up') c.G(pins.chrg, pins.gnd, 1 / R_STATUS);
    if (this.stage === 'full') c.G(pins.stdby, pins.gnd, 1 / R_STATUS);
  }

  update(c: Circuit) {
    return this.pass.update(c);
  }

  accept(c: Circuit, dt: number) {
    this.pass.accept(c, dt);
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.pins.gnd);
    const vin = c.v(this.pins.in) - gnd;
    const vbat = c.v(this.pins.bat) - gnd;
    const amps = this.pass.current;

    if (this.awake ? vin < vbat + SLEEP_MARGIN : vin < Math.max(START_ABOVE, vbat + 2 * SLEEP_MARGIN)) {
      this.awake = false;
      this.full = false;
    } else {
      this.awake = true;
    }
    // The cell is full once it is held at 4.2 V and takes almost nothing; it is topped up again after it sags.
    if (this.awake && !this.full && this.spec.limit > 0 && vbat > FLOAT - 0.05 && amps < this.program * END_SHARE) this.full = true;
    // "Full", yet the pin falls to nothing once the current stops: there is no cell. Without this the
    // charger would start over, reach 4.2 V at once, stop, and so on without end.
    if (this.full && this.spec.limit === 0 && vbat < NO_CELL_BELOW) this.absent = true;
    if (!this.awake || vbat >= NO_CELL_BELOW) this.absent = false;
    if (this.full && vbat < RECHARGE_BELOW) this.full = false;

    let stage: Stage;
    let limit = 0;
    if (!this.awake) stage = 'no input';
    else if (this.absent) stage = 'no battery';
    else if (this.full) stage = 'full';
    else if (vbat < TRICKLE_BELOW) {
      stage = 'trickle';
      limit = this.program * END_SHARE;
    } else {
      stage = vbat > FLOAT - 0.05 ? 'topping up' : 'charging';
      limit = this.program;
    }
    this.starved = limit > 0 && vbat < FLOAT - 0.05 && amps < limit * 0.97 && this.spec.limit === limit;
    const changed = stage !== this.stage || limit !== this.spec.limit;
    this.stage = stage;
    this.spec.limit = limit;
    return changed;
  }

  view(): ChargerView {
    const pass = this.pass.view();
    return { stage: this.stage, amps: pass.amps, heat: pass.heat, starved: this.starved };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Charger)) return;
    this.pass.adopt(prev.pass);
    this.awake = prev.awake;
    this.full = prev.full;
    this.absent = prev.absent;
    this.stage = prev.stage;
    this.spec.limit = prev.stage === 'trickle' ? this.program * END_SHARE : prev.spec.limit > 0 ? this.program : 0;
  }
}

function ChargerPanel({ live }: PanelProps) {
  const view = live as ChargerView | undefined;
  if (!view) return null;
  return (
    <div className="readings">
      <div>
        <span>State</span>
        <b>{view.starved ? `${view.stage}, limited by the source` : view.stage}</b>
      </div>
      <div>
        <span>Charge current</span>
        <b>{view.amps < 1e-6 ? '0 A' : `${formatSI(view.amps)}A`}</b>
      </div>
      <div>
        <span>Lost as heat</span>
        <b>{view.heat < 1e-6 ? '0 W' : `${formatSI(view.heat)}W`}</b>
      </div>
    </div>
  );
}

export const tp4056: ComponentDefinition = {
  type: 'tp4056',
  name: 'TP4056 charger',
  category: 'Power',
  hint: 'Li-ion / LiPo single-cell charger module. Feed IN from 5 V or a solar panel and connect the cell to B+ and B−: it charges at the set current up to 4.2 V, then stops. CHRG and STDBY pull low while charging and when full (the two lamps show the same). Use only with 3.7 V lithium cells.',
  prefix: 'CH',
  hideLabel: true,
  pins: [
    { id: 'IN+', x: -50, y: -10 },
    { id: 'IN-', x: -50, y: 10 },
    { id: 'B+', x: 50, y: -10 },
    { id: 'B-', x: 50, y: 10 },
    { id: 'CHRG', x: -10, y: 40 },
    { id: 'STDBY', x: 10, y: 40 },
  ],
  box: { x: -30, y: -30, w: 60, h: 60 },
  defaults: { current: 1 },
  params: [{ key: 'current', label: 'Charge current', kind: 'value', unit: 'A' }],
  Icon: () => (
    <>
      <path d="M-22 -4H-14M-22 4H-14M14 -4H22M14 4H22" {...line} strokeWidth={1.4} />
      <rect x={-14} y={-11} width={28} height={22} rx={2.5} {...line} strokeWidth={1.4} fill="var(--chip)" />
      <path d="M1.5 -7L-4 1H0.5L-1.5 7L4 -1H-0.5Z" fill="#ffd23f" />
    </>
  ),
  Symbol: ({ part, live }) => {
    const view = live as ChargerView | undefined;
    const charging = view && (view.stage === 'trickle' || view.stage === 'charging' || view.stage === 'topping up');
    return (
      <>
        <rect x={-30} y={-30} width={60} height={60} rx={4} {...line} fill="var(--chip)" />
        <path d="M-50 -10H-30M-50 10H-30M30 -10H50M30 10H50M-10 30V40M10 30V40" {...line} />
        <Label x={0} y={-21} rot={part.rot} size={7} weight={600} fill="var(--ink)">
          TP4056
        </Label>
        {[
          ['IN+', -26, -10, 'start'],
          ['IN−', -26, 10, 'start'],
          ['B+', 26, -10, 'end'],
          ['B−', 26, 10, 'end'],
        ].map(([text, x, y, anchor]) => (
          <Label key={text} x={x as number} y={y as number} rot={part.rot} anchor={anchor as 'start' | 'end'} size={6}>
            {text}
          </Label>
        ))}
        <Label x={0} y={0} rot={part.rot} size={6.5} weight={600} fill={view ? (view.starved ? 'var(--warn)' : 'var(--ok)') : 'var(--ink-soft)'}>
          {view ? (view.amps > 1e-4 ? `${formatSI(view.amps, 2)}A` : view.stage) : `${formatSI(Number(part.params.current) || 0)}A`}
        </Label>
        {/* the module's two lamps: red while charging, blue when full */}
        <circle cx={-10} cy={21} r={3} fill={charging ? '#ff5d5d' : 'none'} stroke="var(--ink)" strokeWidth={0.8} />
        <circle cx={10} cy={21} r={3} fill={view?.stage === 'full' ? '#5aa9ff' : 'none'} stroke="var(--ink)" strokeWidth={0.8} />
      </>
    );
  },
  createDevice: ({ part, node }) =>
    new Charger(
      { in: node('IN+'), gnd: node('IN-'), bat: node('B+'), batGnd: node('B-'), chrg: node('CHRG'), stdby: node('STDBY') },
      Math.min(Math.max(Number(part.params.current) || 0, 0.01), 1.2),
    ),
  Panel: ChargerPanel,
};
