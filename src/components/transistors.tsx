import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Part } from '../core/types';
import type { Circuit } from '../sim/circuit';
import { line } from './kit';

const VT = 0.02585;
const GMIN = 1e-12;

/** SPICE junction limiting: stops the diode exponential overshooting between Newton iterations. */
function limitJunction(v: number, old: number, vt: number, vcrit: number): number {
  if (v > vcrit && Math.abs(v - old) > 2 * vt) {
    if (old > 0) {
      const arg = 1 + (v - old) / vt;
      return arg > 0 ? old + vt * Math.log(arg) : vcrit;
    }
    return vt * Math.log(v / vt);
  }
  return v;
}

/** A small-signal transistor in a TO-92 case is limited by the heat it can shed, in watts. */
const overPower =
  (rated: number): ComponentDefinition['limits'] =>
  (_part, { watts }) =>
    watts !== undefined && watts > rated ? [{ what: 'power', value: watts, rated, unit: 'W' }] : [];

// ------------------------------------------------------------------ BJT

const BJT_IS = 1e-14;
const BJT_BETA_R = 2;
const BJT_VCRIT = VT * Math.log(VT / (Math.SQRT2 * BJT_IS));

/**
 * Bipolar transistor, Ebers-Moll transport model. `polarity` is +1 for NPN and
 * -1 for PNP; all junction voltages are handled in the NPN sense.
 */
class Bjt implements SimDevice {
  private vbe = 0;
  private vbc = 0;

  constructor(
    private b: number,
    private c: number,
    private e: number,
    private polarity: 1 | -1,
    private beta: number,
  ) {}

  stamp(ckt: Circuit) {
    const { b, c, e, polarity: p, beta } = this;
    const ef = Math.exp(this.vbe / VT);
    const er = Math.exp(this.vbc / VT);
    const iF = BJT_IS * (ef - 1);
    const iR = BJT_IS * (er - 1);
    const gF = (BJT_IS / VT) * ef + GMIN;
    const gR = (BJT_IS / VT) * er + GMIN;

    // Terminal currents (into the device) and their slopes against Vbe and Vbc.
    const ic = iF - iR * (1 + 1 / BJT_BETA_R);
    const ib = iF / beta + iR / BJT_BETA_R;
    const icBe = gF;
    const icBc = -gR * (1 + 1 / BJT_BETA_R);
    const ibBe = gF / beta;
    const ibBc = gR / BJT_BETA_R;

    const row = (node: number, be: number, bc: number, i0: number) => {
      ckt.transfer(node, b, be + bc);
      ckt.transfer(node, e, -be);
      ckt.transfer(node, c, -bc);
      ckt.out(node, p * (i0 - be * this.vbe - bc * this.vbc));
    };
    row(c, icBe, icBc, ic);
    row(b, ibBe, ibBc, ib);
    row(e, -(icBe + ibBe), -(icBc + ibBc), -(ic + ib));
  }

  update(ckt: Circuit): boolean {
    const p = this.polarity;
    const vbe = limitJunction(p * (ckt.v(this.b) - ckt.v(this.e)), this.vbe, VT, BJT_VCRIT);
    const vbc = limitJunction(p * (ckt.v(this.b) - ckt.v(this.c)), this.vbc, VT, BJT_VCRIT);
    const settled = Math.abs(vbe - this.vbe) < 1e-5 && Math.abs(vbc - this.vbc) < 1e-5;
    this.vbe = vbe;
    this.vbc = vbc;
    return settled;
  }

  adopt(prev: SimDevice) {
    if (prev instanceof Bjt && prev.polarity === this.polarity) {
      this.vbe = prev.vbe;
      this.vbc = prev.vbc;
    }
  }
}

const bjtBody = (
  <>
    <circle cx={2} cy={0} r={20} {...line} fill="var(--chip)" />
    <path d="M-30 0H-6M-6 -12V12M-6 -5L10 -18V-30M-6 5L10 18V30" {...line} />
  </>
);

function bjt(type: string, name: string, polarity: 1 | -1, hint: string, arrow: string): ComponentDefinition {
  return {
    type,
    name,
    category: 'Semiconductors',
    hint,
    prefix: 'Q',
    labelBeside: true,
    pins: [
      { id: 'B', x: -30, y: 0 },
      { id: 'C', x: 10, y: -30 },
      { id: 'E', x: 10, y: 30 },
    ],
    box: { x: -20, y: -20, w: 44, h: 40 },
    defaults: { beta: 200 },
    params: [{ key: 'beta', label: 'Current gain (hFE)', kind: 'value' }],
    Symbol: () => (
      <>
        {bjtBody}
        <path d={arrow} fill="var(--ink)" stroke="var(--ink)" strokeWidth={1} strokeLinejoin="round" />
      </>
    ),
    createDevice: ({ part, node }) =>
      new Bjt(node('B'), node('C'), node('E'), polarity, Math.max(1, Number(part.params.beta) || 200)),
    limits: overPower(0.5), // BC547 / BC557 in TO-92
  };
}

export const npn = bjt(
  'npn',
  'NPN transistor',
  1,
  'General-purpose NPN (2N2222 / BC547 class). Conducts collector to emitter when the base is driven high.',
  'M9 17.2L1.7 15.1L5.5 10.5Z',
);

export const pnp = bjt(
  'pnp',
  'PNP transistor',
  -1,
  'General-purpose PNP (2N2907 / BC557 class). Conducts emitter to collector when the base is pulled low.',
  'M-3 7.4L0.5 14.1L4.3 9.5Z',
);

// --------------------------------------------------------------- MOSFET

