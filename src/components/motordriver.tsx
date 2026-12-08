import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { ChipSymbol, Label } from './kit';

// L298 datasheet (STMicroelectronics), typical values.
/**
 * Saturation voltage of an output transistor as a fixed drop plus a resistance, fitted to the
 * figures at 1 A and 2 A: 1.35 V and 2 V for the upper transistor, 1.2 V and 1.7 V for the lower.
 */
const V_DROP = 0.7;
const R_HIGH = 0.65;
const R_LOW = 0.5;
/** Logic inputs and enables: high above 2.3 V, low below 1.5 V. */
const V_IH = 2.3;
const V_IL = 1.5;
/** The logic works from 4.5 V on VSS. */
const VSS_MIN = 4.5;
/** Below this the output stage has no room for its two drops and is left off. */
const VS_MIN = 2.5;
/** Supply currents: 24 mA into VSS; into VS 4 mA, and 4.5 mA more for each enabled bridge. */
const I_LOGIC = 0.024;
const I_IDLE = 0.004;
const I_BRIDGE = 0.0045;
/** Input current, 30 µA at 5 V: a pin left open reads low. */
const G_INPUT = 30e-6 / 5;

type Out = 'H' | 'L' | 'Z';
const BRIDGES = [
  { enable: 'ENA', sense: 'SENSA', halves: [['IN1', 'OUT1'], ['IN2', 'OUT2']] },
  { enable: 'ENB', sense: 'SENSB', halves: [['IN3', 'OUT3'], ['IN4', 'OUT4']] },
] as const;
const INPUTS = ['IN1', 'IN2', 'ENA', 'IN3', 'IN4', 'ENB'] as const;

interface DriverView {
  status: string | null;
}

/**
 * L298 dual full-bridge driver. Each of the four outputs follows its input while the bridge's
 * enable pin is high, and is disconnected while it is low. A high output connects to VS, a low one
 * to the bridge's sense pin, each through a bipolar transistor that drops over a volt.
 *
 * The outputs are modelled as conducting both ways, so they also carry the current a motor keeps
 * pushing after its outputs change state. The real chip has no diodes for that and needs four
 * fast ones per motor outside it; with a bridge disabled, the simulated motor has nowhere to send
 * that current either, and its terminals spike just the same.
 */
class L298 implements SimDevice {
  private readonly n: Record<string, number> = {};
  private logic = false;
  private power = false;
  private readonly levels: Record<string, boolean> = {};
  /** What each output is doing, in the order OUT1..OUT4. */
  private out: Out[] = ['Z', 'Z', 'Z', 'Z'];

  constructor(node: (pin: string) => number) {
    for (const id of ['VSS', 'GND', 'VS', 'SENSA', 'SENSB', 'OUT1', 'OUT2', 'OUT3', 'OUT4', ...INPUTS]) this.n[id] = node(id);
    for (const id of INPUTS) this.levels[id] = false;
  }

  stamp(c: Circuit) {
    const { VSS, GND, VS } = this.n;
    for (const id of INPUTS) c.G(this.n[id], GND, G_INPUT);
    if (this.logic) c.G(VSS, GND, I_LOGIC / 5);
    if (!this.power) return;
    let enabled = 0;
    BRIDGES.forEach((bridge, b) => {
      if (this.out[b * 2] !== 'Z') enabled++;
      bridge.halves.forEach(([, pin], h) => {
        const state = this.out[b * 2 + h];
        const out = this.n[pin];
        if (state === 'H') {
          c.G(out, VS, 1 / R_HIGH);
          c.I(out, VS, V_DROP / R_HIGH); // rests V_DROP below VS
        } else if (state === 'L') {
          const sense = this.n[bridge.sense];
          c.G(out, sense, 1 / R_LOW);
          c.I(sense, out, V_DROP / R_LOW); // rests V_DROP above the sense pin
        }
      });
    });
    c.I(VS, GND, I_IDLE + enabled * I_BRIDGE);
  }

  digital(c: Circuit): boolean {
    const gnd = c.v(this.n.GND);
    const logic = c.v(this.n.VSS) - gnd > VSS_MIN;
    const vs = c.v(this.n.VS) - gnd;
    // A little hysteresis, so a supply sagging under the load does not make the outputs chatter.
    const power = vs > VS_MIN || (this.power && vs > VS_MIN - 0.5);
    for (const id of INPUTS) {
      const v = c.v(this.n[id]) - gnd;
      this.levels[id] = v > V_IH ? true : v < V_IL ? false : this.levels[id];
    }
    const out: Out[] = BRIDGES.flatMap((bridge) =>
      bridge.halves.map(([input]): Out => (!logic || !this.levels[bridge.enable] ? 'Z' : this.levels[input] ? 'H' : 'L')),
    );
    const changed = logic !== this.logic || power !== this.power || out.some((o, i) => o !== this.out[i]);
    this.logic = logic;
    this.power = power;
    this.out = out;
    return changed;
  }

  view(): DriverView {
    return { status: !this.logic ? 'No 5 V on VSS' : !this.power ? 'No motor supply' : null };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof L298)) return;
    this.logic = prev.logic;
    this.power = prev.power;
    this.out = prev.out;
    Object.assign(this.levels, prev.levels);
  }
}

const column = (pins: [string, string][], x: number) => pins.map(([id, label], i) => ({ id, label, x, y: -70 + i * 20 }));

export const l298: ComponentDefinition = {
  type: 'l298',
  name: 'L298',
  category: 'Chips',
  hint:
    'Dual full-bridge motor driver (L298N) for two DC motors or one stepper, up to 2 A each. IN1 and IN2 set the levels of OUT1 and OUT2 while ENA is high; ENB, IN3 and IN4 do the same for the second bridge. VSS is the 5 V logic supply, VS the motor supply. Each output loses over a volt, and the chip has no flyback diodes: add four per motor. Connect the sense pins to ground, or through a small resistor to measure the current.',
  prefix: 'U',
  pins: [
    ...column(
      [
        ['VSS', 'VSS'],
        ['IN1', 'IN1'],
        ['IN2', 'IN2'],
        ['ENA', 'ENA'],
        ['IN3', 'IN3'],
        ['IN4', 'IN4'],
        ['ENB', 'ENB'],
        ['GND', 'GND'],
      ],
      -60,
    ),
    ...column(
      [
        ['VS', 'VS'],
        ['OUT1', 'OUT1'],
        ['OUT2', 'OUT2'],
        ['SENSA', 'SENS A'],
        ['OUT3', 'OUT3'],
        ['OUT4', 'OUT4'],
        ['SENSB', 'SENS B'],
      ],
      60,
    ),
  ],
  box: { x: -40, y: -110, w: 80, h: 200 },
  defaults: {},
  params: [],
  Symbol: ({ part, live }) => (
    <ChipSymbol def={l298} part={part}>
      {(live as DriverView | undefined)?.status && (
        <Label x={0} y={104} rot={part.rot} fill="var(--warn)" weight={600}>
          {(live as DriverView).status}
        </Label>
      )}
    </ChipSymbol>
  ),
  createDevice: ({ node }) => new L298(node),
};
