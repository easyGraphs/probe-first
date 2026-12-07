/** Hand-operated inputs beyond the plain button and switch. */
import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

/** Conductance of a closed contact. */
const CLOSED = 1 / 0.05;

// ---------------------------------------------------------------- changeover switch

export const spdt: ComponentDefinition = {
  type: 'spdt',
  name: 'Changeover switch',
  category: 'Input',
  hint: 'SPDT slide switch: connects COM to A or to B. Click to flip.',
  prefix: 'SW',
  pins: [
    { id: 'COM', x: -20, y: 0 },
    { id: 'A', x: 20, y: -10 },
    { id: 'B', x: 20, y: 10 },
  ],
  box: { x: -14, y: -16, w: 28, h: 32 },
  defaults: { to: 'A' },
  params: [],
  valueLabel: (part) => `→ ${part.params.to === 'B' ? 'B' : 'A'}`,
  Symbol: ({ part }) => {
    const b = part.params.to === 'B';
    return (
      <>
        <path d={`M-20 0H-10M10 -10H20M10 10H20M-10 0L9 ${b ? 9 : -9}`} {...line} />
        <circle cx={-10} cy={0} r={2} fill="var(--ink)" />
        <circle cx={10} cy={-10} r={2} fill="var(--ink)" />
        <circle cx={10} cy={10} r={2} fill="var(--ink)" />
      </>
    );
  },
  createDevice: ({ node, part }) => {
    const [com, to] = [node('COM'), node(part.params.to === 'B' ? 'B' : 'A')];
    return { stamp: (c) => c.G(com, to, CLOSED) };
  },
  interaction: { click: (part) => ({ to: part.params.to === 'B' ? 'A' : 'B' }) },
};

// ---------------------------------------------------------------- DIP switch

const DIP = [0, 1, 2, 3];

export const dip4: ComponentDefinition = {
  type: 'dip4',
  name: 'DIP switch ×4',
  category: 'Input',
  hint: 'Four separate on/off switches in one package. Click a switch to flip it.',
  prefix: 'SW',
  pins: [...DIP.map((i) => ({ id: `a${i + 1}`, x: -30, y: -30 + i * 20 })), ...DIP.map((i) => ({ id: `b${i + 1}`, x: 30, y: -30 + i * 20 }))],
  box: { x: -20, y: -42, w: 40, h: 84 },
  defaults: { on: 0 },
  params: [],
  Symbol: ({ part }) => (
    <>
      <rect x={-20} y={-42} width={40} height={84} rx={3} {...line} fill="var(--chip)" />
      {DIP.map((i) => {
        const y = -30 + i * 20;
        const on = (Number(part.params.on) >> i) & 1;
        return (
          <g key={i}>
            <path d={`M-30 ${y}H-20M20 ${y}H30`} {...line} />
            <rect x={-9} y={y - 5} width={22} height={10} rx={2} fill="none" stroke="var(--ink)" strokeWidth={1} />
            <rect x={on ? 3 : -8} y={y - 4} width={9} height={8} rx={1.5} fill={on ? 'var(--ok)' : 'var(--ink-soft)'} />
            <Label x={-15} y={y} rot={part.rot} size={6}>
              {i + 1}
            </Label>
          </g>
        );
      })}
      <Label x={2} y={-38.5} rot={part.rot} size={4.5}>
        ON →
      </Label>
    </>
  ),
  createDevice: ({ node, part }) => {
    const pairs = DIP.filter((i) => (Number(part.params.on) >> i) & 1).map((i) => [node(`a${i + 1}`), node(`b${i + 1}`)]);
    return {
      stamp(c) {
        for (const [a, b] of pairs) c.G(a, b, CLOSED);
      },
    };
  },
  interaction: {
    click: (part, _running, at) => {
      const i = Math.round((at.y + 30) / 20);
      return i >= 0 && i < 4 ? { on: Number(part.params.on) ^ (1 << i) } : null;
    },
  },
};

// ---------------------------------------------------------------- rotary encoder

/** Time between the two contacts changing as the shaft turns through a detent. */
const QUARTER = 0.001;
const DETENTS = 20;

/**
 * Incremental encoder with detents: both contacts are open at rest; one click
 * of the shaft closes and opens them one after the other, A first when turning
 * clockwise. C is the common pin.
 */
