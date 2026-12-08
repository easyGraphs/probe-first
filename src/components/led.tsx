import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

export const LED_COLORS: Record<string, { vf: number; css: string }> = {
  red: { vf: 1.8, css: '#ff4d4d' },
  yellow: { vf: 2.0, css: '#ffd23f' },
  green: { vf: 2.1, css: '#4ade80' },
  blue: { vf: 3.0, css: '#5b9dff' },
  white: { vf: 3.1, css: '#f4f7ff' },
};
const NVT = 0.05;
/** Absolute maximum continuous current of the usual 5 mm indicator LED. */
const MAX_CURRENT = 0.03;

export interface LedView {
  /** Mean forward current over the last frame, in amps. */
  current: number;
}

/** Shockley diode sized so the forward drop is the colour's typical value at 10 mA. */
export class LedDevice implements SimDevice {
  private readonly is: number;
  private readonly vcrit: number;
  private vd = 0;
  private charge = 0;
  private elapsed = 0;
  private current = 0;

  constructor(private a: number, private k: number, color: string) {
    this.is = 0.01 / Math.exp((LED_COLORS[color] ?? LED_COLORS.red).vf / NVT);
    this.vcrit = NVT * Math.log(NVT / (Math.SQRT2 * this.is));
  }

  stamp(c: Circuit) {
    const e = Math.exp(this.vd / NVT);
    const g = (this.is / NVT) * e;
    c.G(this.a, this.k, g);
    c.I(this.a, this.k, this.is * (e - 1) - g * this.vd);
  }

  update(c: Circuit): boolean {
    let v = c.v(this.a) - c.v(this.k);
    const old = this.vd;
    // SPICE junction limiting: keeps the exponential from overshooting between iterations.
    if (v > this.vcrit && Math.abs(v - old) > 2 * NVT) {
      if (old > 0) {
        const arg = 1 + (v - old) / NVT;
        v = arg > 0 ? old + NVT * Math.log(arg) : this.vcrit;
      } else {
        v = NVT * Math.log(v / NVT);
      }
    }
    this.vd = v;
    return Math.abs(v - old) < 1e-5;
  }

  accept(_c: Circuit, dt: number) {
    this.current = this.is * (Math.exp(this.vd / NVT) - 1);
    this.charge += this.current * dt;
    this.elapsed += dt;
  }

  /** Averages over the frame so PWM dimming shows up as brightness. */
  view(): LedView {
    const current = this.elapsed > 1e-7 ? this.charge / this.elapsed : this.current;
    this.charge = 0;
    this.elapsed = 0;
    return { current };
  }

  adopt(prev: SimDevice) {
    if (prev instanceof LedDevice) this.vd = prev.vd;
  }
}

export const led: ComponentDefinition = {
  type: 'led',
  name: 'LED',
  category: 'Output',
  hint: 'Light-emitting diode. Needs a series resistor.',
  prefix: 'D',
  pins: [
    { id: 'a', x: -20, y: 0 },
    { id: 'k', x: 20, y: 0 },
  ],
  box: { x: -12, y: -12, w: 24, h: 24 },
  defaults: { color: 'red' },
  params: [{ key: 'color', label: 'Colour', kind: 'select', options: Object.keys(LED_COLORS) }],
  Symbol: ({ part, live }) => {
    const color = (LED_COLORS[part.params.color] ?? LED_COLORS.red).css;
    const current = (live as LedView | undefined)?.current ?? 0;
    const glow = Math.min(1, Math.sqrt(Math.max(0, current) / 0.012));
    return (
      <>
        {glow > 0.02 && (
          <>
            <circle r={26} fill={color} opacity={glow * 0.22} />
            <circle r={15} fill={color} opacity={glow * 0.55} />
          </>
        )}
        <path d="M-20 0H-7M7 0H20M7 -8V8" {...line} />
        <path d="M-7 -8V8L7 0Z" {...line} fill={color} fillOpacity={0.25 + glow * 0.75} />
        <path d="M2 -11L7 -17M5 -17H7V-15M8 -9L13 -15M11 -15H13V-13" {...line} strokeWidth={1.1} />
        {current > MAX_CURRENT && (
          <Label x={0} y={18} rot={part.rot} fill="var(--warn)" weight={600}>
            {`${Math.round(current * 1000)} mA — too much`}
          </Label>
        )}
      </>
    );
  },
  createDevice: ({ part, node }) => new LedDevice(node('a'), node('k'), part.params.color),
  limits: (_part, { view }) => {
    const current = (view as LedView | undefined)?.current ?? 0;
    return current > MAX_CURRENT ? [{ what: 'current', value: current, rated: MAX_CURRENT, unit: 'A' }] : [];
  },
};

