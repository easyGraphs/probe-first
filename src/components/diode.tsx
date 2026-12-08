import type { ComponentDefinition, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Circuit } from '../sim/circuit';
import { line } from './kit';

/** Forward drop at 10 mA and the slope of the exponential (n·Vt) for each kind. */
const KINDS: Record<string, { vf: number; nvt: number; bar: string }> = {
  rectifier: { vf: 0.65, nvt: 0.045, bar: 'M7 -8V8' },
  schottky: { vf: 0.3, nvt: 0.028, bar: 'M7 -8V8M7 -8H10.5V-5M7 8H3.5V5' },
  zener: { vf: 0.7, nvt: 0.045, bar: 'M7 -8V8M7 -8L10.5 -11M7 8L3.5 11' },
};
/** Zener: reverse current at the rated voltage, and how sharp the knee is. */
const ZENER_TEST_CURRENT = 0.005;
const ZENER_NVT = 0.03;

/** SPICE junction limiting: keeps an exponential from overshooting between Newton iterations. */
export function limit(v: number, old: number, nvt: number, vcrit: number): number {
  if (v > vcrit && Math.abs(v - old) > 2 * nvt) {
    if (old > 0) {
      const arg = 1 + (v - old) / nvt;
      return arg > 0 ? old + nvt * Math.log(arg) : vcrit;
    }
    return nvt * Math.log(v / nvt);
  }
  return v;
}

/**
 * Shockley diode. With `vz` set it also conducts in reverse above that
 * voltage, as a second exponential mirrored around −vz.
 */
class DiodeDevice implements SimDevice {
  private readonly is: number;
  private readonly vcrit: number;
  private readonly zcrit = ZENER_NVT * Math.log(ZENER_NVT / (Math.SQRT2 * ZENER_TEST_CURRENT));
  private vd = 0;

  constructor(
    private a: number,
    private k: number,
    private nvt: number,
    vf: number,
    private vz: number | null,
  ) {
    this.is = 0.01 / Math.exp(vf / nvt);
    this.vcrit = nvt * Math.log(nvt / (Math.SQRT2 * this.is));
  }

  stamp(c: Circuit) {
    const e = Math.exp(this.vd / this.nvt);
    let g = (this.is / this.nvt) * e;
    let i = this.is * (e - 1);
    if (this.vz !== null) {
      const z = ZENER_TEST_CURRENT * Math.exp((-this.vd - this.vz) / ZENER_NVT);
      g += z / ZENER_NVT;
      i -= z;
    }
    c.G(this.a, this.k, g);
    c.I(this.a, this.k, i - g * this.vd);
  }

  update(c: Circuit): boolean {
    let v = c.v(this.a) - c.v(this.k);
    const old = this.vd;
    if (v >= 0 || this.vz === null) v = limit(v, old, this.nvt, this.vcrit);
    // In breakdown the roles are mirrored: limit the voltage beyond −vz instead.
    else v = -this.vz - limit(-v - this.vz, -old - this.vz, ZENER_NVT, this.zcrit);
    this.vd = v;
    return Math.abs(v - old) < 1e-5;
  }

  adopt(prev: SimDevice) {
    // The operating point only carries over to the same diode: at another type's, the exponentials overflow.
    if (prev instanceof DiodeDevice && prev.nvt === this.nvt && prev.is === this.is && prev.vz === this.vz) this.vd = prev.vd;
  }
}

export const diode: ComponentDefinition = {
  type: 'diode',
  name: 'Diode',
  category: 'Semiconductors',
  hint: 'Conducts from anode to cathode (the bar). Rectifier: 0.65 V drop. Schottky: 0.3 V. Zener: also conducts backwards once the reverse voltage reaches its rating.',
  prefix: 'D',
  pins: [
    { id: 'a', x: -20, y: 0 },
    { id: 'k', x: 20, y: 0 },
  ],
  box: { x: -12, y: -12, w: 24, h: 24 },
  defaults: { kind: 'rectifier', vz: 5.1 },
  params: [
    { key: 'kind', label: 'Type', kind: 'select', options: Object.keys(KINDS) },
    { key: 'vz', label: 'Zener voltage (zener only)', kind: 'value', unit: 'V' },
  ],
  valueLabel: (part) => (part.params.kind === 'zener' ? `${formatSI(part.params.vz)}V` : ''),
  Symbol: ({ part }) => (
    <>
      <path d={`M-20 0H-7M7 0H20${(KINDS[part.params.kind] ?? KINDS.rectifier).bar}`} {...line} />
      <path d="M-7 -8V8L7 0Z" {...line} fill="var(--ink)" fillOpacity={0.35} />
    </>
  ),
  createDevice({ part, node }) {
    const kind = KINDS[part.params.kind] ?? KINDS.rectifier;
    const vz = part.params.kind === 'zener' ? Math.max(Number(part.params.vz) || 0, 0.5) : null;
    return new DiodeDevice(node('a'), node('k'), kind.nvt, kind.vf, vz);
  },
};

/** The same diode, placed as a Schottky: a palette entry of its own, since it is asked for by name. */
export const schottky: ComponentDefinition = {
  ...diode,
  type: 'schottky',
  name: 'Schottky Diode',
  hint: 'Diode with a low forward drop, about 0.3 V: for flyback diodes on motor drivers, bootstrap supplies and reverse-polarity protection. The Type setting turns it into a rectifier or a zener.',
  defaults: { ...diode.defaults, kind: 'schottky' },
};
