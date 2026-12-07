import type { ComponentDefinition, PinDef, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

/** Infrared LED: 1.2 V forward drop at 10 mA. */
const NVT = 0.045;
const IS = 0.01 / Math.exp(1.2 / NVT);
const VCRIT = NVT * Math.log(NVT / (Math.SQRT2 * IS));
/** Sets the knee of the output curve: the transistor is saturated below roughly 0.2 V. */
const VSAT = 0.05;
const LEAK = 1e-9;

/**
 * One LED and phototransistor pair. The collector current is CTR × LED
 * current, falling smoothly to zero as the collector-emitter voltage does:
 *   Ic = CTR · If · (1 − exp(−Vce / VSAT))
 * The two sides share no node, so they can sit on unrelated supplies.
 * Switching is instantaneous; real parts take a few microseconds.
 */
class Channel {
  private vd = 0;
  private vce = 0;
  private charge = 0;
  private elapsed = 0;

  constructor(
    private a: number,
    private k: number,
    private c: number,
    private e: number,
    private ctr: number,
  ) {}

  private ledCurrent() {
    return IS * (Math.exp(this.vd / NVT) - 1);
  }

  stamp(ckt: Circuit) {
    const { a, k, c, e } = this;
    const exp = Math.exp(this.vd / NVT);
    const gd = (IS / NVT) * exp;
    const led = IS * (exp - 1);
    ckt.G(a, k, gd);
    ckt.I(a, k, led - gd * this.vd);

    // Output: a current source steered by the LED, with its slopes against both voltages.
    const forward = this.vce >= 0;
    const shape = forward ? 1 - Math.exp(-this.vce / VSAT) : this.vce / VSAT;
    const slope = forward ? Math.exp(-this.vce / VSAT) / VSAT : 1 / VSAT;
    const ic = this.ctr * led * shape;
    const gm = this.ctr * gd * shape;
    const go = this.ctr * led * slope;
    const rest = ic - gm * this.vd - go * this.vce;
    for (const [node, sign] of [[c, 1], [e, -1]] as const) {
      ckt.transfer(node, a, sign * gm);
      ckt.transfer(node, k, -sign * gm);
      ckt.transfer(node, c, sign * go);
      ckt.transfer(node, e, -sign * go);
      ckt.out(node, sign * rest);
    }
    ckt.G(c, e, LEAK);
  }

  update(ckt: Circuit): boolean {
    let vd = ckt.v(this.a) - ckt.v(this.k);
    if (vd > VCRIT && Math.abs(vd - this.vd) > 2 * NVT) {
      if (this.vd > 0) {
        const arg = 1 + (vd - this.vd) / NVT;
        vd = arg > 0 ? this.vd + NVT * Math.log(arg) : VCRIT;
      } else {
        vd = NVT * Math.log(vd / NVT);
      }
    }
    const vce = ckt.v(this.c) - ckt.v(this.e);
    const settled = Math.abs(vd - this.vd) < 1e-5 && Math.abs(vce - this.vce) < 1e-5;
    this.vd = vd;
    this.vce = vce;
    return settled;
  }

  accept(dt: number) {
    this.charge += this.ledCurrent() * dt;
    this.elapsed += dt;
  }

  /** Mean LED current since the last call. */
  current(): number {
    const mean = this.elapsed > 1e-7 ? this.charge / this.elapsed : this.ledCurrent();
    this.charge = this.elapsed = 0;
    return mean;
  }

  adopt(prev: Channel) {
    this.vd = prev.vd;
    this.vce = prev.vce;
  }
}

interface OptoView {
  /** Mean LED current of each channel, in amps. */
  currents: number[];
}

class Optocoupler implements SimDevice {
  constructor(private channels: Channel[]) {}
  stamp(c: Circuit) {
    for (const ch of this.channels) ch.stamp(c);
  }
  update(c: Circuit): boolean {
    let settled = true;
    for (const ch of this.channels) if (!ch.update(c)) settled = false;
    return settled;
  }
  accept(_c: Circuit, dt: number) {
    for (const ch of this.channels) ch.accept(dt);
  }
  view(): OptoView {
    return { currents: this.channels.map((ch) => ch.current()) };
  }
  adopt(prev: SimDevice) {
    if (prev instanceof Optocoupler && prev.channels.length === this.channels.length) {
      this.channels.forEach((ch, i) => ch.adopt(prev.channels[i]));
    }
  }
}

/** LED and phototransistor between x = ±w, with the four leads at y = ±10. */
function ChannelSymbol({ w, y, lit }: { w: number; y: number; lit: boolean }) {
  const beam = lit ? '#ff6b5e' : 'var(--ink)';
  return (
    <g transform={`translate(0 ${y})`}>
      <path d={`M${-w} -10H-14V-4M-14 4V10H${-w}M-19 4H-9`} {...line} strokeWidth={1.3} />
      <path d="M-19 -4H-9L-14 4Z" fill={lit ? '#ff6b5e' : 'var(--ink)'} stroke="var(--ink)" strokeWidth={1} strokeLinejoin="round" />
      <path d="M-6 -3L2 -3M-6 3L2 3" stroke={beam} strokeWidth={1.1} opacity={lit ? 1 : 0.55} fill="none" />
      <path d="M2 -3L-0.5 -5V-1ZM2 3L-0.5 1V5Z" fill={beam} opacity={lit ? 1 : 0.55} />
      <path d={`M9 -7V7M9 -3L18 -8V-10H${w}M9 3L18 8V10H${w}`} {...line} strokeWidth={1.3} />
      <path d="M18 8L13.2 7.6L15.2 4.2Z" fill="var(--ink)" stroke="var(--ink)" strokeWidth={0.8} strokeLinejoin="round" />
    </g>
  );
}

interface Options {
  type: string;
  name: string;
  hint: string;
  channels: number;
  /** Text printed on the package, if any. */
  marking?: string;
  ctr: number;
}

function optocoupler({ type, name, hint, channels, marking, ctr }: Options): ComponentDefinition {
  const single = channels === 1;
  const suffix = (i: number) => (single ? '' : String(i + 1));
  const top = -(channels - 1) * 20;
  const pins: PinDef[] = [];
  for (let i = 0; i < channels; i++) {
    const y = top + i * 40;
    pins.push(
      { id: `A${suffix(i)}`, x: -40, y: y - 10 },
      { id: `K${suffix(i)}`, x: -40, y: y + 10 },
      { id: `C${suffix(i)}`, x: 40, y: y - 10 },
      { id: `E${suffix(i)}`, x: 40, y: y + 10 },
    );
  }
  const height = channels * 40 + (marking ? 14 : 4);
  const boxTop = top - 22;
  return {
    type,
    name,
    category: 'Semiconductors',
    hint,
    prefix: 'U',
    pins,
    box: { x: -30, y: boxTop, w: 60, h: height },
    defaults: { ctr },
    params: [{ key: 'ctr', label: 'Current transfer ratio', kind: 'value', unit: '%' }],
    Symbol: ({ part, live }) => {
      const currents = (live as OptoView | undefined)?.currents;
      return (
        <>
          <rect x={-30} y={boxTop} width={60} height={height} rx={4} {...line} fill="var(--chip)" />
          {!single && <circle cx={-24} cy={boxTop + 6} r={1.8} fill="var(--ink)" />}
          {Array.from({ length: channels }, (_, i) => (
            <g key={i}>
              {i > 0 && <path d={`M-30 ${top + i * 40 - 20}H30`} stroke="var(--ink)" strokeWidth={0.6} strokeDasharray="2 3" opacity={0.5} />}
              <path d={`M-40 ${top + i * 40 - 10}H-30M-40 ${top + i * 40 + 10}H-30M30 ${top + i * 40 - 10}H40M30 ${top + i * 40 + 10}H40`} {...line} />
              <ChannelSymbol w={30} y={top + i * 40} lit={(currents?.[i] ?? 0) > 0.0005} />
            </g>
          ))}
          {marking && (
            <Label x={0} y={boxTop + height - 7} rot={part.rot} size={6.5}>
              {marking}
            </Label>
          )}
        </>
      );
    },
    createDevice: ({ part, node }) => {
      const gain = Math.max(0, Number(part.params.ctr) || 0) / 100;
      return new Optocoupler(
        Array.from({ length: channels }, (_, i) =>
          new Channel(node(`A${suffix(i)}`), node(`K${suffix(i)}`), node(`C${suffix(i)}`), node(`E${suffix(i)}`), gain),
        ),
      );
    },
  };
}

export const opto = optocoupler({
  type: 'optocoupler',
  name: 'Optocoupler',
  hint: 'An LED and a phototransistor in one package (PC817 class): passes a signal between circuits with no electrical connection. The LED needs a series resistor.',
  channels: 1,
  ctr: 100,
});

export const tlp291x4 = optocoupler({
  type: 'tlp291-4',
  name: 'TLP291-4',
  hint: 'Four independent optocouplers in a 16-pin package. Pins 1-8 on the left are the LEDs (A, K per channel); pins 16-9 on the right are the collectors and emitters.',
  channels: 4,
  marking: 'TLP291-4',
  ctr: 100,
});
