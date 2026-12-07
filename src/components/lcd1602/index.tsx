import type { ComponentDefinition, SimDevice } from '../../core/component';
import type { Circuit } from '../../sim/circuit';
import { Label, line } from '../kit';
import { LedDevice } from '../led';
import { glyphRows } from './font';

const PINS = ['VSS', 'VDD', 'V0', 'RS', 'RW', 'E', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'A', 'K'];
const DATA = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'];
const COLS = 16;
const ROWS = 2;
/** DDRAM holds 40 characters per line; the glass shows a 16-character window onto it. */
const LINE = 40;

interface LcdView {
  powered: boolean;
  on: boolean;
  /** Character codes on the glass, row by row. */
  cells: number[];
  cgram: number[];
  /** Cell index of the cursor, or -1 when it is off screen. */
  cursor: number;
  underline: boolean;
  block: boolean;
  /** 0 (invisible) to 1, from the V0 pin. */
  contrast: number;
  backlight: number;
}

/** HD44780 character-LCD controller with a 16×2 glass and an LED backlight. */
class Lcd implements SimDevice {
  private readonly n: Record<string, number> = {};
  private readonly backlight: LedDevice;
  private ddram = new Uint8Array(LINE * 2).fill(0x20);
  private cgram = new Uint8Array(64);
  private address = 0;
  private inCgram = false;
  private eightBit = true;
  private highNibble = -1;
  private increment = true;
  private shiftOnWrite = false;
  private shift = 0;
  private displayOn = false;
  private cursorOn = false;
  private blinkOn = false;
  private enable = false;
  private powered = false;
  private contrast = 1;
  private time = 0;

  constructor(node: (pin: string) => number) {
    for (const id of PINS) this.n[id] = node(id);
    this.backlight = new LedDevice(this.n.A, this.n.K, 'white');
  }

  stamp(c: Circuit) {
    this.backlight.stamp(c);
    if (this.powered) c.G(this.n.VDD, this.n.VSS, 1 / 4000); // about 1.2 mA of logic supply current
  }
  update(c: Circuit) {
    return this.backlight.update(c);
  }
  accept(c: Circuit, dt: number) {
    this.backlight.accept(c, dt);
  }

  private powerOnReset() {
    this.ddram.fill(0x20);
    this.cgram.fill(0);
    this.address = this.shift = 0;
    this.inCgram = this.shiftOnWrite = this.displayOn = this.cursorOn = this.blinkOn = false;
    this.eightBit = this.increment = true;
    this.highNibble = -1;
  }

  /** Moves the DDRAM address, wrapping within and between the two 40-character lines. */
  private step(by: number) {
    if (this.inCgram) {
      this.address = (this.address + by) & 0x3f;
      return;
    }
    const index = (this.address < 0x40 ? this.address : LINE + this.address - 0x40) + by;
    const wrapped = ((index % (LINE * 2)) + LINE * 2) % (LINE * 2);
    this.address = wrapped < LINE ? wrapped : 0x40 + wrapped - LINE;
  }

  private command(byte: number) {
    if (byte & 0x80) {
      this.address = byte & 0x7f;
      this.inCgram = false;
    } else if (byte & 0x40) {
      this.address = byte & 0x3f;
      this.inCgram = true;
    } else if (byte & 0x20) {
      this.eightBit = !!(byte & 0x10);
      this.highNibble = -1;
    } else if (byte & 0x10) {
      const by = byte & 0x04 ? 1 : -1;
      if (byte & 0x08) this.shift = (this.shift - by + LINE) % LINE;
      else this.step(by);
    } else if (byte & 0x08) {
      this.displayOn = !!(byte & 0x04);
      this.cursorOn = !!(byte & 0x02);
      this.blinkOn = !!(byte & 0x01);
    } else if (byte & 0x04) {
      this.increment = !!(byte & 0x02);
      this.shiftOnWrite = !!(byte & 0x01);
    } else if (byte & 0x02) {
      this.address = this.shift = 0;
      this.inCgram = false;
    } else if (byte & 0x01) {
      this.ddram.fill(0x20);
      this.address = this.shift = 0;
      this.inCgram = false;
      this.increment = true;
    }
  }

  private write(byte: number) {
    if (this.inCgram) {
      this.cgram[this.address & 0x3f] = byte & 0x1f;
    } else {
      const index = this.address < 0x40 ? this.address : LINE + this.address - 0x40;
      if (index < LINE * 2) this.ddram[index] = byte;
      if (this.shiftOnWrite) this.shift = (this.shift + (this.increment ? 1 : -1) + LINE) % LINE;
    }
    this.step(this.increment ? 1 : -1);
  }