interface RgbView {
  /** Mean current through the red, green and blue dies, in amps. */
  currents: number[];
}

const RGB = ['red', 'green', 'blue'];

/** Three LEDs in one package sharing a cathode or an anode. */
class RgbLed implements SimDevice {
  private readonly leds: LedDevice[];
  constructor(pins: number[], com: number, commonAnode: boolean) {
    this.leds = RGB.map((color, i) => (commonAnode ? new LedDevice(com, pins[i], color) : new LedDevice(pins[i], com, color)));
  }
  stamp(c: Circuit) {
    for (const led of this.leds) led.stamp(c);
  }
  update(c: Circuit): boolean {
    let settled = true;
    for (const led of this.leds) if (!led.update(c)) settled = false;
    return settled;
  }
  accept(c: Circuit, dt: number) {
    for (const led of this.leds) led.accept(c, dt);
  }
  view(): RgbView {
    return { currents: this.leds.map((led) => led.view().current) };
  }
  adopt(prev: SimDevice) {
    if (prev instanceof RgbLed) this.leds.forEach((led, i) => led.adopt(prev.leds[i]));
  }
}

export const rgbLed: ComponentDefinition = {
  type: 'rgbled',
  name: 'RGB LED',
  category: 'Output',
  hint: 'Red, green and blue LEDs in one package with a shared pin. Each colour needs its own series resistor; mix them with PWM.',
  prefix: 'D',
  hideLabel: true,
  pins: [
    { id: 'R', x: -30, y: -20 },
    { id: 'G', x: -30, y: 0 },
    { id: 'B', x: -30, y: 20 },
    { id: 'COM', x: 30, y: 0 },
  ],
  box: { x: -16, y: -26, w: 32, h: 52 },
  defaults: { common: 'cathode' },
  params: [{ key: 'common', label: 'Common pin', kind: 'select', options: ['cathode', 'anode'] }],
  Symbol: ({ part, live }) => {
    const currents = (live as RgbView | undefined)?.currents ?? [0, 0, 0];
    const level = currents.map((i) => Math.min(1, Math.sqrt(Math.max(0, i) / 0.012)));
    const brightest = Math.max(...level);
    // Scale to the brightest die so a dim mix keeps its hue; opacity carries the brightness.
    const color = `rgb(${level.map((l) => Math.round((brightest > 0 ? l / brightest : 0) * 255)).join(' ')})`;
    return (
      <>
        {brightest > 0.02 && (
          <>
            <circle r={30} fill={color} opacity={brightest * 0.22} />
            <circle r={18} fill={color} opacity={brightest * 0.5} />
          </>
        )}
        <path d="M-30 -20H-14L-9 -8M-30 0H-12M-30 20H-14L-9 8M12 0H30" {...line} />
        <circle r={12} {...line} fill={brightest > 0.02 ? color : 'var(--chip)'} fillOpacity={brightest > 0.02 ? 0.25 + brightest * 0.75 : 1} />
        {['R', 'G', 'B'].map((name, i) => (
          <Label key={name} x={-24} y={-26 + i * 20} rot={part.rot} size={6} fill={['#ff6b6b', '#4ade80', '#6ea8ff'][i]}>
            {name}
          </Label>
        ))}
        <Label x={24} y={-6} rot={part.rot} size={6}>
          {part.params.common === 'anode' ? '+' : '−'}
        </Label>
        {currents.some((i) => i > MAX_CURRENT) && (
          <Label x={0} y={34} rot={part.rot} fill="var(--warn)" weight={600} size={7.5}>
            too much current
          </Label>
        )}
      </>
    );
  },
  createDevice: ({ part, node }) => new RgbLed([node('R'), node('G'), node('B')], node('COM'), part.params.common === 'anode'),
  limits: (_part, { view }) =>
    ((view as RgbView | undefined)?.currents ?? []).flatMap((current, i) =>
      current > MAX_CURRENT ? [{ what: `current in the ${RGB[i]} LED`, value: current, rated: MAX_CURRENT, unit: 'A' }] : [],
    ),
};
