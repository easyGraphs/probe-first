import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

/** A high pulse longer than this is a 1 bit (0 is ~0.4 µs, 1 is ~0.8 µs). */
const ONE_THRESHOLD = 0.55e-6;
/** The line held low for this long ends the frame and shows the new colours. */
const RESET_TIME = 50e-6;
const MIN_SUPPLY = 3;
const R_OUT = 50;
/** Supply current: about 1 mA idle plus up to 20 mA per colour channel. */
const IDLE_CURRENT = 0.001;
const CHANNEL_CURRENT = 0.02;

interface PixelView {
  /** One 0xRRGGBB value per pixel. */
  colors: number[];
}

/**
 * A chain of WS2812 pixels. Each takes the first 24 bits (green, red, blue)
 * it sees after a reset and passes everything after that on to the next.
 */
class Ws2812 implements SimDevice {
  private colors: number[];
  private pending: number[];
  private pixel = 0;
  private bits = 0;
  private shift = 0;
  private din = false;
  private riseAt = 0;
  private fallAt = 0;
  private unshown = false;
  private out = false;
  private powered = false;

  constructor(
    private nDin: number,
    private nDout: number,
    private nVdd: number,
    private nGnd: number,
    private count: number,
  ) {
    this.colors = new Array(count).fill(0);
    this.pending = new Array(count).fill(0);
  }

  stamp(c: Circuit) {
    if (!this.powered) return;
    let lit = 0;
    for (const rgb of this.colors) lit += ((rgb >> 16) & 255) + ((rgb >> 8) & 255) + (rgb & 255);
    const amps = this.count * IDLE_CURRENT + (lit / 255) * CHANNEL_CURRENT;
    c.G(this.nVdd, this.nGnd, amps / 5);
    c.G(this.nDout, this.out ? this.nVdd : this.nGnd, 1 / R_OUT);
  }

  private show() {
    this.colors = [...this.pending];
    this.unshown = false;
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.nGnd);
    const span = c.v(this.nVdd) - gnd;
    const powered = span > MIN_SUPPLY;
    let changed = powered !== this.powered;
    this.powered = powered;
    if (!powered) {
      if (this.colors.some((rgb) => rgb)) changed = true;
      this.colors.fill(0);
      this.pending.fill(0);
      this.pixel = this.bits = this.shift = 0;
      this.din = this.out = this.unshown = false;
      return changed;
    }

    const rel = (c.v(this.nDin) - gnd) / span;
    const level = rel > 0.6 ? true : rel < 0.4 ? false : this.din;
    const now = c.time;
    const idle = now - this.fallAt > RESET_TIME;

    if (level && !this.din) {
      if (idle) {
        // Start of a new frame.
        if (this.unshown) {
          this.show();
          changed = true;
        }
        this.pixel = this.bits = this.shift = 0;
      }
      this.riseAt = now;
    } else if (!level && this.din) {
      if (this.pixel < this.count) {
        this.shift = (this.shift << 1) | (now - this.riseAt > ONE_THRESHOLD ? 1 : 0);
        if (++this.bits === 24) {
          // Sent as green, red, blue.
          this.pending[this.pixel++] = (((this.shift >> 8) & 255) << 16) | (((this.shift >> 16) & 255) << 8) | (this.shift & 255);
          this.bits = this.shift = 0;
          this.unshown = true;
        }
      }
      this.fallAt = now;
    } else if (!level && this.unshown && idle) {
      this.show();
      changed = true;
    }
    this.din = level;

    // Once every pixel here has its colour, the data line is repeated on DOUT.
    const out = this.pixel >= this.count && level;
    if (out !== this.out) {
      this.out = out;
      changed = true;
    }
    return changed;
  }

  view(): PixelView {
    return { colors: this.colors };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Ws2812) || prev.count !== this.count) return;
    for (const key of ['colors', 'pending', 'pixel', 'bits', 'shift', 'din', 'riseAt', 'fallAt', 'unshown', 'out', 'powered'] as const) {
      (this as any)[key] = prev[key];
    }
  }
}

/** Perceptual brightness: LEDs look far brighter at low values than a linear scale suggests. */
const display = (v: number) => Math.round(255 * Math.pow(v / 255, 0.45));

function Pixel({ x, rgb }: { x: number; rgb: number }) {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  const level = Math.max(r, g, b) / 255;
  const color = `rgb(${display(r)},${display(g)},${display(b)})`;
  return (
    <>
      {level > 0 && <circle cx={x} cy={0} r={19} fill={color} opacity={0.3 * Math.pow(level, 0.45)} />}
      <rect x={x - 11} y={-11} width={22} height={22} rx={3} fill="#e9edf2" fillOpacity={0.12} stroke="var(--ink-soft)" strokeWidth={1} />
      <circle cx={x} cy={0} r={8} fill={level > 0 ? color : '#232c38'} stroke="var(--ink-soft)" strokeWidth={0.8} />
    </>
  );
}

function ws2812(type: string, name: string, count: number, hint: string): ComponentDefinition {
  const pitch = 30;
  const half = Math.max(20, (count * pitch) / 2);
  const def: ComponentDefinition = {
    type,
    name,
    category: 'Output',
    hint,
    prefix: 'LED',
    // Leads leave on all four sides, so there is no clear spot for a name.
    hideLabel: true,
    pins: [
      { id: 'DIN', x: -half - 20, y: 0 },
      { id: 'DOUT', x: half + 20, y: 0 },
      { id: 'VDD', x: 0, y: -40 },
      { id: 'GND', x: 0, y: 40 },
    ],
    box: { x: -half, y: -20, w: half * 2, h: 40 },
    defaults: {},
    params: [],
    Symbol: ({ part, live }) => {
      const colors = (live as PixelView | undefined)?.colors;
      return (
        <>
          <rect x={-half} y={-20} width={half * 2} height={40} rx={4} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.6} />
          <path d={`M${-half - 20} 0H${-half}M${half} 0H${half + 20}M0 -40V-20M0 20V40`} {...line} />
          {Array.from({ length: count }, (_, i) => (
            <Pixel key={i} x={(i - (count - 1) / 2) * pitch} rgb={colors?.[i] ?? 0} />
          ))}
          <Label x={-half - 10} y={-8} rot={part.rot} size={7}>DIN</Label>
          <Label x={half + 12} y={-8} rot={part.rot} size={7}>DOUT</Label>
          <Label x={12} y={-30} rot={part.rot} size={7}>VDD</Label>
          <Label x={12} y={31} rot={part.rot} size={7}>GND</Label>
        </>
      );
    },
    createDevice: ({ node }) => new Ws2812(node('DIN'), node('DOUT'), node('VDD'), node('GND'), count),
  };
  return def;
}

export const ws2812Pixel = ws2812(
  'ws2812',
  'WS2812 RGB LED',
  1,
  'Addressable RGB LED ("NeoPixel"). One data pin sets the colour; chain DOUT to the next DIN. 5 V supply.',
);

export const ws2812Strip = ws2812(
  'ws2812x8',
  'WS2812 strip ×8',
  8,
  'Eight addressable RGB LEDs in a row, driven from one data pin. 5 V supply.',
);