class Encoder implements SimDevice {
  private a = false;
  private b = false;
  private pending = 0;
  /** Contact states still to come for the detent in progress, and when the next one is due. */
  private queue: [boolean, boolean][] = [];
  private next = Infinity;

  constructor(private pins: { a: number; b: number; c: number; s1: number; s2: number }, private turn: number, private pressed: boolean) {}

  stamp(c: Circuit) {
    if (this.a) c.G(this.pins.a, this.pins.c, CLOSED);
    if (this.b) c.G(this.pins.b, this.pins.c, CLOSED);
    if (this.pressed) c.G(this.pins.s1, this.pins.s2, CLOSED);
  }

  due() {
    return this.next;
  }

  digital(c: Circuit): boolean {
    if (!this.queue.length && this.pending && (this.next === Infinity || c.time >= this.next - 1e-9)) {
      const cw = this.pending > 0;
      this.pending -= Math.sign(this.pending);
      const first: [boolean, boolean] = cw ? [true, false] : [false, true];
      const last: [boolean, boolean] = cw ? [false, true] : [true, false];
      this.queue = [first, [true, true], last, [false, false]];
      this.next = c.time;
    }
    if (!this.queue.length || c.time < this.next - 1e-9) return false;
    [this.a, this.b] = this.queue.shift()!;
    this.next = this.queue.length || this.pending ? c.time + QUARTER : Infinity;
    return true;
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Encoder)) return;
    this.a = prev.a;
    this.b = prev.b;
    this.queue = prev.queue;
    this.next = prev.next;
    this.pending = prev.pending + (this.turn - prev.turn);
  }
}

export const encoder: ComponentDefinition = {
  type: 'encoder',
  name: 'Rotary encoder',
  category: 'Input',
  hint: 'Incremental encoder with a push switch (EC11 / KY-040 class). Click the right side of the knob to turn it one step clockwise, the left side for anticlockwise; hold the centre to push. C is common: wire it to ground and use INPUT_PULLUP on A and B.',
  prefix: 'ENC',
  hideLabel: true,
  pins: [
    { id: 'A', x: -40, y: -20 },
    { id: 'B', x: -40, y: 0 },
    { id: 'C', x: -40, y: 20 },
    { id: 'S1', x: 40, y: -10 },
    { id: 'S2', x: 40, y: 10 },
  ],
  box: { x: -28, y: -28, w: 56, h: 56 },
  defaults: { turn: 0, pressed: false },
  transient: ['pressed'],
  params: [],
  Symbol: ({ part }) => {
    const turn = Number(part.params.turn) || 0;
    return (
      <>
        <rect x={-28} y={-28} width={56} height={56} rx={5} {...line} fill="var(--chip)" />
        <path d="M-40 -20H-28M-40 0H-28M-40 20H-28M28 -10H40M28 10H40" {...line} />
        {['A', 'B', 'C'].map((name, i) => (
          <Label key={name} x={-23.5} y={-20 + i * 20} rot={part.rot} size={6}>
            {name}
          </Label>
        ))}
        <Label x={23} y={0} rot={part.rot} size={5}>
          SW
        </Label>
        <circle cx={0} cy={0} r={15} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.4} />
        <g transform={`rotate(${(turn * 360) / DETENTS})`}>
          <path d="M0 -14V-8" stroke="var(--ok)" strokeWidth={2.2} strokeLinecap="round" />
        </g>
        <circle cx={0} cy={0} r={6} fill={part.params.pressed ? 'var(--ok)' : 'none'} fillOpacity={0.6} stroke="var(--ink)" strokeWidth={0.9} />
        <path d="M-12 20.5Q-17 24 -12 26.5M12 20.5Q17 24 12 26.5" fill="none" stroke="var(--ink-soft)" strokeWidth={0.9} strokeLinecap="round" />
      </>
    );
  },
  createDevice: ({ node, part }) =>
    new Encoder({ a: node('A'), b: node('B'), c: node('C'), s1: node('S1'), s2: node('S2') }, Number(part.params.turn) || 0, !!part.params.pressed),
  interaction: {
    press: (_part, running, at) => (running && Math.hypot(at.x, at.y) < 6.5 ? { pressed: true } : null),
    release: (part) => (part.params.pressed ? { pressed: false } : null),
    click: (part, running, at) => (running && Math.abs(at.x) >= 3 ? { turn: (Number(part.params.turn) || 0) + Math.sign(at.x) } : null),
  },
};

