import type { ComponentDefinition, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Circuit } from '../sim/circuit';
import { line } from './kit';

export const resistor: ComponentDefinition = {
  type: 'resistor',
  name: 'Resistor',
  category: 'Passive',
  hint: 'Fixed resistor.',
  prefix: 'R',
  pins: [
    { id: 'a', x: -30, y: 0 },
    { id: 'b', x: 30, y: 0 },
  ],
  box: { x: -20, y: -8, w: 40, h: 16 },
  defaults: { r: 220 },
  params: [{ key: 'r', label: 'Resistance', kind: 'value', unit: 'Ω' }],
  valueLabel: (part) => `${formatSI(part.params.r)}Ω`,
  Symbol: () => <path d="M-30 0H-18L-15 -6L-9 6L-3 -6L3 6L9 -6L15 6L18 0H30" {...line} />,
  createDevice({ part, node }) {
    const a = node('a');
    const b = node('b');
    const g = 1 / Math.max(Number(part.params.r) || 0, 1e-3);
    return { stamp: (c) => c.G(a, b, g) };
  },
  // The common through-hole resistor is a quarter-watt part.
  limits: (_part, { watts }) => (watts !== undefined && watts > 0.25 ? [{ what: 'power', value: watts, rated: 0.25, unit: 'W' }] : []),
};

class CapacitorDevice implements SimDevice {
  private v = 0;
  constructor(private a: number, private b: number, private farads: number) {}
  // Backward-Euler companion model: a conductance in parallel with a current source.
  stamp(c: Circuit, dt: number) {
    const g = Math.max(this.farads, 1e-15) / dt;
    c.G(this.a, this.b, g);
    c.I(this.a, this.b, -g * this.v);
  }
  accept(c: Circuit) {
    this.v = c.v(this.a) - c.v(this.b);
  }
  adopt(prev: SimDevice) {
    if (prev instanceof CapacitorDevice) this.v = prev.v;
  }
}

/**
 * An inductor with series resistance, as one branch: v = R·i + L·di/dt.
 * Backward Euler turns that into a conductance and a current source that
 * carries the present current forward, so the current cannot jump.
 *
 * `damping` is a resistance across the whole coil, standing in for core loss
 * and winding capacitance. It is what limits the voltage spike when the
 * current is interrupted: about current × damping.
 */
export class Coil {
  /** Current from a to b, in amps. */
  i = 0;
  constructor(
    private a: number,
    private b: number,
    private henries: number,
    private ohms: number,
    private damping = 100_000,
  ) {}
  stamp(c: Circuit, dt: number) {
    const reactance = Math.max(this.henries, 1e-9) / dt;
    const g = 1 / (this.ohms + reactance);
    c.G(this.a, this.b, g + 1 / this.damping);
    c.I(this.a, this.b, this.i * reactance * g);
  }
  accept(c: Circuit, dt: number) {
    const reactance = Math.max(this.henries, 1e-9) / dt;
    this.i = (this.i * reactance + c.v(this.a) - c.v(this.b)) / (this.ohms + reactance);
  }
}

class InductorDevice extends Coil implements SimDevice {
  adopt(prev: SimDevice) {
    if (prev instanceof InductorDevice) this.i = prev.i;
  }
}

export const inductor: ComponentDefinition = {
  type: 'inductor',
  name: 'Inductor',
  category: 'Passive',
  hint: 'Coil: resists changes in current. Switching it off without a diode across it produces a large voltage spike.',
  prefix: 'L',
  pins: [
    { id: 'a', x: -30, y: 0 },
    { id: 'b', x: 30, y: 0 },
  ],
  box: { x: -20, y: -10, w: 40, h: 16 },
  defaults: { l: 0.01, r: 1 },
  params: [
    { key: 'l', label: 'Inductance', kind: 'value', unit: 'H' },
    { key: 'r', label: 'Wire resistance', kind: 'value', unit: 'Ω' },
  ],
  valueLabel: (part) => `${formatSI(part.params.l)}H`,
  Symbol: () => <path d="M-30 0H-20a5 5 0 0 1 10 0a5 5 0 0 1 10 0a5 5 0 0 1 10 0a5 5 0 0 1 10 0H30" {...line} />,
  createDevice: ({ part, node }) =>
    new InductorDevice(node('a'), node('b'), Math.max(Number(part.params.l) || 0, 1e-9), Math.max(Number(part.params.r) || 0, 0)),
};

export const capacitor: ComponentDefinition = {
  type: 'capacitor',
  name: 'Capacitor',
  category: 'Passive',
  hint: 'Ideal capacitor.',
  prefix: 'C',
  pins: [
    { id: 'a', x: -20, y: 0 },
    { id: 'b', x: 20, y: 0 },
  ],
  box: { x: -10, y: -12, w: 20, h: 24 },
  defaults: { c: 1e-6 },
  params: [{ key: 'c', label: 'Capacitance', kind: 'value', unit: 'F' }],
  valueLabel: (part) => `${formatSI(part.params.c)}F`,
  Symbol: () => <path d="M-20 0H-4M-4 -10V10M4 -10V10M4 0H20" {...line} />,
  createDevice: ({ part, node }) => new CapacitorDevice(node('a'), node('b'), Number(part.params.c) || 0),
};

export const potentiometer: ComponentDefinition = {
  type: 'pot',
  name: 'Potentiometer',
  category: 'Input',
  hint: 'Three-terminal variable resistor.',
  prefix: 'RV',
  pins: [
    { id: 'a', x: -30, y: 0 },
    { id: 'b', x: 30, y: 0 },
    { id: 'w', x: 0, y: -20 },
  ],
  box: { x: -20, y: -10, w: 40, h: 18 },
  defaults: { r: 10000, pos: 0.5 },
  params: [
    { key: 'r', label: 'Resistance', kind: 'value', unit: 'Ω' },
    { key: 'pos', label: 'Wiper position', kind: 'slider' },
  ],
  valueLabel: (part) => `${formatSI(part.params.r)}Ω · ${Math.round(part.params.pos * 100)}%`,
  Symbol: () => (
    <>
      <path d="M-30 0H-18L-15 -6L-9 6L-3 -6L3 6L9 -6L15 6L18 0H30" {...line} />
      <path d="M0 -20V-9M-3.5 -13L0 -8L3.5 -13" {...line} />
    </>
  ),
  createDevice({ part, node }) {
    const [a, b, w] = [node('a'), node('b'), node('w')];
    const r = Number(part.params.r) || 0;
    const pos = Math.min(1, Math.max(0, Number(part.params.pos) || 0));
    return {
      stamp(c) {
        c.G(a, w, 1 / Math.max(r * pos, 1));
        c.G(w, b, 1 / Math.max(r * (1 - pos), 1));
      },
    };
  },
};
