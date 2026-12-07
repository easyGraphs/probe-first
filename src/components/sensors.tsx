/** Sensors whose surroundings (light, temperature, distance) are set from the inspector. */
import type { ComponentDefinition, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

const twoPins = [
  { id: 'a', x: -20, y: 0 },
  { id: 'b', x: 20, y: 0 },
];
const ZIGZAG = 'M-20 0H-12L-10 -5L-6 5L-2 -5L2 5L6 -5L10 5L12 0H20';

// ---------------------------------------------------------------- photoresistor

/** GL5528 class: about 1 MΩ in the dark, 10 kΩ in room light, 500 Ω in sunlight. */
const ldrOhms = (light: number) => 1e6 * 10 ** (-3.3 * light);

export const ldr: ComponentDefinition = {
  type: 'ldr',
  name: 'Photoresistor',
  category: 'Sensor',
  hint: 'Light-dependent resistor: about 1 MΩ in the dark, falling to a few hundred ohms in bright light. Set the light with the slider. Use it in a divider with a 10 kΩ resistor.',
  prefix: 'LDR',
  pins: twoPins,
  box: { x: -14, y: -14, w: 28, h: 28 },
  defaults: { light: 0.6 },
  params: [{ key: 'light', label: 'Light', kind: 'slider' }],
  valueLabel: (part) => `${Math.round(clamp(part.params.light, 0, 1, 0.6) * 100)}% · ${formatSI(ldrOhms(clamp(part.params.light, 0, 1, 0.6)), 2)}Ω`,
  Symbol: ({ part }) => (
    <>
      <path d={ZIGZAG} {...line} />
      <circle cx={0} cy={0} r={13} fill="none" stroke="var(--ink)" strokeWidth={1.1} />
      <path
        d="M-15 -22L-9 -15M-11.5 -14.5L-9 -15L-9.3 -17.6M-7 -24L-1 -17M-3.5 -16.5L-1 -17L-1.3 -19.6"
        fill="none"
        stroke="#ffd23f"
        strokeWidth={1.2}
        strokeLinecap="round"
        opacity={0.25 + 0.75 * clamp(part.params.light, 0, 1, 0.6)}
      />
    </>
  ),
  createDevice: ({ node, part }) => {
    const [a, b] = [node('a'), node('b')];
    const g = 1 / ldrOhms(clamp(part.params.light, 0, 1, 0.6));
    return { stamp: (c) => c.G(a, b, g) };
  },
};

// ---------------------------------------------------------------- thermistor

const ntcOhms = (r25: number, beta: number, celsius: number) => r25 * Math.exp(beta * (1 / (celsius + 273.15) - 1 / 298.15));

export const ntc: ComponentDefinition = {
  type: 'ntc',
  name: 'Thermistor (NTC)',
  category: 'Sensor',
  hint: 'Resistor whose value falls as it warms up, following the Beta equation. Set the temperature with the slider. Use it in a divider with a resistor of its 25 °C value.',
  prefix: 'RT',
  pins: twoPins,
  box: { x: -14, y: -10, w: 28, h: 20 },
  defaults: { r: 10000, beta: 3950, temp: 25 },
  params: [
    { key: 'r', label: 'Resistance at 25 °C', kind: 'value', unit: 'Ω' },
    { key: 'beta', label: 'Beta', kind: 'value', unit: 'K' },
    { key: 'temp', label: 'Temperature', kind: 'slider', min: -20, max: 120, step: 1 },
  ],
  valueLabel: (part) => `${clamp(part.params.temp, -55, 150, 25)}°C`,
  Symbol: () => (
    <>
      <path d={ZIGZAG} {...line} />
      <path d="M-12 9H-7L8 -9" {...line} strokeWidth={1.2} />
    </>
  ),
  createDevice: ({ node, part }) => {
    const [a, b] = [node('a'), node('b')];
    const ohms = ntcOhms(Number(part.params.r) || 10000, Number(part.params.beta) || 3950, clamp(part.params.temp, -55, 150, 25));
    return { stamp: (c) => c.G(a, b, 1 / Math.max(ohms, 1)) };
  },
};

// ---------------------------------------------------------------- shared output stage

/** Output resistance of a sensor's logic pin. */
const R_DRIVE = 50;
const SETTLED = 1e-9;

// ---------------------------------------------------------------- ultrasonic ranger

/** After the trigger pulse the module sends its burst before raising ECHO. */
const BURST = 460e-6;
/** Echo time per centimetre, there and back at 343 m/s. */
const ECHO_PER_CM = 2 / 34_300;
/** ECHO stays high this long when nothing comes back. */
const NO_ECHO = 0.038;
const MAX_RANGE = 400;

interface RangerView {
  measuring: boolean;
  powered: boolean;
}

/** HC-SR04: a 10 µs pulse on TRIG starts a measurement; ECHO is then high for the sound's travel time. */
class Ranger implements SimDevice {
  private powered = false;
  private trig = false;
  private trigRise = 0;
  private echo = false;
  /** When ECHO changes next. */
  private next = Infinity;
  private echoTime = 0;

  constructor(private vcc: number, private trigPin: number, private echoPin: number, private gnd: number, private cm: number) {}

  stamp(c: Circuit) {
    if (!this.powered) return;
    c.G(this.vcc, this.gnd, (this.next < Infinity ? 0.015 : 0.002) / 5);
    c.G(this.echoPin, this.echo ? this.vcc : this.gnd, 1 / R_DRIVE);
  }

  due() {
    return this.next;
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.gnd);
    const supply = c.v(this.vcc) - gnd;
    const powered = supply > 3;
    let changed = powered !== this.powered;
    this.powered = powered;
    if (!powered) {
      changed ||= this.echo;
      this.echo = false;
      this.next = Infinity;
      this.trig = false;
      return changed;
    }
    const trig = c.v(this.trigPin) - gnd > supply * 0.4;
    if (trig && !this.trig) this.trigRise = c.time;
    if (!trig && this.trig && this.next === Infinity && c.time - this.trigRise > 8e-6) {
      this.next = c.time + BURST;
      this.echoTime = this.cm > MAX_RANGE ? NO_ECHO : this.cm * ECHO_PER_CM;
    }
    this.trig = trig;
    if (c.time >= this.next - SETTLED) {
      this.echo = !this.echo;
      this.next = this.echo ? c.time + this.echoTime : Infinity;
      changed = true;
    }
    return changed;
  }

  view(): RangerView {
    return { measuring: this.next < Infinity, powered: this.powered };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Ranger)) return;
    for (const key of ['powered', 'trig', 'trigRise', 'echo', 'next', 'echoTime'] as const) (this as any)[key] = prev[key];
  }
}

