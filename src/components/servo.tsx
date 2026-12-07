import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

/** Pulse widths for 0° and 180°, as the Arduino Servo library uses them. */
const MIN_PULSE = 544e-6;
const MAX_PULSE = 2400e-6;
/** Turning speed, degrees per second (0.15 s per 60°). */
const SPEED = 400;
/** Without a pulse for this long the servo stops holding its position. */
const SIGNAL_TIMEOUT = 0.1;

interface ServoView {
  angle: number;
  powered: boolean;
}

/** Hobby servo: turns to the angle given by the width of the pulses on its signal pin. */
class Servo implements SimDevice {
  private angle = 90;
  private target = 90;
  private high = false;
  private riseTime = 0;
  private lastPulse = -1;
  private powered = false;
  private moving = false;

  constructor(private gnd: number, private vcc: number, private sig: number) {}

  stamp(c: Circuit) {
    // About 8 mA idle and 150 mA while the motor runs, at 5 V.
    if (this.powered) c.G(this.vcc, this.gnd, (this.moving ? 0.15 : 0.008) / 5);
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.gnd);
    const powered = c.v(this.vcc) - gnd > 3.5;
    const changed = powered !== this.powered;
    this.powered = powered;
    const high = c.v(this.sig) - gnd > 1.5;
    if (high && !this.high) this.riseTime = c.time;
    if (!high && this.high && powered) {
      const width = c.time - this.riseTime;
      if (width > 400e-6 && width < 2600e-6) {
        const share = (width - MIN_PULSE) / (MAX_PULSE - MIN_PULSE);
        this.target = Math.min(180, Math.max(0, share * 180));
        this.lastPulse = c.time;
      }
    }
    this.high = high;
    return changed;
  }

  accept(c: Circuit, dt: number) {
    const driven = this.powered && this.lastPulse >= 0 && c.time - this.lastPulse < SIGNAL_TIMEOUT;
    const error = this.target - this.angle;
    this.moving = driven && Math.abs(error) > 0.05;
    if (this.moving) this.angle += Math.sign(error) * Math.min(Math.abs(error), SPEED * dt);
  }

  view(): ServoView {
    return { angle: this.angle, powered: this.powered };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Servo)) return;
    for (const key of ['angle', 'target', 'high', 'riseTime', 'lastPulse', 'powered', 'moving'] as const) (this as any)[key] = prev[key];
  }
}

export const servo: ComponentDefinition = {
  type: 'servo',
  name: 'Servo',
  category: 'Output',
  hint: 'Hobby servo (SG90 class): turns to an angle from 0° to 180° set by pulses of 0.5 to 2.4 ms on SIG, as sent by the Servo library. Power it from 5 V.',
  prefix: 'SV',
  hideLabel: true,
  pins: [
    { id: 'GND', x: -50, y: -20 },
    { id: 'V+', x: -50, y: 0 },
    { id: 'SIG', x: -50, y: 20 },
  ],
  box: { x: -30, y: -30, w: 70, h: 60 },
  defaults: {},
  params: [],
  Symbol: ({ part, live }) => {
    const view = live as ServoView | undefined;
    const angle = view?.angle ?? 90;
    return (
      <>
        <rect x={-30} y={-30} width={70} height={60} rx={5} {...line} fill="var(--chip)" />
        <path d="M-50 -20H-30M-50 0H-30M-50 20H-30" {...line} />
        {['GND', 'V+', 'SIG'].map((name, i) => (
          <Label key={name} x={-26} y={-20 + i * 20} rot={part.rot} anchor="start" size={6.5}>
            {name}
          </Label>
        ))}
        <circle cx={14} cy={0} r={20} fill="none" stroke="var(--ink)" strokeWidth={0.8} strokeDasharray="1.5 3" opacity={0.6} />
        {/* 0° points left, 90° up, 180° right */}
        <g transform={`translate(14 0) rotate(${angle - 90})`}>
          <path d="M-3.5 0L-2 -19A2 2 0 0 1 2 -19L3.5 0A3.5 3.5 0 0 1 -3.5 0Z" fill={view?.powered ? 'var(--ok)' : 'var(--ink-soft)'} fillOpacity={0.85} stroke="var(--ink)" strokeWidth={1} />
          <circle r={1.6} fill="var(--chip)" stroke="var(--ink)" strokeWidth={0.8} />
        </g>
        <Label x={14} y={24} rot={part.rot} size={7.5} weight={600} fill="var(--ink)">
          {`${Math.round(angle)}°`}
        </Label>
      </>
    );
  },
  createDevice: ({ node }) => new Servo(node('GND'), node('V+'), node('SIG')),
};
