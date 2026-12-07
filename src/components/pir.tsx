import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { Label, line } from './kit';

/** Output resistance of the amplifier stage. */
const R_OUT = 10_000;
/** The band-pass of the amplifier: how fast the output rises, and how fast it forgets a steady scene. */
const TAU_RISE = 0.08;
const TAU_SETTLE = 0.5;
/** The output stays this share of the half-supply away from the rails. */
const SWING = 0.96;

interface PirView {
  /** Output swing, -1..1 of the available range. */
  level: number;
  powered: boolean;
}

/**
 * Pyroelectric sensor with an analog amplifier. The element only answers to a
 * change in the heat it sees, so the output rests at half the supply, swings up
 * when something warm comes into view, drifts back, and swings down when it leaves.
 */
class Pir implements SimDevice {
  private heat = 0; // what the element sees, low-passed
  private scene = 0; // the steady level the amplifier has got used to
  private supply = 0;

  constructor(private vcc: number, private out: number, private gnd: number, private motion: boolean, private gain: number) {}

  private level(): number {
    return Math.max(-SWING, Math.min(SWING, (this.heat - this.scene) * this.gain));
  }

  stamp(c: Circuit) {
    const g = 1 / R_OUT;
    // Rests at half the supply; the signal is added as a current into the output.
    c.G(this.out, this.vcc, g / 2);
    c.G(this.out, this.gnd, g / 2);
    c.G(this.vcc, this.gnd, 1 / 50_000);
    const i = this.level() * (this.supply / 2) * g;
    if (i > 0) c.I(this.vcc, this.out, i);
    else if (i < 0) c.I(this.out, this.gnd, -i);
  }

  accept(c: Circuit, dt: number) {
    this.supply = Math.max(0, c.v(this.vcc) - c.v(this.gnd));
    this.heat += ((this.motion ? 1 : 0) - this.heat) * (1 - Math.exp(-dt / TAU_RISE));
    this.scene += (this.heat - this.scene) * (1 - Math.exp(-dt / TAU_SETTLE));
  }

  view(): PirView {
    return { level: this.level() / SWING, powered: this.supply > 2 };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Pir)) return;
    this.heat = prev.heat;
    this.scene = prev.scene;
    this.supply = prev.supply;
  }
}

const PINS = ['VCC', 'OUT', 'GND'];

export const pir: ComponentDefinition = {
  type: 'pir',
  name: 'PIR sensor (analog)',
  category: 'Sensor',
  hint: 'Pyroelectric motion sensor with an analog output: OUT rests at half the supply, swings up when something warm comes into view and down when it leaves. Hold the mouse on it while simulating to stand in front of it.',
  prefix: 'PIR',
  hideLabel: true,
  pins: PINS.map((id, i) => ({ id, x: 40, y: -20 + i * 20 })),
  box: { x: -30, y: -30, w: 50, h: 60 },
  defaults: { motion: false, sensitivity: 0.5 },
  transient: ['motion'],
  params: [{ key: 'sensitivity', label: 'Sensitivity', kind: 'slider' }],
  Symbol: ({ part, live }) => {
    const view = live as PirView | undefined;
    const level = view?.level ?? 0;
    const glow = Math.min(1, Math.abs(level) * 1.5);
    return (
      <>
        <rect x={-30} y={-30} width={50} height={60} rx={5} {...line} fill="var(--chip)" />
        <path d="M20 -20H40M20 0H40M20 20H40" {...line} />
        {PINS.map((name, i) => (
          <Label key={name} x={16} y={-20 + i * 20} rot={part.rot} anchor="end" size={6.5}>
            {name}
          </Label>
        ))}
        {/* Fresnel lens dome */}
        <circle cx={-13} cy={0} r={12} fill={level < 0 ? 'var(--signal)' : 'var(--ok)'} fillOpacity={glow * 0.7} stroke="var(--ink)" strokeWidth={1.4} />
        <path d="M-13 -12V12M-25 0H-1M-21.5 -8.5Q-13 -3 -4.5 -8.5M-21.5 8.5Q-13 3 -4.5 8.5" fill="none" stroke="var(--ink)" strokeWidth={0.7} opacity={0.6} />
        {part.params.motion && (
          <path d="M-24 -21Q-13 -27 -2 -21M-24 21Q-13 27 -2 21" fill="none" stroke="var(--ok)" strokeWidth={1.4} strokeLinecap="round" />
        )}
      </>
    );
  },
  createDevice: ({ node, part }) => {
    const sensitivity = Math.min(1, Math.max(0, Number(part.params.sensitivity ?? 0.5)));
    return new Pir(node('VCC'), node('OUT'), node('GND'), !!part.params.motion, 0.3 + 1.7 * sensitivity);
  },
  interaction: {
    press: (_part, running) => (running ? { motion: true } : null),
    release: (part) => (part.params.motion ? { motion: false } : null),
  },
};
