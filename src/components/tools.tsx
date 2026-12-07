import type { ComponentDefinition, PanelProps, SimDevice } from '../core/component';
import { formatSI } from '../core/geometry';
import type { Circuit } from '../sim/circuit';
import { Label, Readout, line } from './kit';

export const junction: ComponentDefinition = {
  type: 'junction',
  name: 'Junction',
  category: 'Tools',
  hint: 'Connection point for joining several wires.',
  prefix: 'J',
  hideLabel: true,
  pins: [{ id: 'p', x: 0, y: 0 }],
  box: { x: -6, y: -6, w: 12, h: 12 },
  defaults: {},
  params: [],
  Symbol: () => <circle r={3.5} fill="var(--wire)" />,
};

const netName = (part: { params: Record<string, any> }) => String(part.params.name ?? '').trim();

export const netLabel: ComponentDefinition = {
  type: 'netlabel',
  name: 'Net label',
  category: 'Tools',
  hint: 'Names a connection. Every label with the same name is joined as if wired together, so distant parts need no long wires.',
  prefix: 'N',
  hideLabel: true,
  pins: [{ id: 'p', x: 0, y: 0 }],
  box: { x: 0, y: -9, w: 56, h: 18 },
  defaults: { name: 'NET' },
  params: [{ key: 'name', label: 'Name', kind: 'text' }],
  net: (part) => netName(part) || null,
  Symbol: ({ part }) => {
    const name = netName(part);
    const width = Math.max(30, 18 + name.length * 5.8);
    return (
      <>
        <path d={`M0 0L8 -8H${width}V8H8Z`} {...line} strokeWidth={1.3} fill="var(--chip)" stroke={name ? 'var(--wire)' : 'var(--warn)'} />
        <Label x={12} y={0} rot={part.rot} anchor="start" size={8.5} weight={600} fill="var(--ink)">
          {name || '?'}
        </Label>
      </>
    );
  },
};

/** The reading settles over this long, so PWM shows as a steady average. */
const METER_WINDOW = 0.1;
const G_SHUNT = 100; // 10 mΩ

interface AmmeterView {
  /** Average current from a to b, in amps. */
  current: number;
}

class Ammeter implements SimDevice {
  private charge = 0;
  private elapsed = 0;
  private current = 0;
  constructor(private a: number, private b: number) {}
  stamp(c: Circuit) {
    c.G(this.a, this.b, G_SHUNT);
  }
  accept(c: Circuit, dt: number) {
    this.charge += G_SHUNT * (c.v(this.a) - c.v(this.b)) * dt;
    this.elapsed += dt;
    if (this.elapsed >= METER_WINDOW) {
      this.current = this.charge / this.elapsed;
      this.charge = this.elapsed = 0;
    }
  }
  view(): AmmeterView {
    return { current: this.current };
  }
  adopt(prev: SimDevice) {
    if (prev instanceof Ammeter) this.current = prev.current;
  }
}

const amps = (i: number) => (Math.abs(i) < 1e-7 ? '0 A' : `${formatSI(i)}A`);

export const ammeter: ComponentDefinition = {
  type: 'ammeter',
  name: 'Ammeter',
  category: 'Tools',
  hint: 'Measures the current flowing through it, in the direction of the arrow. Wire it in series; it adds almost no resistance.',
  prefix: 'A',
  hideLabel: true,
  pins: [
    { id: 'a', x: -20, y: 0 },
    { id: 'b', x: 20, y: 0 },
  ],
  box: { x: -12, y: -12, w: 24, h: 24 },
  defaults: {},
  params: [],
  Symbol: ({ part, live }) => {
    const view = live as AmmeterView | undefined;
    return (
      <>
        <path d="M-20 0H-11M11 0H20" {...line} />
        <circle r={11} {...line} fill="var(--chip)" />
        <path d="M-4 7H4M1.5 5L4 7L1.5 9" {...line} strokeWidth={1} />
        <Readout rot={part.rot} flat={[0, -2, 'middle']} upright={[0, -2, 'middle']} fill="var(--ink)">
          A
        </Readout>
        {view && (
          <Readout rot={part.rot} flat={[0, -19, 'middle']} upright={[17, 0, 'start']} fill="var(--ok)">
            {amps(view.current)}
          </Readout>
        )}
      </>
    );
  },
  createDevice: ({ node }) => new Ammeter(node('a'), node('b')),
  Panel: ({ live }: PanelProps) => {
    const view = live as AmmeterView | undefined;
    return view ? (
      <div className="readings">
        <div>
          <span>Current (average)</span>
          <b>{amps(view.current)}</b>
        </div>
      </div>
    ) : null;
  },
};