const RANGER_PINS = ['VCC', 'TRIG', 'ECHO', 'GND'];

export const hcsr04: ComponentDefinition = {
  type: 'hcsr04',
  name: 'Ultrasonic ranger HC-SR04',
  category: 'Sensor',
  hint: 'Distance sensor: pulse TRIG high for 10 µs, then time how long ECHO stays high (58 µs per centimetre). Set the distance to the obstacle with the slider; past 400 cm nothing comes back. Needs 5 V.',
  prefix: 'US',
  hideLabel: true,
  pins: RANGER_PINS.map((id, i) => ({ id, x: -50, y: -30 + i * 20 })),
  box: { x: -30, y: -40, w: 94, h: 80 },
  defaults: { distance: 50 },
  params: [{ key: 'distance', label: 'Distance, cm', kind: 'slider', min: 2, max: 420, step: 1 }],
  Symbol: ({ part, live }) => {
    const view = live as RangerView | undefined;
    const cm = clamp(part.params.distance, 2, 420, 50);
    return (
      <>
        <rect x={-30} y={-40} width={94} height={80} rx={5} {...line} fill="var(--chip)" />
        {RANGER_PINS.map((name, i) => (
          <g key={name}>
            <path d={`M-50 ${-30 + i * 20}H-30`} {...line} />
            <Label x={-26.5} y={-30 + i * 20} rot={part.rot} anchor="start" size={5.5}>
              {name}
            </Label>
          </g>
        ))}
        {[-19, 19].map((y) => (
          <g key={y}>
            <circle cx={43} cy={y} r={15} fill="none" stroke="var(--ink)" strokeWidth={1.4} />
            <circle cx={43} cy={y} r={10} fill={view?.measuring ? 'var(--ok)' : 'none'} fillOpacity={0.35} stroke="var(--ink)" strokeWidth={0.7} strokeDasharray="1 2" />
          </g>
        ))}
        <Label x={8} y={0} rot={part.rot} size={7.5} weight={600} fill={view?.powered ? 'var(--ok)' : 'var(--ink)'}>
          {cm > MAX_RANGE ? 'no echo' : `${cm} cm`}
        </Label>
      </>
    );
  },
  createDevice: ({ node, part }) => new Ranger(node('VCC'), node('TRIG'), node('ECHO'), node('GND'), clamp(part.params.distance, 2, 420, 50)),
};

// ---------------------------------------------------------------- DHT22

/** Pull-up on the data line, as fitted on the sensor modules. */
const DHT_PULLUP = 10_000;
/** The host asks for a reading by holding the line low at least this long. */
const DHT_START = 0.0008;

/**
 * DHT22 / AM2302 temperature and humidity sensor. After the host's start pulse
 * it answers with 80 µs low, 80 µs high and 40 bits, each 50 µs low followed by
 * 26 µs (0) or 70 µs (1) high: humidity ×10, temperature ×10, checksum.
 */
class Dht22 implements SimDevice {
  private powered = false;
  private low = false; // the sensor is holding the line down
  private hostLow = false;
  private hostFall = 0;
  /** Times at which the sensor's output flips, soonest last. */
  private flips: number[] = [];

  constructor(private vcc: number, private data: number, private gnd: number, private celsius: number, private humidity: number) {}