// ---------------------------------------------------------------- keypad

const KEYS = '123A456B789C*0#D';
const KEY_PITCH = 28;
const KEY_X = 42; // centre of the key field
const keyCentre = (i: number) => ({ x: KEY_X + ((i % 4) - 1.5) * KEY_PITCH, y: (Math.floor(i / 4) - 1.5) * KEY_PITCH });
const KEYPAD_PINS = ['R1', 'R2', 'R3', 'R4', 'C1', 'C2', 'C3', 'C4'];

export const keypad: ComponentDefinition = {
  type: 'keypad',
  name: 'Keypad 4×4',
  category: 'Input',
  hint: 'Matrix keypad: a pressed key connects its row to its column. Hold a key with the mouse while simulating. Scan it by driving one row low at a time and reading the columns with INPUT_PULLUP.',
  prefix: 'KP',
  hideLabel: true,
  pins: KEYPAD_PINS.map((id, i) => ({ id, x: -50, y: -70 + i * 20 })),
  box: { x: -30, y: -80, w: 130, h: 160 },
  defaults: { key: -1 },
  transient: ['key'],
  params: [],
  Icon: () => (
    <>
      <rect x={-15} y={-15} width={30} height={30} rx={3} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.4} />
      {[0, 1, 2, 3].flatMap((r) =>
        [0, 1, 2, 3].map((c) => <rect key={`${r}${c}`} x={-12.25 + c * 6.5} y={-12.25 + r * 6.5} width={5} height={5} rx={1} fill="var(--ink)" opacity={c === 3 || r === 3 ? 0.45 : 0.9} />),
      )}
    </>
  ),
  Symbol: ({ part }) => (
    <>
      <rect x={-30} y={-80} width={130} height={160} rx={6} {...line} fill="var(--chip)" />
      {KEYPAD_PINS.map((name, i) => (
        <g key={name}>
          <path d={`M-50 ${-70 + i * 20}H-30`} {...line} />
          <Label x={-26} y={-70 + i * 20} rot={part.rot} anchor="start" size={6}>
            {name}
          </Label>
        </g>
      ))}
      {[...KEYS].map((text, i) => {
        const { x, y } = keyCentre(i);
        const down = part.params.key === i;
        return (
          <g key={i}>
            <rect x={x - 11} y={y - 11} width={22} height={22} rx={4} fill={down ? 'var(--ok)' : 'none'} fillOpacity={0.55} stroke="var(--ink)" strokeWidth={1.1} />
            <Label x={x} y={y} rot={part.rot} size={10} weight={600} fill="var(--ink)">
              {text}
            </Label>
          </g>
        );
      })}
    </>
  ),
  createDevice: ({ node, part }) => {
    const key = Number(part.params.key);
    if (!(key >= 0 && key < 16)) return { stamp() {} };
    const [row, col] = [node(`R${Math.floor(key / 4) + 1}`), node(`C${(key % 4) + 1}`)];
    return { stamp: (c) => c.G(row, col, CLOSED) };
  },
  interaction: {
    press: (_part, running, at) => {
      if (!running) return null;
      const key = [...KEYS].findIndex((_, i) => Math.abs(at.x - keyCentre(i).x) <= 12 && Math.abs(at.y - keyCentre(i).y) <= 12);
      return key >= 0 ? { key } : null;
    },
    release: (part) => (part.params.key >= 0 ? { key: -1 } : null),
  },
};

// ---------------------------------------------------------------- joystick

const PAD = { x: -19, y: 2, r: 26 };
/** Pointer travel for full deflection. */
const TRAVEL = 20;
const JOY_PINS = ['VCC', 'VRx', 'VRy', 'SW', 'GND'];
const SW_BUTTON = { x: -42, y: -42, r: 7 };
const R_TRACK = 10_000;

const deflection = (at: { x: number; y: number }) => {
  let x = (at.x - PAD.x) / TRAVEL;
  let y = -(at.y - PAD.y) / TRAVEL; // up is positive
  const length = Math.hypot(x, y);
  if (length > 1) {
    x /= length;
    y /= length;
  }
  return { x: Math.round(x * 20) / 20, y: Math.round(y * 20) / 20 };
};

