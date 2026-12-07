import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { ChipSymbol } from './kit';

const OUTPUTS = ['QA', 'QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH'];
const R_OUT = 40;

/** 74HC595: serial-in shift register, storage latch, tri-state outputs. */
class Hc595 implements SimDevice {
  private shift = 0;
  private latch = 0;
  private clk = false;
  private rclk = false;
  /** Output snapshot the analog side is driven from. */
  private out = { latch: 0, carry: false, enabled: false, powered: false };
  private readonly n: Record<string, number> = {};
  private readonly q: number[];

  constructor(node: (pin: string) => number) {
    for (const id of ['VCC', 'GND', 'SER', 'SRCLK', 'RCLK', 'OE', 'SRCLR', 'QH_']) this.n[id] = node(id);
    this.q = OUTPUTS.map(node);
  }

  stamp(c: Circuit) {
    const { VCC, GND, QH_ } = this.n;
    if (!this.out.powered) return;
    if (this.out.enabled) {
      for (let i = 0; i < 8; i++) c.G(this.q[i], (this.out.latch >> i) & 1 ? VCC : GND, 1 / R_OUT);
    }
    c.G(QH_, this.out.carry ? VCC : GND, 1 / R_OUT);
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.n.GND);
    const span = c.v(this.n.VCC) - gnd;
    const powered = span > 1.8;
    const high = (pin: string) => c.v(this.n[pin]) - gnd > span / 2;
    if (powered) {
      const clk = high('SRCLK');
      const rclk = high('RCLK');
      if (!high('SRCLR')) this.shift = 0;
      else if (clk && !this.clk) this.shift = ((this.shift << 1) | (high('SER') ? 1 : 0)) & 0xff;
      if (rclk && !this.rclk) this.latch = this.shift;
      this.clk = clk;
      this.rclk = rclk;
    } else {
      this.shift = this.latch = 0;
      this.clk = this.rclk = false;
    }
    const next = {
      latch: this.latch,
      carry: (this.shift & 0x80) !== 0,
      enabled: powered && !high('OE'),
      powered,
    };
    const o = this.out;
    const changed =
      next.latch !== o.latch || next.carry !== o.carry || next.enabled !== o.enabled || next.powered !== o.powered;
    this.out = next;
    return changed;
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Hc595)) return;
    this.shift = prev.shift;
    this.latch = prev.latch;
    this.clk = prev.clk;
    this.rclk = prev.rclk;
    this.out = prev.out;
  }
}

const column = (pins: [string, string][], x: number, y0: number) =>
  pins.map(([id, label], i) => ({ id, label, x, y: y0 + i * 20 }));

export const hc595: ComponentDefinition = {
  type: 'hc595',
  name: '74HC595',
  category: 'Chips',
  hint: '8-bit shift register with output latch.',
  prefix: 'U',
  pins: [
    ...column(
      [
        ['VCC', 'VCC'],
        ['SER', 'SER'],
        ['SRCLK', 'SRCLK'],
        ['RCLK', 'RCLK'],
        ['OE', 'OE̅'],
        ['SRCLR', 'SRCLR̅'],
      ],
      -60,
      -70,
    ),
    { id: 'GND', label: 'GND', x: -60, y: 90 },
    ...column([...OUTPUTS.map((q) => [q, q] as [string, string]), ['QH_', "QH'"]], 60, -70),
  ],
  box: { x: -40, y: -110, w: 80, h: 220 },
  defaults: {},
  params: [],
  Symbol: ({ part }) => <ChipSymbol def={hc595} part={part} />,
  createDevice: ({ node }) => new Hc595(node),
};