  stamp(c: Circuit) {
    c.G(this.data, this.vcc, 1 / DHT_PULLUP);
    if (!this.powered) return;
    c.G(this.vcc, this.gnd, (this.flips.length ? 0.0015 : 0.00005) / 5);
    if (this.low) c.G(this.data, this.gnd, 1 / R_DRIVE);
  }

  due() {
    return this.flips.length ? this.flips[this.flips.length - 1] : Infinity;
  }

  private frame(): number[] {
    const h = Math.round(this.humidity * 10);
    const t = Math.round(Math.abs(this.celsius) * 10) | (this.celsius < 0 ? 0x8000 : 0);
    const bytes = [h >> 8, h & 0xff, t >> 8, t & 0xff];
    bytes.push(bytes.reduce((sum, b) => sum + b, 0) & 0xff);
    return bytes;
  }

  /** Flip times for a whole answer starting at `t`. */
  private answer(t: number) {
    const flips: number[] = [];
    const after = (seconds: number) => flips.push((t += seconds));
    after(30e-6); // low
    after(80e-6); // high
    after(80e-6); // low: first bit
    for (const byte of this.frame()) {
      for (let bit = 7; bit >= 0; bit--) {
        after(50e-6); // high
        after((byte >> bit) & 1 ? 70e-6 : 26e-6); // low
      }
    }
    after(50e-6); // release
    this.flips = flips.reverse();
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.gnd);
    const supply = c.v(this.vcc) - gnd;
    const powered = supply > 3;
    let changed = powered !== this.powered;
    this.powered = powered;
    if (!powered) {
      changed ||= this.low;
      this.low = false;
      this.flips = [];
      this.hostLow = false;
      return changed;
    }
    if (this.flips.length) {
      if (c.time >= this.flips[this.flips.length - 1] - SETTLED) {
        this.flips.pop();
        this.low = !this.low;
        changed = true;
      }
      return changed;
    }
    const low = c.v(this.data) - gnd < supply * 0.3;
    if (low && !this.hostLow) this.hostFall = c.time;
    if (!low && this.hostLow && c.time - this.hostFall >= DHT_START) this.answer(c.time);
    this.hostLow = low;
    return changed;
  }

  view() {
    return { powered: this.powered, sending: this.flips.length > 0 };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Dht22)) return;
    for (const key of ['powered', 'low', 'hostLow', 'hostFall', 'flips'] as const) (this as any)[key] = prev[key];
  }
}

const DHT_PINS = ['VCC', 'DATA', 'GND'];

export const dht22: ComponentDefinition = {
  type: 'dht22',
  name: 'DHT22 temperature / humidity',
  category: 'Sensor',
  hint: 'Digital temperature and humidity sensor (AM2302) on one data wire, read with the DHT library. Set the temperature and humidity with the sliders. The data pull-up is built in, as on the sensor modules.',
  prefix: 'TH',
  hideLabel: true,
  pins: DHT_PINS.map((id, i) => ({ id, x: -50, y: -20 + i * 20 })),
  box: { x: -30, y: -32, w: 64, h: 64 },
  defaults: { temp: 23.5, humidity: 45 },
  params: [
    { key: 'temp', label: 'Temperature, °C', kind: 'slider', min: -40, max: 80, step: 0.5 },
    { key: 'humidity', label: 'Humidity, %', kind: 'slider', min: 0, max: 100, step: 1 },
  ],
  Symbol: ({ part, live }) => {
    const view = live as { powered: boolean; sending: boolean } | undefined;
    const fill = view?.powered ? 'var(--ok)' : 'var(--ink)';
    return (
      <>
        <rect x={-30} y={-32} width={64} height={64} rx={5} {...line} fill="var(--chip)" />
        {DHT_PINS.map((name, i) => (
          <g key={name}>
            <path d={`M-50 ${-20 + i * 20}H-30`} {...line} />
            <Label x={-26.5} y={-20 + i * 20} rot={part.rot} anchor="start" size={5.5}>
              {name}
            </Label>
          </g>
        ))}
        <rect x={-6} y={-26} width={34} height={52} rx={3} fill={view?.sending ? 'var(--ok)' : 'none'} fillOpacity={0.15} stroke="var(--ink)" strokeWidth={0.8} strokeDasharray="1.5 2.5" />
        <Label x={11} y={-9} rot={part.rot} size={7.5} weight={600} fill={fill}>
          {`${clamp(part.params.temp, -40, 80, 23.5).toFixed(1)}°C`}
        </Label>
        <Label x={11} y={9} rot={part.rot} size={7.5} weight={600} fill={fill}>
          {`${Math.round(clamp(part.params.humidity, 0, 100, 45))}%`}
        </Label>
      </>
    );
  },
  createDevice: ({ node, part }) =>
    new Dht22(node('VCC'), node('DATA'), node('GND'), clamp(part.params.temp, -40, 80, 23.5), clamp(part.params.humidity, 0, 100, 45)),
};