export const joystick: ComponentDefinition = {
  type: 'joystick',
  name: 'Joystick',
  category: 'Input',
  hint: 'Two-axis thumb joystick (KY-023 class): VRx and VRy sit at half the supply and follow the stick; SW connects to GND when pushed. Drag inside the pad while simulating; hold the SW dot to push the stick.',
  prefix: 'JOY',
  hideLabel: true,
  pins: JOY_PINS.map((id, i) => ({ id, x: 50, y: -40 + i * 20 })),
  box: { x: -52, y: -52, w: 82, h: 104 },
  defaults: { x: 0, y: 0, pressed: false },
  transient: ['x', 'y', 'pressed'],
  params: [],
  Icon: () => (
    <>
      <circle cx={0} cy={0} r={14} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.4} />
      {/* direction marks */}
      <path d="M0 -11.5L-2 -9H2ZM0 11.5L-2 9H2ZM-11.5 0L-9 -2V2ZM11.5 0L9 -2V2Z" fill="var(--ink)" opacity={0.55} />
      {/* the stick, pushed up and to the right */}
      <path d="M0 0L3 -3" stroke="var(--ink)" strokeWidth={3.2} strokeLinecap="round" opacity={0.5} />
      <circle cx={3} cy={-3} r={5.5} fill="var(--ok)" stroke="var(--ink)" strokeWidth={1.2} />
    </>
  ),
  Symbol: ({ part }) => {
    const x = Number(part.params.x) || 0;
    const y = Number(part.params.y) || 0;
    return (
      <>
        <rect x={-52} y={-52} width={82} height={104} rx={6} {...line} fill="var(--chip)" />
        {JOY_PINS.map((name, i) => (
          <g key={name}>
            <path d={`M30 ${-40 + i * 20}H50`} {...line} />
            <Label x={26.5} y={-40 + i * 20} rot={part.rot} anchor="end" size={5.5}>
              {name}
            </Label>
          </g>
        ))}
        <circle cx={PAD.x} cy={PAD.y} r={PAD.r} fill="none" stroke="var(--ink)" strokeWidth={1} strokeDasharray="1.5 3" opacity={0.7} />
        <circle cx={PAD.x + x * 14} cy={PAD.y - y * 14} r={12} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.5} />
        <circle cx={PAD.x + x * 16} cy={PAD.y - y * 16} r={6.5} fill={x || y ? 'var(--ok)' : 'var(--ink-soft)'} fillOpacity={0.7} />
        <circle cx={SW_BUTTON.x} cy={SW_BUTTON.y} r={5} fill={part.params.pressed ? 'var(--ok)' : 'none'} stroke="var(--ink)" strokeWidth={1} />
        <Label x={SW_BUTTON.x + 13} y={SW_BUTTON.y} rot={part.rot} size={5}>
          SW
        </Label>
      </>
    );
  },
  createDevice: ({ node, part }) => {
    const [vcc, vx, vy, sw, gnd] = JOY_PINS.map(node);
    const share = (v: unknown) => Math.min(0.999, Math.max(0.001, ((Number(v) || 0) + 1) / 2));
    const [x, y] = [share(part.params.x), share(part.params.y)];
    const pressed = !!part.params.pressed;
    return {
      stamp(c) {
        for (const [wiper, pos] of [[vx, x], [vy, y]]) {
          c.G(vcc, wiper, 1 / (R_TRACK * (1 - pos)));
          c.G(wiper, gnd, 1 / (R_TRACK * pos));
        }
        if (pressed) c.G(sw, gnd, CLOSED);
      },
    };
  },
  interaction: {
    press: (_part, running, at) => {
      if (!running) return null;
      if (Math.hypot(at.x - SW_BUTTON.x, at.y - SW_BUTTON.y) <= SW_BUTTON.r) return { pressed: true };
      return Math.hypot(at.x - PAD.x, at.y - PAD.y) <= PAD.r + 4 ? deflection(at) : null;
    },
    drag: (part, _running, at) => {
      if (part.params.pressed) return null;
      const next = deflection(at);
      return next.x === part.params.x && next.y === part.params.y ? null : next;
    },
    release: (part) => (part.params.pressed || part.params.x || part.params.y ? { x: 0, y: 0, pressed: false } : null),
  },
};
