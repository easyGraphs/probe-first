import type { ComponentDefinition, DeviceContext, SimDevice } from '../core/component';
import { line } from './kit';

const contact = ({ node }: DeviceContext, closed: boolean): SimDevice => {
  const [a, b] = [node('a'), node('b')];
  return {
    stamp(c) {
      if (closed) c.G(a, b, 1 / 0.05);
    },
  };
};

const twoPins = [
  { id: 'a', x: -20, y: 0 },
  { id: 'b', x: 20, y: 0 },
];

export const button: ComponentDefinition = {
  type: 'button',
  name: 'Push button',
  category: 'Input',
  hint: 'Momentary. Hold the mouse down while simulating.',
  prefix: 'SW',
  pins: twoPins,
  box: { x: -14, y: -18, w: 28, h: 24 },
  defaults: { pressed: false },
  transient: ['pressed'],
  params: [],
  Symbol: ({ part }) => {
    const y = part.params.pressed ? -2.5 : -8;
    return (
      <>
        <path d={`M-20 0H-10M10 0H20M-12 ${y}H12M0 ${y}V${y - 7}M-5 ${y - 7}H5`} {...line} />
        <circle cx={-10} cy={0} r={2} fill="var(--ink)" />
        <circle cx={10} cy={0} r={2} fill="var(--ink)" />
      </>
    );
  },
  createDevice: (ctx) => contact(ctx, !!ctx.part.params.pressed),
  interaction: {
    press: (_part, running) => (running ? { pressed: true } : null),
    release: (part) => (part.params.pressed ? { pressed: false } : null),
  },
};

export const toggle: ComponentDefinition = {
  type: 'switch',
  name: 'Switch',
  category: 'Input',
  hint: 'On/off toggle. Click to flip.',
  prefix: 'SW',
  pins: twoPins,
  box: { x: -14, y: -14, w: 28, h: 20 },
  defaults: { on: false },
  params: [],
  valueLabel: (part) => (part.params.on ? 'on' : 'off'),
  Symbol: ({ part }) => (
    <>
      <path d={`M-20 0H-10M10 0H20M-10 0L${part.params.on ? '10 -1' : '8 -10'}`} {...line} />
      <circle cx={-10} cy={0} r={2} fill="var(--ink)" />
      <circle cx={10} cy={0} r={2} fill="var(--ink)" />
    </>
  ),
  createDevice: (ctx) => contact(ctx, !!ctx.part.params.on),
  interaction: { click: (part) => ({ on: !part.params.on }) },
};
