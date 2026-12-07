import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Readout, line } from './kit';

/** How quickly the rotor gets up to speed, in seconds. */
const SPIN_UP = 0.1;
/** Electrical time constant L/R of the winding, in seconds. */
const WINDING_TAU = 0.001;
/** No-load current as a share of the stall current: friction. */
const NO_LOAD_SHARE = 0.08;
/** The drawing turns this many times a second at the rated speed, slow enough to follow by eye. */
const DRAWN_TURNS_PER_SECOND = 2;

interface MotorView {
  rpm: number;
  /** Rotor position for the drawing, in degrees. */
  angle: number;
}

/**
 * Brushed DC motor: winding resistance and inductance in series with a
 * back-EMF that grows with speed,
 *
 *   v = R·i + L·di/dt + K·ω
 *
 * Torque is K·i and works against friction and the rotor's inertia, so the
 * motor draws its stall current at standstill and little once up to speed.
 * The inductance keeps the current flowing between PWM pulses (through a
 * flyback diode, if there is one), which is what makes speed follow duty.
 */
class DcMotor implements SimDevice {
  private omega = 0;
  private angle = 0;
  private i = 0;
  private readonly ohms: number;
  private readonly g: number;
  private readonly k: number;
  private readonly friction: number;
  private readonly inertia: number;
  private readonly drawScale: number;

  constructor(private a: number, private b: number, volts: number, rpm: number, stallAmps: number) {
    const ohms = volts / stallAmps;
    const noLoadOmega = (rpm * 2 * Math.PI) / 60;
    const noLoadAmps = NO_LOAD_SHARE * stallAmps;
    this.ohms = ohms;
    this.g = 1 / ohms;
    this.k = (volts - noLoadAmps * ohms) / noLoadOmega;
    this.friction = (this.k * noLoadAmps) / noLoadOmega;
    this.inertia = (SPIN_UP * this.k * this.k) / ohms;
    this.drawScale = (DRAWN_TURNS_PER_SECOND * 360) / noLoadOmega;
  }

  stamp(c: Circuit, dt: number) {
    // Backward Euler on the winding: i = (i_prev·X + v − K·ω) / (R + X), with X = L / dt.
    const x = (this.ohms * WINDING_TAU) / dt;
    const g = 1 / (this.ohms + x);
    c.G(this.a, this.b, g + 1 / (this.ohms * 100)); // plus the damping that bounds the turn-off spike
    c.I(this.a, this.b, (this.i * x - this.k * this.omega) * g);
  }

  accept(c: Circuit, dt: number) {
    const x = (this.ohms * WINDING_TAU) / dt;
    this.i = (this.i * x + c.v(this.a) - c.v(this.b) - this.k * this.omega) / (this.ohms + x);
    // Implicit in the speed, so a long time step cannot overshoot.
    const { k, friction, inertia } = this;
    this.omega = (this.omega + (dt * k * this.i) / inertia) / (1 + (dt * friction) / inertia);
    this.angle = (this.angle + this.omega * dt * this.drawScale) % 360;
  }

  view(): MotorView {
    return { rpm: (this.omega * 60) / (2 * Math.PI), angle: this.angle };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof DcMotor)) return;
    this.omega = prev.omega;
    this.angle = prev.angle;
    this.i = prev.i;
  }
}

export const motor: ComponentDefinition = {
  type: 'motor',
  name: 'DC motor',
  category: 'Output',
  hint: 'Brushed motor: speed follows voltage, direction follows polarity. It draws its stall current when starting, far more than a pin can supply, so switch it with a transistor and put a diode across it.',
  prefix: 'M',
  hideLabel: true,
  pins: [
    { id: 'a', x: -30, y: 0 },
    { id: 'b', x: 30, y: 0 },
  ],
  box: { x: -18, y: -18, w: 36, h: 36 },
  defaults: { v: 6, rpm: 6000, stall: 0.8 },
  params: [
    { key: 'v', label: 'Rated voltage', kind: 'value', unit: 'V' },
    { key: 'rpm', label: 'Speed at rated voltage', kind: 'value', unit: 'rpm' },
    { key: 'stall', label: 'Stall current', kind: 'value', unit: 'A' },
  ],
  Symbol: ({ part, live }) => {
    const view = live as MotorView | undefined;
    const turning = view && Math.abs(view.rpm) >= 1;
    return (
      <>
        <path d="M-30 0H-17M17 0H30" {...line} />
        <circle r={17} {...line} fill="var(--chip)" />
        <g transform={`rotate(${view?.angle ?? 0})`}>
          <path d="M0 -15V-9M0 15V9M-15 0H-9M15 0H9" stroke={turning ? 'var(--ok)' : 'var(--ink)'} strokeWidth={2.2} strokeLinecap="round" />
        </g>
        <Readout rot={part.rot} flat={[0, 0, 'middle']} upright={[0, 0, 'middle']} size={11} fill="var(--ink)">
          M
        </Readout>
        {view && (
          <Readout rot={part.rot} flat={[0, -26, 'middle']} upright={[-23, 0, 'end']} size={8.5} fill={turning ? 'var(--ok)' : 'var(--ink-soft)'}>
            {`${Math.round(view.rpm)} rpm`}
          </Readout>
        )}
      </>
    );
  },
  createDevice: ({ part, node }) =>
    new DcMotor(
      node('a'),
      node('b'),
      Math.max(Number(part.params.v) || 0, 0.1),
      Math.max(Number(part.params.rpm) || 0, 1),
      Math.max(Number(part.params.stall) || 0, 0.001),
    ),
};