  digital(c: Circuit): boolean {
    const vss = c.v(this.n.VSS);
    const span = c.v(this.n.VDD) - vss;
    const powered = span > 2.7;
    if (powered && !this.powered) this.powerOnReset();
    this.powered = powered;
    this.time = c.time;
    if (!powered) {
      this.enable = false;
      return false;
    }
    // Best contrast with V0 near ground; the characters fade out as it rises.
    this.contrast = Math.max(0, Math.min(1, 1.9 - (c.v(this.n.V0) - vss)));

    const high = (pin: string) => c.v(this.n[pin]) - vss > span / 2;
    const enable = high('E');
    // Data is latched on the falling edge of E. Reads (RW high) are not supported.
    if (this.enable && !enable && !high('RW')) {
      let bus = 0;
      DATA.forEach((pin, bit) => {
        if (high(pin)) bus |= 1 << bit;
      });
      let byte = -1;
      if (this.eightBit) byte = bus;
      else if (this.highNibble < 0) this.highNibble = bus & 0xf0;
      else {
        byte = this.highNibble | (bus >> 4);
        this.highNibble = -1;
      }
      if (byte >= 0) {
        if (high('RS')) this.write(byte);
        else this.command(byte);
      }
    }
    this.enable = enable;
    return false;
  }

  view(): LcdView {
    const cells: number[] = [];
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) cells.push(this.ddram[row * LINE + ((col + this.shift) % LINE)]);
    }
    let cursor = -1;
    if (!this.inCgram) {
      const row = this.address < 0x40 ? 0 : 1;
      const col = ((this.address & 0x3f) - this.shift + LINE) % LINE;
      if (col < COLS) cursor = row * COLS + col;
    }
    return {
      powered: this.powered,
      on: this.displayOn,
      cells,
      cgram: [...this.cgram],
      cursor,
      underline: this.cursorOn,
      block: this.blinkOn && Math.floor(this.time / 0.4) % 2 === 0,
      contrast: this.contrast,
      backlight: this.backlight.view().current,
    };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Lcd)) return;
    this.backlight.adopt(prev.backlight);
    for (const key of ['ddram', 'cgram', 'address', 'inCgram', 'eightBit', 'highNibble', 'increment', 'shiftOnWrite', 'shift', 'displayOn', 'cursorOn', 'blinkOn', 'enable', 'powered', 'contrast'] as const) {
      (this as any)[key] = prev[key];
    }
  }
}

// Glass geometry, in pixels.
const DOT = 2.6;
const CELL_W = 16;
const CELL_H = 26;
const X0 = -(COLS * CELL_W - 3) / 2;
const Y0 = -(ROWS * CELL_H - 5.2) / 2;

const paths = new Map<string, string>();
/** One SVG path for all lit dots of a character, cached by its dot pattern. */
function glyphPath(rows: number[]): string {
  const key = rows.join(',');
  let d = paths.get(key);
  if (d === undefined) {
    d = '';
    rows.forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (bits & (0x10 >> col)) d += `M${(col * DOT).toFixed(1)} ${(row * DOT).toFixed(1)}h2.2v2.2h-2.2z`;
      }
    });
    paths.set(key, d);
  }
  return d;
}

export const lcd1602: ComponentDefinition = {
  type: 'lcd1602',
  name: 'LCD 16×2',
  category: 'Output',
  hint: 'HD44780 character display, 4- or 8-bit parallel. Tie RW and V0 to ground; the backlight (A, K) needs a resistor.',
  prefix: 'LCD',
  hideLabel: true,
  pins: PINS.map((id, i) => ({ id, x: -150 + i * 20, y: -60 })),
  box: { x: -170, y: -40, w: 340, h: 80 },
  defaults: {},
  params: [],
  Symbol: ({ part, live }) => {
    const view = live as LcdView | undefined;
    const lit = view ? Math.min(1, view.backlight / 0.008) : 0;
    const show = !!view && view.powered && view.on && view.contrast > 0;
    return (
      <>
        <rect x={-170} y={-40} width={340} height={80} rx={5} fill="#1d4d3a" stroke="var(--ink)" strokeWidth={1.6} />
        <path d={PINS.map((_, i) => `M${-150 + i * 20} -60V-40`).join('')} {...line} />
        {PINS.map((id, i) => (
          <Label key={id} x={-150 + i * 20} y={-34} rot={part.rot} size={5.5} fill="#cfe8dc">
            {id}
          </Label>
        ))}
        <rect x={-136} y={-28} width={272} height={60} rx={3} fill="#0c0f0a" />
        <rect x={-133} y={-25} width={266} height={54} rx={2} fill={view?.powered ? '#8fae2b' : '#56661f'} />
        <rect x={-133} y={-25} width={266} height={54} rx={2} fill="#d6f25a" opacity={lit * 0.75} />
        {Array.from({ length: COLS * ROWS }, (_, i) => {
          const x = X0 + (i % COLS) * CELL_W;
          const y = Y0 + Math.floor(i / COLS) * CELL_H;
          const cursor = show && view.cursor === i;
          return (
            <g key={i} transform={`translate(${x} ${y})`}>
              <rect width={12.6} height={20.4} fill="#000" opacity={0.07} />
              {show && (
                <path
                  d={cursor && view.block ? glyphPath([31, 31, 31, 31, 31, 31, 31, 31]) : glyphPath(glyphRows(view.cells[i], view.cgram))}
                  fill="#17210a"
                  opacity={view.contrast}
                />
              )}
              {cursor && view.underline && <rect y={7 * DOT} width={12.6} height={2.2} fill="#17210a" opacity={view.contrast} />}
            </g>
          );
        })}
      </>
    );
  },
  createDevice: ({ node }) => new Lcd(node),
};
