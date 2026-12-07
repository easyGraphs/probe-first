import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';
import { LED_COLORS, LedDevice } from './led';

const SEGMENTS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'];

interface SegmentView {
  /** Mean current through each segment (a-g, dp of the first digit, then the next digit...), in amps. */
  currents: number[];
}

/**
 * One or more digits of eight LEDs. Each digit has its own common pin; the
 * segment pins are shared between digits, so several digits are shown by
 * lighting them one at a time in quick succession (multiplexing).
 */
class SevenSegment implements SimDevice {
  private readonly leds: LedDevice[] = [];
  private shown: number[] | null = null;

  constructor(node: (pin: string) => number, color: string, commonAnode: boolean, private commons: string[]) {
    for (const common of commons) {
      const com = node(common);
      for (const id of SEGMENTS) this.leds.push(commonAnode ? new LedDevice(com, node(id), color) : new LedDevice(node(id), com, color));
    }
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

  view(): SegmentView {
    const now = this.leds.map((led) => led.view().current);
    // A multiplexed display is only lit part of the time. The eye averages that out; so does this,
    // across a few frames, or the digits would flicker with the scan.
    if (this.commons.length > 1 && this.shown) this.shown = this.shown.map((old, i) => old * 0.7 + now[i] * 0.3);
    else this.shown = now;
    return { currents: this.shown };
  }

  adopt(prev: SimDevice) {
    if (prev instanceof SevenSegment && prev.leds.length === this.leds.length) this.leds.forEach((led, i) => led.adopt(prev.leds[i]));
  }
}

/** Segment shapes in a 42 × 80 digit: [x, y, width, height]. */
const SHAPES: [number, number, number, number][] = [
  [-12, -40, 28, 7], // a: top
  [16, -36, 7, 32], // b: upper right
  [16, 4, 7, 32], // c: lower right
  [-12, 33, 28, 7], // d: bottom
  [-19, 4, 7, 32], // e: lower left
  [-19, -36, 7, 32], // f: upper left
  [-12, -3.5, 28, 7], // g: middle
];

function Digit({ x, y, scale, color, currents, full }: { x: number; y: number; scale: number; color: string; currents?: number[]; full: number }) {
  const glow = (i: number) => Math.min(1, Math.sqrt(Math.max(0, currents?.[i] ?? 0) / full));
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {SHAPES.map(([sx, sy, w, h], i) => (
        <rect key={i} x={sx} y={sy} width={w} height={h} rx={3} fill={color} fillOpacity={0.07 + 0.93 * glow(i)} />
      ))}
      <circle cx={28} cy={37} r={3.5} fill={color} fillOpacity={0.07 + 0.93 * glow(7)} />
    </g>
  );
}

const PARAMS: ComponentDefinition['params'] = [
  { key: 'color', label: 'Colour', kind: 'select', options: Object.keys(LED_COLORS) },
  { key: 'common', label: 'Common pin', kind: 'select', options: ['cathode', 'anode'] },
];

export const sevenSegment: ComponentDefinition = {
  type: 'sevenseg',
  name: '7-segment display',
  category: 'Output',
  hint: 'Single digit, one pin per segment plus a common pin. Each segment is an LED and needs current limiting.',
  prefix: 'DS',
  hideLabel: true,
  pins: [
    ...SEGMENTS.map((id, i) => ({ id, x: -60, y: -70 + i * 20 })),
    { id: 'COM', x: 0, y: 110 },
  ],
  box: { x: -40, y: -90, w: 80, h: 180 },
  defaults: { color: 'red', common: 'cathode' },
  params: PARAMS,
  Symbol: ({ part, live }) => {
    const color = (LED_COLORS[part.params.color] ?? LED_COLORS.red).css;
    const currents = (live as SegmentView | undefined)?.currents;
    return (
      <>
        <rect x={-40} y={-90} width={80} height={180} rx={5} fill="#10161d" stroke="var(--ink)" strokeWidth={1.6} />
        <path d={SEGMENTS.map((_, i) => `M-60 ${-70 + i * 20}H-40`).join('') + 'M0 90V110'} {...line} />
        {SEGMENTS.map((id, i) => (
          <Label key={id} x={-35} y={-70 + i * 20} rot={part.rot} anchor="start" size={7}>
            {id}
          </Label>
        ))}
        <Label x={0} y={82} rot={part.rot} size={7}>
          {part.params.common === 'anode' ? 'COM +' : 'COM −'}
        </Label>
        <Digit x={-3} y={-8} scale={1.25} color={color} currents={currents} full={0.012} />
        {currents?.some((i) => i > 0.03) && (
          <Label x={0} y={-82} rot={part.rot} fill="var(--warn)" size={7} weight={600}>
            too much current
          </Label>
        )}
      </>
    );
  },
  createDevice: ({ part, node }) => new SevenSegment(node, part.params.color, part.params.common === 'anode', ['COM']),
};

const DIGITS = ['D1', 'D2', 'D3', 'D4'];

export const sevenSegment4: ComponentDefinition = {
  type: 'sevenseg4',
  name: '7-segment display, 4 digits',
  category: 'Output',
  hint: 'Four digits sharing the segment pins, each with its own common pin (D1-D4). Show one digit at a time and switch quickly between them.',
  prefix: 'DS',
  hideLabel: true,
  pins: [...SEGMENTS.map((id, i) => ({ id, x: -70 + i * 20, y: -70 })), ...DIGITS.map((id, i) => ({ id, x: -60 + i * 40, y: 70 }))],
  box: { x: -90, y: -50, w: 180, h: 100 },
  defaults: { color: 'red', common: 'cathode' },
  params: PARAMS,
  Symbol: ({ part, live }) => {
    const color = (LED_COLORS[part.params.color] ?? LED_COLORS.red).css;
    const currents = (live as SegmentView | undefined)?.currents;
    return (
      <>
        <rect x={-90} y={-50} width={180} height={100} rx={5} fill="#10161d" stroke="var(--ink)" strokeWidth={1.6} />
        <path d={SEGMENTS.map((_, i) => `M${-70 + i * 20} -70V-50`).join('') + DIGITS.map((_, i) => `M${-60 + i * 40} 50V70`).join('')} {...line} />
        {SEGMENTS.map((id, i) => (
          <Label key={id} x={-70 + i * 20} y={-44} rot={part.rot} size={6}>
            {id}
          </Label>
        ))}
        {DIGITS.map((id, i) => (
          <Label key={id} x={-60 + i * 40} y={44} rot={part.rot} size={6}>
            {id}
          </Label>
        ))}
        {/* Each digit is lit a quarter of the time, so it counts as fully bright at a much lower average current. */}
        {DIGITS.map((id, i) => (
          <Digit key={id} x={-64 + i * 41} y={0} scale={0.82} color={color} currents={currents?.slice(i * 8, i * 8 + 8)} full={0.0015} />
        ))}
      </>
    );
  },
  createDevice: ({ part, node }) => new SevenSegment(node, part.params.color, part.params.common === 'anode', DIGITS),
};
