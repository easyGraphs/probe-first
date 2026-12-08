import type { ComponentDefinition, SimDevice } from '../core/component';
import type { Circuit } from '../sim/circuit';
import { ChipSymbol, Label } from './kit';

// IR2104 datasheet (Infineon / International Rectifier), typical values at VCC = VBS = 15 V.
/** Output drivers as resistances: 210 mA sourced and 360 mA sunk into a short. */
const R_SOURCE = 15 / 0.21;
const R_SINK = 15 / 0.36;
/** Undervoltage lockout on VCC, with its hysteresis. */
const UV_ON = 8.9;
const UV_OFF = 8.2;
/** Logic inputs: high above 3 V, low below 0.8 V, so 3.3 V and 5 V logic both drive it. */
const V_IH = 3;
const V_IL = 0.8;
/** One output is switched off this long before the other is switched on. */
const DEAD_TIME = 520e-9;
/** Supply current of the low side (150 µA) and of the floating high side (30 µA), as resistances at 15 V. */
const G_VCC = 150e-6 / 15;
const G_VBS = 30e-6 / 15;
/** Input bias current, 3 µA at 5 V: enough to pull a pin left open to "low". */
const G_INPUT = 3e-6 / 5;

interface DriverView {
  status: string | null;
}

/**
 * IR2104 half-bridge gate driver. LO swings between COM and VCC. HO swings between VS and VB,
 * a supply that floats on the bridge's output and is kept up by a bootstrap diode and capacitor
 * outside the chip. IN high turns the high side on, IN low the low side; SD low turns both off.
 */
class Ir2104 implements SimDevice {
  private readonly n: Record<string, number> = {};
  private ready = false;
  private input = false;
  private enabled = false;
  private ho = false;
  private lo = false;
  /** When the output waiting out the dead time is switched on, or Infinity. */
  private turnOn = Infinity;

  constructor(node: (pin: string) => number) {
    for (const id of ['VCC', 'IN', 'SD', 'COM', 'VB', 'HO', 'VS', 'LO']) this.n[id] = node(id);
  }

  stamp(c: Circuit) {
    const { VCC, IN, SD, COM, VB, HO, VS, LO } = this.n;
    c.G(VCC, COM, G_VCC);
    c.G(VB, VS, G_VBS);
    c.G(IN, COM, G_INPUT);
    c.G(SD, COM, G_INPUT);
    if (this.lo) c.G(LO, VCC, 1 / R_SOURCE);
    else c.G(LO, COM, 1 / R_SINK);
    if (this.ho) c.G(HO, VB, 1 / R_SOURCE);
    else c.G(HO, VS, 1 / R_SINK);
  }

  digital(c: Circuit): boolean {
    const com = c.v(this.n.COM);
    const vcc = c.v(this.n.VCC) - com;
    this.ready = vcc > UV_ON || (this.ready && vcc > UV_OFF);
    const level = (pin: string, was: boolean) => {
      const v = c.v(this.n[pin]) - com;
      return v > V_IH ? true : v < V_IL ? false : was;
    };
    this.input = level('IN', this.input);
    this.enabled = level('SD', this.enabled);

    const wantHigh = this.ready && this.enabled && this.input;
    const wantLow = this.ready && this.enabled && !this.input;
    let ho = this.ho && wantHigh;
    let lo = this.lo && wantLow;
    if ((wantHigh && !ho) || (wantLow && !lo)) {
      // Break before make: the other side has just been released, or was off already.
      if (this.turnOn === Infinity) this.turnOn = c.time + DEAD_TIME;
      if (c.time >= this.turnOn - 1e-12) {
        ho = wantHigh;
        lo = wantLow;
        this.turnOn = Infinity;
      }
    } else {
      this.turnOn = Infinity;
    }
    if (ho !== this.ho || lo !== this.lo) {
      this.ho = ho;
      this.lo = lo;
      return true;
    }
    return false;
  }

  due() {
    return this.turnOn;
  }

  view(): DriverView {
    return { status: !this.ready ? `VCC under ${UV_ON} V` : !this.enabled ? 'Shut down' : null };
  }

  adopt(prev: SimDevice) {
    if (!(prev instanceof Ir2104)) return;
    this.ready = prev.ready;
    this.input = prev.input;
    this.enabled = prev.enabled;
    this.ho = prev.ho;
    this.lo = prev.lo;
    this.turnOn = prev.turnOn;
  }
}

const column = (pins: [string, string][], x: number) => pins.map(([id, label], i) => ({ id, label, x, y: -30 + i * 20 }));

export const ir2104: ComponentDefinition = {
  type: 'ir2104',
  name: 'IR2104',
  category: 'Chips',
  hint:
    'Half-bridge MOSFET driver (IR2104, IR2104S). IN high switches the upper MOSFET on, IN low the lower one, with a 520 ns pause in between; SD̅ low switches both off. Needs 10 to 20 V on VCC, and for the upper MOSFET a diode from VCC to VB and a capacitor from VB to VS.',
  prefix: 'U',
  pins: [
    ...column(
      [
        ['VCC', 'VCC'],
        ['IN', 'IN'],
        ['SD', 'SD̅'],
        ['COM', 'COM'],
      ],
      -60,
    ),
    ...column(
      [
        ['VB', 'VB'],
        ['HO', 'HO'],
        ['VS', 'VS'],
        ['LO', 'LO'],
      ],
      60,
    ),
  ],
  box: { x: -40, y: -70, w: 80, h: 120 },
  defaults: {},
  params: [],
  Symbol: ({ part, live }) => (
    <ChipSymbol def={ir2104} part={part}>
      {(live as DriverView | undefined)?.status && (
        <Label x={0} y={64} rot={part.rot} fill="var(--warn)" weight={600}>
          {(live as DriverView).status}
        </Label>
      )}
    </ChipSymbol>
  ),
  createDevice: ({ node }) => new Ir2104(node),
};
