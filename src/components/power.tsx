import type { ComponentDefinition } from '../core/component';
import { formatSI } from '../core/geometry';
import { GND } from '../sim/circuit';
import { Label, line } from './kit';

export const supply: ComponentDefinition = {
  type: 'vcc',
  name: 'Supply',
  category: 'Power',
  hint: 'DC voltage rail, referenced to ground.',
  prefix: 'V',
  hideLabel: true,
  pins: [{ id: 'p', x: 0, y: 0 }],
  box: { x: -14, y: -28, w: 28, h: 24 },
  defaults: { v: 5 },
  params: [{ key: 'v', label: 'Voltage', kind: 'value', unit: 'V' }],
  Symbol: ({ part }) => (
    <>
      <path d="M0 0V-12M-8 -12H8" {...line} stroke="var(--power)" />
      <Label x={0} y={-20} rot={part.rot} fill="var(--power)" weight={600}>
        {`${part.params.v >= 0 ? '+' : ''}${formatSI(part.params.v)}V`}
      </Label>
    </>
  ),
  // An ideal source behind 10 mΩ, as its Norton equivalent.
  createDevice({ part, node }) {
    const p = node('p');
    const volts = Number(part.params.v) || 0;
    return {
      stamp(c) {
        c.G(p, GND, 100);
        c.I(GND, p, volts * 100);
      },
    };
  },
};

export const ground: ComponentDefinition = {
  type: 'gnd',
  name: 'Ground',
  category: 'Power',
  hint: '0 V reference. Every circuit needs one.',
  prefix: 'GND',
  hideLabel: true,
  pins: [{ id: 'p', x: 0, y: 0 }],
  box: { x: -12, y: 2, w: 24, h: 18 },
  defaults: {},
  params: [],
  ground: true,
  Symbol: () => <path d="M0 0V8M-10 8H10M-6 12H6M-2 16H2" {...line} />,
};
