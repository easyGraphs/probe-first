import type { ComponentDefinition, SimDevice, SymbolProps } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { useTone } from './audio';
import { Readout, line } from './kit';

/** Pitch of an active buzzer's built-in oscillator. */
const ACTIVE_HZ = 2300;

interface BuzzerView {
  /** Pitch being produced, or null when silent. */
  frequency: number | null;
}

/**
 * Active: has its own oscillator and sounds whenever it has enough DC across it.
 * Passive: a bare transducer that sounds at whatever frequency it is driven
 * with, so its pitch is measured from the rising edges of the applied voltage.
 */
class Buzzer implements SimDevice {
  private high = false;
  private lastRise = -1;
  private period = 0;
  private powered = false;

  constructor(private a: number, private b: number, private active: boolean) {}

  stamp(c: Circuit) {
    c.G(this.a, this.b, this.active ? 1 / 200 : 1 / 250);
  }

  digital(c: Circuit): boolean {
    const v = c.v(this.a) - c.v(this.b);
    this.powered = v > 2.5;
    const high = v > 1 ? true : v < 0.5 ? false : this.high;
    if (high && !this.high) {
      if (this.lastRise >= 0) this.period = c.time - this.lastRise;
      this.lastRise = c.time;
    }
    this.high = high;
    return false;
  }

  view(c: Circuit): BuzzerView {
    if (this.active) return { frequency: this.powered ? ACTIVE_HZ : null };
    // Silent once the edges stop coming.
    const sounding = this.period > 0 && c.time - this.lastRise < Math.max(3 * this.period, 0.02);
    const frequency = sounding ? 1 / this.period : null;
    return { frequency: frequency !== null && frequency >= 20 && frequency <= 20_000 ? frequency : null };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Buzzer)) return;
    this.high = prev.high;
    this.lastRise = prev.lastRise;
    this.period = prev.period;
  }
}

function BuzzerSymbol({ part, live }: SymbolProps) {
  const frequency = (live as BuzzerView | undefined)?.frequency ?? null;
  useTone(part.params.sound === 'off' ? null : frequency);
  return (
    <>
      <path d="M-20 0H-13M13 0H20" {...line} />
      <circle r={13} {...line} fill="var(--chip)" />
      <circle r={3} {...line} fill={frequency ? 'var(--ok)' : 'none'} />
      <path d="M-10 -4H-6M-8 -6V-2" {...line} strokeWidth={1} />
      {frequency !== null && (
        <>
          <path d="M-6 -17A18 18 0 0 1 6 -17M-9 -21A24 24 0 0 1 9 -21" stroke="var(--ok)" strokeWidth={1.3} fill="none" strokeLinecap="round" />
          <Readout rot={part.rot} flat={[0, 22, 'middle']} upright={[19, 0, 'start']} size={7.5} fill="var(--ok)">
            {`${Math.round(frequency)} Hz`}
          </Readout>
        </>
      )}
    </>
  );
}

export const buzzer: ComponentDefinition = {
  type: 'buzzer',
  name: 'Buzzer',
  category: 'Output',
  hint: 'Makes sound through your speakers. Active: beeps at a fixed pitch whenever it has power. Passive: plays the frequency it is driven with, e.g. by tone().',
  prefix: 'BZ',
  hideLabel: true,
  pins: [
    { id: 'a', x: -20, y: 0 },
    { id: 'b', x: 20, y: 0 },
  ],
  box: { x: -14, y: -14, w: 28, h: 28 },
  defaults: { kind: 'passive', sound: 'on' },
  params: [
    { key: 'kind', label: 'Type', kind: 'select', options: ['passive', 'active'] },
    { key: 'sound', label: 'Sound', kind: 'select', options: ['on', 'off'] },
  ],
  Symbol: BuzzerSymbol,
  createDevice: ({ part, node }) => new Buzzer(node('a'), node('b'), part.params.kind === 'active'),
};