const DIODE_IS = 1e-12;
const DIODE_VT = 0.03;
const DIODE_VCRIT = DIODE_VT * Math.log(DIODE_VT / (Math.SQRT2 * DIODE_IS));
/** Largest change in a MOSFET's operating point per Newton iteration, in volts. */
const MOS_STEP = 1.5;

/**
 * Enhancement MOSFET, square-law (SPICE level 1) with its body diode.
 * `polarity` is +1 for N-channel and -1 for P-channel.
 */
class Mosfet implements SimDevice {
  private vgs = 0;
  private vds = 0;
  /** Body-diode voltage: source to drain for N-channel. */
  private vbd = 0;

  constructor(
    private g: number,
    private d: number,
    private s: number,
    private polarity: 1 | -1,
    private vth: number,
    private k: number,
  ) {}

  stamp(ckt: Circuit) {
    const { g, polarity: p, k } = this;
    // The channel is symmetric: whichever end is at the lower potential acts as the source.
    const reversed = this.vds < 0;
    const d = reversed ? this.s : this.d;
    const s = reversed ? this.d : this.s;
    const vds = Math.abs(this.vds);
    const vgs = reversed ? this.vgs - this.vds : this.vgs;
    const vov = vgs - this.vth;

    let id = 0;
    let gm = 0;
    let gds = 0;
    if (vov > 0) {
      if (vds < vov) {
        id = k * (vov * vds - (vds * vds) / 2);
        gm = k * vds;
        gds = k * (vov - vds);
      } else {
        id = (k / 2) * vov * vov;
        gm = k * vov;
      }
    }
    gds += 1e-9;
    id += 1e-9 * vds;

    const constant = p * (id - gm * vgs - gds * vds);
    ckt.transfer(d, g, gm);
    ckt.transfer(d, d, gds);
    ckt.transfer(d, s, -(gm + gds));
    ckt.out(d, constant);
    ckt.transfer(s, g, -gm);
    ckt.transfer(s, d, -gds);
    ckt.transfer(s, s, gm + gds);
    ckt.out(s, -constant);

    const e = Math.exp(this.vbd / DIODE_VT);
    const gd = (DIODE_IS / DIODE_VT) * e + GMIN;
    ckt.G(this.s, this.d, gd);
    ckt.I(this.s, this.d, p * (DIODE_IS * (e - 1) - gd * this.vbd));
  }

  update(ckt: Circuit): boolean {
    const p = this.polarity;
    const step = (target: number, old: number) => old + Math.max(-MOS_STEP, Math.min(MOS_STEP, target - old));
    const vgs = step(p * (ckt.v(this.g) - ckt.v(this.s)), this.vgs);
    const vds = step(p * (ckt.v(this.d) - ckt.v(this.s)), this.vds);
    const vbd = limitJunction(p * (ckt.v(this.s) - ckt.v(this.d)), this.vbd, DIODE_VT, DIODE_VCRIT);
    const settled =
      Math.abs(vgs - this.vgs) < 1e-5 && Math.abs(vds - this.vds) < 1e-5 && Math.abs(vbd - this.vbd) < 1e-5;
    this.vgs = vgs;
    this.vds = vds;
    this.vbd = vbd;
    return settled;
  }

  adopt(prev: SimDevice) {
    if (prev instanceof Mosfet && prev.polarity === this.polarity) {
      this.vgs = prev.vgs;
      this.vds = prev.vds;
      this.vbd = prev.vbd;
    }
  }
}

function mosfet(type: string, name: string, polarity: 1 | -1, hint: string, arrow: string): ComponentDefinition {
  return {
    type,
    name,
    category: 'Semiconductors',
    hint,
    prefix: 'M',
    labelBeside: true,
    pins: [
      { id: 'G', x: -30, y: 0 },
      { id: 'D', x: 10, y: -30 },
      { id: 'S', x: 10, y: 30 },
    ],
    box: { x: -20, y: -22, w: 44, h: 44 },
    defaults: { vth: 2, k: 1 },
    params: [
      { key: 'vth', label: 'Threshold', kind: 'value', unit: 'V' },
      { key: 'k', label: 'Gain (A/V²)', kind: 'value' },
    ],
    valueLabel: (part: Part) => `Vth ${part.params.vth}V`,
    Symbol: () => (
      <>
        <circle cx={2} cy={0} r={22} {...line} fill="var(--chip)" />
        <path
          d="M-30 0H-11M-11 -12V12M-5 -16V-8M-5 -4V4M-5 8V16M-5 -12H10V-30M-5 12H10V30M-5 0H10V12"
          {...line}
        />
        <path d={arrow} fill="var(--ink)" stroke="var(--ink)" strokeWidth={1} strokeLinejoin="round" />
      </>
    ),
    createDevice: ({ part, node }) =>
      new Mosfet(
        node('G'),
        node('D'),
        node('S'),
        polarity,
        Math.abs(Number(part.params.vth) || 0),
        Math.max(1e-6, Number(part.params.k) || 1),
      ),
    limits: overPower(0.4), // 2N7000 in TO-92
  };
}

export const nmos = mosfet(
  'nmos',
  'N-channel MOSFET',
  1,
  'Logic-level N-MOSFET (2N7000 class). Turns on when the gate is above the source by more than the threshold.',
  'M-4 0L3 -3.5V3.5Z',
);

export const pmos = mosfet(
  'pmos',
  'P-channel MOSFET',
  -1,
  'P-MOSFET for high-side switching. Turns on when the gate is below the source by more than the threshold.',
  'M9 0L2 -3.5V3.5Z',
);
