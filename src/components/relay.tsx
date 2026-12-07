import type { ComponentDefinition, PinDef, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';
import { Coil } from './passive';

/** Contacts pull in at this share of the rated coil current and let go at the lower one. */
const PULL_IN = 0.7;
const RELEASE = 0.3;
/** Coil time constant L/R, in seconds. */
const COIL_TAU = 0.002;
const G_CONTACT = 20; // 50 mΩ

interface RelayView {
  on: boolean;
}

/**
 * Electromechanical relay: an inductive coil that moves one or two changeover
 * contacts. The contacts share nothing electrical with the coil.
 */
class Relay implements SimDevice {
  private readonly coil: Coil;
  private on = false;

  constructor(
    node: (pin: string) => number,
    private poles: { com: number; no: number; nc: number }[],
    private ratedAmps: number,
    ohms: number,
  ) {
    this.coil = new Coil(node('A1'), node('A2'), ohms * COIL_TAU, ohms, ohms * 100);
  }

  stamp(c: Circuit, dt: number) {
    this.coil.stamp(c, dt);
    for (const pole of this.poles) c.G(pole.com, this.on ? pole.no : pole.nc, G_CONTACT);
  }

  accept(c: Circuit, dt: number) {
    this.coil.accept(c, dt);
  }

  digital(): boolean {
    const amps = Math.abs(this.coil.i);
    const on = this.on ? amps > RELEASE * this.ratedAmps : amps > PULL_IN * this.ratedAmps;
    const changed = on !== this.on;
    this.on = on;
    return changed;
  }

  view(): RelayView {
    return { on: this.on };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Relay)) return;
    this.coil.i = prev.coil.i;
    this.on = prev.on;
  }
}

function relay(type: string, name: string, poleCount: 1 | 2, hint: string): ComponentDefinition {
  const centers = poleCount === 1 ? [0] : [-30, 30];
  const suffix = (i: number) => (poleCount === 1 ? '' : String(i + 1));
  const half = poleCount === 1 ? 30 : 60;
  const pins: PinDef[] = [
    { id: 'A1', x: -40, y: -20 },
    { id: 'A2', x: -40, y: 20 },
  ];
  centers.forEach((y, i) =>
    pins.push({ id: `NO${suffix(i)}`, x: 40, y: y - 20 }, { id: `COM${suffix(i)}`, x: 40, y }, { id: `NC${suffix(i)}`, x: 40, y: y + 20 }),
  );
  return {
    type,
    name,
    category: 'Output',
    hint,
    prefix: 'K',
    pins,
    box: { x: -30, y: -half, w: 60, h: half * 2 },
    defaults: { v: 5, r: 70 },
    params: [
      { key: 'v', label: 'Coil voltage', kind: 'value', unit: 'V' },
      { key: 'r', label: 'Coil resistance', kind: 'value', unit: 'Ω' },
    ],
    Symbol: ({ part, live }) => {
      const on = (live as RelayView | undefined)?.on ?? false;
      return (
        <>
          <rect x={-30} y={-half} width={60} height={half * 2} rx={4} {...line} fill="var(--chip)" />
          <path d="M-40 -20H-17V-11M-40 20H-17V11" {...line} />
          <rect x={-23} y={-11} width={12} height={22} {...line} fill={on ? 'var(--power)' : 'none'} fillOpacity={0.5} />
          <path d="M-23 4L-11 -4" {...line} strokeWidth={1} />
          <path d={`M-11 0H-3${centers.map((y) => `M-3 ${y}H3`).join('')}M-3 ${centers[0]}V${centers[centers.length - 1]}`} stroke="var(--ink)" strokeWidth={1} strokeDasharray="2 2.5" fill="none" />
          {centers.map((y, i) => (
            <g key={i} transform={`translate(0 ${y})`}>
              <path d="M40 -20H16V-15M40 20H16V15M40 0H5" {...line} />
              <path d={on ? 'M5 0L17 -13' : 'M5 0L17 13'} {...line} strokeWidth={2} />
              <circle cx={5} cy={0} r={1.8} fill="var(--ink)" />
              <Label x={30} y={-13} rot={part.rot} size={5.5}>
                NO
              </Label>
              <Label x={30} y={13} rot={part.rot} size={5.5}>
                NC
              </Label>
            </g>
          ))}
        </>
      );
    },
    createDevice({ part, node }) {
      const ohms = Math.max(Number(part.params.r) || 0, 0.1);
      const volts = Math.max(Number(part.params.v) || 0, 0.1);
      const poles = centers.map((_, i) => ({ com: node(`COM${suffix(i)}`), no: node(`NO${suffix(i)}`), nc: node(`NC${suffix(i)}`) }));
      return new Relay(node, poles, volts / ohms, ohms);
    },
  };
}

const HINT =
  'A coil (A1, A2) that switches isolated contacts: COM connects to NC at rest and to NO when the coil is powered. Drive the coil through a transistor and put a diode across it.';
export const relaySpdt = relay('relay', 'Relay', 1, HINT);
export const relayDpdt = relay('relay-dpdt', 'Relay, 2 poles', 2, `${HINT} This one moves two sets of contacts together.`);
