import { afterEach, describe, expect, it } from 'vitest';
import '../components';
import { setLinkFactory, type Description, type Link } from '../components/esphome/link';
import { normalizeDesign } from '../core/design';
import { getComponent, registerComponent } from '../core/registry';
import type { Design } from '../core/types';
import { loadExample } from '../examples';
import { Engine } from './engine';
import { traceStats } from './trace';

const run = (e: Engine, seconds: number) => e.advance(seconds, 60_000);
const ledCurrent = (e: Engine, id: string) => (e.view(id) as { current: number }).current;

describe('analog solver', () => {
  it('solves a voltage divider', () => {
    const design: Design = {
      parts: [
        { id: 'V', type: 'vcc', x: 0, y: 0, rot: 0, params: { v: 9 } },
        { id: 'R1', type: 'resistor', x: 0, y: 0, rot: 0, params: { r: 2000 } },
        { id: 'R2', type: 'resistor', x: 0, y: 0, rot: 0, params: { r: 1000 } },
        { id: 'G', type: 'gnd', x: 0, y: 0, rot: 0, params: {} },
      ],
      wires: [
        { id: '1', a: { part: 'V', pin: 'p' }, b: { part: 'R1', pin: 'a' }, pts: [] },
        { id: '2', a: { part: 'R1', pin: 'b' }, b: { part: 'R2', pin: 'a' }, pts: [] },
        { id: '3', a: { part: 'R2', pin: 'b' }, b: { part: 'G', pin: 'p' }, pts: [] },
      ],
    };
    const e = new Engine(design);
    run(e, 0.001);
    expect(e.voltage('R2', 'a')).toBeCloseTo(3, 3);
  });

  it('charges a capacitor along an RC curve and lights an LED at its forward voltage', () => {
    const design: Design = {
      parts: [
        { id: 'V', type: 'vcc', x: 0, y: 0, rot: 0, params: { v: 5 } },
        { id: 'R1', type: 'resistor', x: 0, y: 0, rot: 0, params: { r: 1000 } },
        { id: 'C1', type: 'capacitor', x: 0, y: 0, rot: 0, params: { c: 1e-5 } },
        { id: 'R2', type: 'resistor', x: 0, y: 0, rot: 0, params: { r: 320 } },
        { id: 'D1', type: 'led', x: 0, y: 0, rot: 0, params: { color: 'red' } },
        { id: 'G', type: 'gnd', x: 0, y: 0, rot: 0, params: {} },
      ],
      wires: [
        { id: '1', a: { part: 'V', pin: 'p' }, b: { part: 'R1', pin: 'a' }, pts: [] },
        { id: '2', a: { part: 'R1', pin: 'b' }, b: { part: 'C1', pin: 'a' }, pts: [] },
        { id: '3', a: { part: 'C1', pin: 'b' }, b: { part: 'G', pin: 'p' }, pts: [] },
        { id: '4', a: { part: 'V', pin: 'p' }, b: { part: 'R2', pin: 'a' }, pts: [] },
        { id: '5', a: { part: 'R2', pin: 'b' }, b: { part: 'D1', pin: 'a' }, pts: [] },
        { id: '6', a: { part: 'D1', pin: 'k' }, b: { part: 'G', pin: 'p' }, pts: [] },
      ],
    };
    const e = new Engine(design);
    run(e, 0.01); // one time constant
    expect(e.voltage('C1', 'a')).toBeGreaterThan(5 * 0.6);
    expect(e.voltage('C1', 'a')).toBeLessThan(5 * 0.66);
    expect(e.unstable).toBe(false);
    expect(e.voltage('D1', 'a')).toBeCloseTo(1.8, 1);
    expect(ledCurrent(e, 'D1')).toBeCloseTo(0.01, 3);
  });
});

describe('transistors', () => {
  const P = (id: string, type: string, params = {}) => ({ id, type, x: 0, y: 0, rot: 0 as const, params });
  let n = 0;
  const W = (a: string, b: string) => {
    const [ap, an] = a.split('.');
    const [bp, bn] = b.split('.');
    return { id: `t${++n}`, a: { part: ap, pin: an }, b: { part: bp, pin: bn }, pts: [] };
  };
  /** A 5 V rail, a 220 Ω + red LED load, and a control source `Vc` of `control` volts. */
  const rig = (control: number, parts: any[], wires: any[]): Design =>
    normalizeDesign({
      parts: [
        P('V', 'vcc', { v: 5 }),
        P('Vc', 'vcc', { v: control }),
        P('G', 'gnd'),
        P('R', 'resistor', { r: 220 }),
        P('D', 'led', { color: 'red' }),
        ...parts,
      ],
      wires: [W('R.b', 'D.a'), ...wires],
    });
  const settle = (design: Design) => {
    const e = new Engine(design);
    run(e, 0.002);
    expect(e.unstable).toBe(false);
    ledCurrent(e, 'D');
    run(e, 0.002);
    return e;
  };

  it('NPN low-side switch saturates when driven and blocks when not', () => {
    const lowSide = (control: number) =>
      rig(control, [P('Rb', 'resistor', { r: 10000 }), P('Q', 'npn')], [
        W('V.p', 'R.a'), W('D.k', 'Q.C'), W('Q.E', 'G.p'), W('Vc.p', 'Rb.a'), W('Rb.b', 'Q.B'),
      ]);
    const on = settle(lowSide(5));
    expect(on.voltage('Q', 'B')).toBeGreaterThan(0.6);
    expect(on.voltage('Q', 'B')).toBeLessThan(0.8);
    expect(on.voltage('Q', 'C')).toBeLessThan(0.25);
    expect(ledCurrent(on, 'D')).toBeCloseTo(0.0138, 2);
    const off = settle(lowSide(0));
    expect(ledCurrent(off, 'D')).toBeLessThan(1e-6);
    expect(off.voltage('Q', 'C')).toBeGreaterThan(3);
  });

  it('NPN in its active region multiplies base current by hFE', () => {
    // 1 MΩ from 5 V gives about 4.4 µA of base current; a 100 Ω collector load keeps it out of saturation.
    const e = settle(
      normalizeDesign({
        parts: [P('V', 'vcc', { v: 5 }), P('G', 'gnd'), P('Rb', 'resistor', { r: 1e6 }), P('Rc', 'resistor', { r: 100 }), P('Q', 'npn', { beta: 100 }), P('D', 'led')],
        wires: [W('V.p', 'Rb.a'), W('Rb.b', 'Q.B'), W('V.p', 'Rc.a'), W('Rc.b', 'Q.C'), W('Q.E', 'G.p')],
      }),
    );
    const ib = (5 - e.voltage('Q', 'B')) / 1e6;
    const ic = (5 - e.voltage('Q', 'C')) / 100;
    expect(ic / ib).toBeGreaterThan(95);
    expect(ic / ib).toBeLessThan(105);
  });

  it('PNP high-side switch conducts when its base is pulled low', () => {
    const highSide = (control: number) =>
      rig(control, [P('Rb', 'resistor', { r: 10000 }), P('Q', 'pnp')], [
        W('V.p', 'Q.E'), W('Q.C', 'R.a'), W('D.k', 'G.p'), W('Vc.p', 'Rb.a'), W('Rb.b', 'Q.B'),
      ]);
    const on = settle(highSide(0));
    expect(on.voltage('Q', 'C')).toBeGreaterThan(4.75);
    expect(ledCurrent(on, 'D')).toBeCloseTo(0.0138, 2);
    expect(ledCurrent(settle(highSide(5)), 'D')).toBeLessThan(1e-6);
  });

  it('N-MOSFET low-side switch follows its gate threshold', () => {
    const lowSide = (control: number) =>
      rig(control, [P('M', 'nmos')], [W('V.p', 'R.a'), W('D.k', 'M.D'), W('M.S', 'G.p'), W('Vc.p', 'M.G')]);
    const on = settle(lowSide(5));
    expect(on.voltage('M', 'D')).toBeLessThan(0.02);
    expect(ledCurrent(on, 'D')).toBeCloseTo(0.0145, 2);
    expect(ledCurrent(settle(lowSide(1.5)), 'D')).toBeLessThan(1e-6);
  });

  it('P-MOSFET high-side switch conducts with its gate low', () => {
    const highSide = (control: number) =>
      rig(control, [P('M', 'pmos')], [W('V.p', 'M.S'), W('M.D', 'R.a'), W('D.k', 'G.p'), W('Vc.p', 'M.G')]);
    expect(ledCurrent(settle(highSide(0)), 'D')).toBeCloseTo(0.0145, 2);
    expect(ledCurrent(settle(highSide(5)), 'D')).toBeLessThan(1e-6);
  });

  it('N-MOSFET body diode conducts when the drain is below the source', () => {
    // Gate off, drain grounded, source fed from 5 V through the load: current flows through the body diode.
    const e = settle(
      rig(0, [P('M', 'nmos')], [W('V.p', 'R.a'), W('D.k', 'M.S'), W('M.D', 'G.p'), W('Vc.p', 'M.G')]),
    );
    expect(ledCurrent(e, 'D')).toBeGreaterThan(0.008);
    expect(e.voltage('M', 'S')).toBeGreaterThan(0.5);
    expect(e.voltage('M', 'S')).toBeLessThan(0.9);
  });

  it('example: one pin switches an NPN and a MOSFET load', () => {
    const e = new Engine(loadExample('transistors'));
    run(e, 0.2);
    ledCurrent(e, 'D1');
    ledCurrent(e, 'D2');
    run(e, 0.05);
    expect(ledCurrent(e, 'D1')).toBeGreaterThan(0.01);
    expect(ledCurrent(e, 'D2')).toBeGreaterThan(0.01);
    run(e, 0.5);
    ledCurrent(e, 'D1');
    ledCurrent(e, 'D2');
    run(e, 0.05);
    expect(ledCurrent(e, 'D1')).toBeLessThan(1e-6);
    expect(ledCurrent(e, 'D2')).toBeLessThan(1e-6);
    expect(e.unstable).toBe(false);
  });
});

describe('probe measurements', () => {
  it('reports a steady average, frequency and duty cycle for PWM instead of the instantaneous level', () => {
    const e = new Engine(loadExample('fade'));
    run(e, 0.3);
    // Pot at 35% from the 5 V end: analogWrite(6, 665 / 4 = 166) is 65% duty at Timer0's 976.6 Hz.
    const pwm = e.view('TP1') as { mean: number; frequency: number; duty: number; min: number; max: number };
    expect(pwm.frequency).toBeCloseTo(976.6, 0);
    expect(pwm.duty).toBeCloseTo(167 / 256, 2);
    expect(pwm.min).toBeLessThan(0.1);
    expect(pwm.max).toBeGreaterThan(4.5);
    expect(pwm.mean).toBeCloseTo(pwm.max * pwm.duty, 1);
    // The filtered node is not switching, so it reports a plain voltage.
    const filtered = e.view('TP2') as { frequency: number | null; value: number };
    expect(filtered.frequency).toBeNull();
    expect(filtered.value).toBeGreaterThan(2.9);
  });
});

describe('power', () => {
  it('measures what each part dissipates and what the supply delivers', () => {
    const design: Design = {
      parts: [
        { id: 'V', type: 'vcc', x: 0, y: 0, rot: 0, params: { v: 9 } },
        { id: 'R1', type: 'resistor', x: 0, y: 0, rot: 0, params: { r: 2000 } },
        { id: 'R2', type: 'resistor', x: 0, y: 0, rot: 0, params: { r: 1000 } },
        { id: 'G', type: 'gnd', x: 0, y: 0, rot: 0, params: {} },
      ],
      wires: [
        { id: '1', a: { part: 'V', pin: 'p' }, b: { part: 'R1', pin: 'a' }, pts: [] },
        { id: '2', a: { part: 'R1', pin: 'b' }, b: { part: 'R2', pin: 'a' }, pts: [] },
        { id: '3', a: { part: 'R2', pin: 'b' }, b: { part: 'G', pin: 'p' }, pts: [] },
      ],
    };
    const e = new Engine(design);
    expect(e.power).toBeNull();
    run(e, 0.5);
    const p = e.power!;
    expect(p.parts.get('R1')).toBeCloseTo(0.018, 5);
    expect(p.parts.get('R2')).toBeCloseTo(0.009, 5);
    expect(p.parts.get('V')).toBeCloseTo(-0.027, 5);
    expect(p.total).toBeCloseTo(0.027, 5);
    expect(p.energy).toBeCloseTo(0.027 * 0.4, 4); // two complete 0.2 s windows
  });

  it('accounts for every milliwatt in a firmware-driven circuit, averaging over PWM', () => {
    const e = new Engine(loadExample('fade'));
    run(e, 0.65);
    const p = e.power!;
    let consumed = 0;
    for (const w of p.parts.values()) if (w > 0) consumed += w;
    expect(consumed).toBeCloseTo(p.total, 4);
    expect(p.parts.get('U1')).toBeGreaterThan(0.06); // the chip itself: 12 mA at 5 V
    expect(p.parts.get('U1')).toBeLessThan(0.09);
    expect(p.parts.get('D1')).toBeGreaterThan(0.005);
    expect(p.total).toBeLessThan(0.2);
  });

  it('nets a capacitor to zero once it is charged', () => {
    const P = (id: string, type: string, params = {}) => ({ id, type, x: 0, y: 0, rot: 0 as const, params });
    const W = (id: string, a: string, b: string) => ({ id, a: { part: a.split('.')[0], pin: a.split('.')[1] }, b: { part: b.split('.')[0], pin: b.split('.')[1] }, pts: [] });
    const e = new Engine(
      normalizeDesign({
        parts: [P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 1000 }), P('C', 'capacitor', { c: 2e-5 }), P('G', 'gnd')],
        wires: [W('a', 'V.p', 'R.a'), W('b', 'R.b', 'C.a'), W('c', 'C.b', 'G.p')],
      }),
    );
    run(e, 0.25);
    // The first window holds the charging: ½CV² stored, the same again lost in the resistor.
    // (Within 2 %: the solver's time stepping slightly overstates energy in fast transients.)
    const stored = 0.5 * 2e-5 * 25;
    expect(e.power!.parts.get('C')! * 0.2 / stored).toBeCloseTo(1, 1);
    expect(e.power!.parts.get('R')! * 0.2 / stored).toBeCloseTo(1, 1);
    expect(-e.power!.parts.get('V')! * 0.2 / stored).toBeCloseTo(2, 1);
    run(e, 0.2);
    expect(Math.abs(e.power!.parts.get('C')!)).toBeLessThan(1e-6);
  });
});

/** A level that counts as "pulled up to `v`". */
const vinNear = (v: number) => v - 0.1;

describe('basic parts', () => {
  const P = (id: string, type: string, params = {}) => ({ id, type, x: 0, y: 0, rot: 0 as const, params });
  let n = 0;
  const W = (a: string, b: string) => {
    const [ap, an] = a.split('.');
    const [bp, bn] = b.split('.');
    return { id: `b${++n}`, a: { part: ap, pin: an }, b: { part: bp, pin: bn }, pts: [] };
  };
  const build = (parts: any[], wires: any[]) => new Engine(normalizeDesign({ parts: [P('G', 'gnd'), ...parts], wires }));
  const settled = (e: Engine, seconds = 0.05) => {
    run(e, seconds);
    expect(e.unstable).toBe(false);
    return e;
  };

  it('diode: forward drop by type, and blocks in reverse', () => {
    const drop = (kind: string) => {
      const e = settled(build([P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 430 }), P('D', 'diode', { kind })], [W('V.p', 'R.a'), W('R.b', 'D.a'), W('D.k', 'G.p')]));
      return e.voltage('D', 'a');
    };
    expect(drop('rectifier')).toBeCloseTo(0.65, 1);
    expect(drop('schottky')).toBeCloseTo(0.3, 1);
    const reverse = settled(build([P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 430 }), P('D', 'diode', { kind: 'rectifier' })], [W('V.p', 'R.a'), W('R.b', 'D.k'), W('D.a', 'G.p')]));
    expect(reverse.voltage('D', 'k')).toBeGreaterThan(4.99);
  });

  it('changeover and DIP switches connect what their position says', () => {
    const divider = (sw: any, wires: any[]) => settled(build([P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 1000 }), sw], wires));
    const spdt = (to: string) => divider(P('S', 'spdt', { to }), [W('V.p', 'S.A'), W('G.p', 'S.B'), W('S.COM', 'R.a')]).voltage('R', 'a');
    expect(spdt('A')).toBeCloseTo(5, 2);
    expect(spdt('B')).toBeCloseTo(0, 2);
    const dip = (on: number) => divider(P('S', 'dip4', { on }), [W('V.p', 'S.a3'), W('S.b3', 'R.a'), W('R.b', 'G.p')]).voltage('R', 'a');
    expect(dip(0b0100)).toBeCloseTo(5, 2);
    expect(dip(0b1011)).toBeCloseTo(0, 2);
  });

  it('photoresistor and thermistor follow their sliders', () => {
    // Sensor to 5 V, 10 k to ground.
    const tap = (type: string, params: object) =>
      settled(build([P('V', 'vcc', { v: 5 }), P('S', type, params), P('R', 'resistor', { r: 10000 })], [W('V.p', 'S.a'), W('S.b', 'R.a'), W('R.b', 'G.p')])).voltage('R', 'a');
    expect(tap('ldr', { light: 0 })).toBeLessThan(0.06); // 1 MΩ in the dark
    expect(tap('ldr', { light: 1 })).toBeGreaterThan(4.7);
    expect(tap('ntc', { r: 10000, beta: 3950, temp: 25 })).toBeCloseTo(2.5, 2);
    // 10 k B3950 is about 3.6 k at 50 °C and 32.6 k at 0 °C.
    expect(tap('ntc', { r: 10000, beta: 3950, temp: 50 })).toBeCloseTo(5 * (10 / 13.59), 1);
    expect(tap('ntc', { r: 10000, beta: 3950, temp: 0 })).toBeCloseTo(5 * (10 / 43.6), 1);
  });

  it('battery: voltage follows type and state of charge, and sags under load', () => {
    const cell = (params: object, load: number) =>
      settled(build([P('B', 'battery', { r: 0.05, capacity: 2600, charge: 1, ...params }), P('R', 'resistor', { r: load })], [W('B.+', 'R.a'), W('R.b', 'G.p'), W('B.-', 'G.p')]));
    expect(cell({ kind: 'Li-ion', v: 3.7 }, 1e6).voltage('R', 'a')).toBeCloseTo(4.2, 2);
    expect(cell({ kind: 'Li-ion', v: 3.7, charge: 0.5 }, 1e6).voltage('R', 'a')).toBeCloseTo(3.7, 2);
    expect(cell({ kind: 'Li-ion', v: 3.7, charge: 0 }, 1e6).voltage('R', 'a')).toBeCloseTo(3.0, 2);
    expect(cell({ kind: 'Li-ion', v: 7.4, charge: 0.5 }, 1e6).voltage('R', 'a')).toBeCloseTo(7.4, 2); // any voltage
    expect(cell({ kind: 'alkaline', v: 9 }, 1e6).voltage('R', 'a')).toBeCloseTo(9.63, 2);
    expect(cell({ kind: 'ideal', v: 5, charge: 0.1 }, 1e6).voltage('R', 'a')).toBeCloseTo(5, 3);
    // A coin cell's 15 ohms matter: 3.21 V open, 100 ohm load.
    const coin = cell({ kind: 'lithium coin', v: 3, r: 15 }, 100);
    expect(coin.voltage('R', 'a')).toBeCloseTo((3.21 * 100) / 115, 2);
    expect((coin.view('B') as { amps: number }).amps).toBeCloseTo(3.21 / 115, 3);
  });

  it('battery: runs down under load at the time-lapse rate, and its voltage sags with it', () => {
    // 100 mAh into about 0.1 A lasts an hour: one simulated second at "1 s = 1 hour".
    const e = build([P('B', 'battery', { kind: 'alkaline', v: 1.5, r: 0.15, capacity: 100, charge: 1, speed: '1 s = 1 hour' }), P('R', 'resistor', { r: 15 })], [W('B.+', 'R.a'), W('R.b', 'G.p'), W('B.-', 'G.p')]);
    run(e, 0.01);
    const fresh = e.voltage('R', 'a');
    run(e, 0.49);
    const level = (e.view('B') as { level: number }).level;
    expect(level).toBeGreaterThan(0.45);
    expect(level).toBeLessThan(0.62);
    expect(e.voltage('R', 'a')).toBeLessThan(fresh - 0.2);
    // In real time nothing visible happens in half a second.
    const slow = build([P('B', 'battery', { kind: 'alkaline', v: 1.5, r: 0.15, capacity: 100, charge: 1, speed: 'real time' }), P('R', 'resistor', { r: 15 })], [W('B.+', 'R.a'), W('R.b', 'G.p'), W('B.-', 'G.p')]);
    run(slow, 0.5);
    expect((slow.view('B') as { level: number }).level).toBeGreaterThan(0.999);
  });

  it('TP4056: constant current, trickle, finish, and nothing flowing back without input', () => {
    // 5 V in, a Li-ion cell on the output, and 10 k pull-ups on the two status pins.
    const charger = (cell: object, vin = 5, current = 1) => {
      const e = settled(
        build(
          [P('V', 'vcc', { v: vin }), P('C', 'tp4056', { current }), P('B', 'battery', { kind: 'Li-ion', v: 3.7, r: 0.05, capacity: 2600, charge: 0.5, ...cell }), P('R1', 'resistor', { r: 10000 }), P('R2', 'resistor', { r: 10000 })],
          [W('V.p', 'C.IN+'), W('C.IN-', 'G.p'), W('C.B+', 'B.+'), W('C.B-', 'B.-'), W('V.p', 'R1.a'), W('R1.b', 'C.CHRG'), W('V.p', 'R2.a'), W('R2.b', 'C.STDBY')],
        ),
        0.2,
      );
      e.view('B');
      run(e, 0.05);
      return { amps: -(e.view('B') as { amps: number }).amps, stage: (e.view('C') as { stage: string }).stage, chrg: e.voltage('C', 'CHRG'), stdby: e.voltage('C', 'STDBY'), vbat: e.voltage('B', '+') };
    };
    const cc = charger({ charge: 0.5 });
    expect(cc.amps).toBeCloseTo(1, 2);
    expect(cc.stage).toBe('charging');
    expect(cc.chrg).toBeLessThan(0.1); // pulled low
    expect(cc.stdby).toBeGreaterThan(vinNear(5));
    expect(charger({ charge: 0.5 }, 5, 0.3).amps).toBeCloseTo(0.3, 2); // programmable
    const deep = charger({ v: 3.4, charge: 0 }); // 2.75 V: deeply discharged
    expect(deep.stage).toBe('trickle');
    expect(deep.amps).toBeCloseTo(0.1, 2);
    const full = charger({ charge: 1 }); // 4.2 V already
    expect(full.stage).toBe('full');
    expect(full.amps).toBeLessThan(0.001);
    expect(full.stdby).toBeLessThan(0.1);
    expect(full.chrg).toBeGreaterThan(vinNear(5));
    expect(full.vbat).toBeLessThan(4.21); // never above 4.2 V
    const unplugged = charger({ charge: 0.5 }, 0);
    expect(unplugged.stage).toBe('no input');
    expect(Math.abs(unplugged.amps)).toBeLessThan(0.00002);
  });

  it('TP4056: comes to rest with nothing connected to B+', () => {
    const e = build([P('V', 'vcc', { v: 5 }), P('C', 'tp4056', { current: 1 }), P('T', 'probe', { label: 'b', color: 0 })], [W('V.p', 'C.IN+'), W('C.IN-', 'G.p'), W('T.p', 'C.B+')]);
    settled(e, 0.05);
    expect((e.view('C') as { stage: string }).stage).toBe('no battery');
    // One sample per step, and only a few more while it finds out; it used to re-solve 64 times a step.
    expect(e.traces.get('T')!.t.length).toBeLessThan(120);
  });

  it('TP4056 and battery: charging ends at a small current, and a full cell stops taking charge', () => {
    const charge = (cell: object, current: number, seconds: number) => {
      const e = build(
        [P('V', 'vcc', { v: 5 }), P('C', 'tp4056', { current }), P('B', 'battery', { kind: 'Li-ion', v: 3.7, r: 0.05, capacity: 20, charge: 0.9, speed: '1 s = 1 hour', ...cell })],
        [W('V.p', 'C.IN+'), W('C.IN-', 'G.p'), W('C.B+', 'B.+'), W('C.B-', 'B.-'), W('B.-', 'G.p')],
      );
      settled(e, seconds);
      return { stage: (e.view('C') as { stage: string }).stage, amps: (e.view('C') as { amps: number }).amps, level: (e.view('B') as { level: number }).level, vbat: e.voltage('B', '+') };
    };
    const slow = charge({}, 0.04, 3); // a 20 mAh cell at 40 mA: ends at 4 mA
    expect(slow.stage).toBe('full');
    expect(slow.level).toBeGreaterThan(0.99);
    // The wrong chemistry on a Li-ion charger is pushed to 4.2 V, well past full, and then left alone.
    const wrong = charge({ kind: 'LiFePO4', v: 3.2 }, 0.5, 1);
    expect(wrong.stage).toBe('full');
    expect(wrong.amps).toBeLessThan(0.05);
    expect(wrong.level).toBe(1);
  });

  it('battery: collapses once it is flat instead of supplying its last voltage for ever', () => {
    const e = build([P('B', 'battery', { kind: 'alkaline', v: 1.5, r: 0.15, capacity: 10, charge: 0.05, speed: '1 s = 1 hour' }), P('R', 'resistor', { r: 15 })], [W('B.+', 'R.a'), W('R.b', 'G.p'), W('B.-', 'G.p')]);
    settled(e, 0.01);
    expect(e.voltage('B', '+')).toBeGreaterThan(0.8);
    settled(e, 2);
    expect((e.view('B') as { level: number }).level).toBe(0);
    expect(e.voltage('B', '+')).toBeLessThan(0.05);
  });

  it('diode: changing its type while it is reverse biased keeps the solution finite', () => {
    const design = (kind: string) =>
      normalizeDesign({ parts: [P('G', 'gnd'), P('V', 'vcc', { v: 30 }), P('R', 'resistor', { r: 1000 }), P('D', 'diode', { kind, vz: 5.1 })], wires: [W('V.p', 'R.a'), W('R.b', 'D.k'), W('D.a', 'G.p')] });
    const e = new Engine(design('rectifier'));
    settled(e, 0.01);
    expect(e.voltage('D', 'k')).toBeCloseTo(30, 1);
    e.load(design('zener'));
    settled(e, 0.01);
    expect(e.voltage('D', 'k')).toBeCloseTo(5.1, 0);
    e.load(design('schottky'));
    settled(e, 0.01);
    expect(e.voltage('D', 'k')).toBeCloseTo(30, 1);
  });

  it('a mistyped pin or a model that throws pauses the simulation and names the part', () => {
    registerComponent({
      type: 'test/broken',
      name: 'Broken',
      category: 'Test',
      hint: '',
      prefix: 'X',
      pins: [{ id: 'a', x: 0, y: 0 }],
      box: { x: -5, y: -5, w: 10, h: 10 },
      defaults: {},
      params: [],
      Symbol: () => null,
      createDevice: ({ node }) => ({ stamp: (c) => c.G(node('a'), node('b'), 1) }),
    });
    const e = build([P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 1000 }), P('X1', 'test/broken')], [W('V.p', 'R.a'), W('R.b', 'G.p'), W('X1.a', 'V.p')]);
    expect(e.fault?.part).toBe('X1');
    expect(e.fault?.message).toContain('no pin "b"');
    run(e, 0.01);
    expect(e.time).toBe(0); // paused, not crashed
    // Removing the part clears it.
    e.load(normalizeDesign({ parts: [P('G', 'gnd'), P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 1000 })], wires: [W('V.p', 'R.a'), W('R.b', 'G.p')] }));
    expect(e.fault).toBeNull();
    run(e, 0.01);
    expect(e.time).toBeGreaterThan(0.009);
  });

  it('two microcontrollers on one sheet keep the same time', () => {
    // A blinking chip beside one whose PWM pin toggles a thousand times as often; the order they are listed in must not matter.
    const blinker = loadExample('blink').parts.find((p) => p.id === 'U1')!;
    const fader = { ...loadExample('fade').parts.find((p) => p.id === 'U1')!, id: 'U2' };
    const edges = (chips: any[]) => {
      const e = build(
        [P('V', 'vcc', { v: 5 }), ...chips, P('RV', 'pot', { r: 10000, pos: 0.5 }), P('R2', 'resistor', { r: 220 }), P('D2', 'led', { color: 'red' })],
        [W('V.p', 'U1.VCC'), W('G.p', 'U1.GND'), W('V.p', 'U2.VCC'), W('G.p', 'U2.GND'), W('V.p', 'RV.a'), W('RV.b', 'G.p'), W('RV.w', 'U2.PC0'), W('U2.PB1', 'R2.a'), W('R2.b', 'D2.a'), W('D2.k', 'G.p')],
      );
      let last = e.voltage('U1', 'PB5') > 2.5;
      const times: number[] = [];
      while (e.time < 1.7 && times.length < 4) {
        run(e, 0.001);
        const now = e.voltage('U1', 'PB5') > 2.5;
        if (now !== last) times.push(e.time);
        last = now;
      }
      return times;
    };
    for (const order of [[blinker, fader], [fader, blinker]]) {
      const [, off, on, offAgain] = edges(order);
      expect(off).toBeCloseTo(0.5, 2);
      expect(on).toBeCloseTo(1.0, 2);
      expect(offAgain).toBeCloseTo(1.5, 2);
    }
  }, 60_000);

  it('solar panel: open-circuit voltage, short-circuit current and a power peak in between', () => {
    const panel = (light: number, load: number) => {
      const e = settled(build([P('S', 'solar', { voc: 6, isc: 0.5, light }), P('R', 'resistor', { r: load })], [W('S.+', 'R.a'), W('R.b', 'G.p'), W('S.-', 'G.p')]));
      const v = e.voltage('R', 'a');
      return { v, i: v / load, w: (v * v) / load };
    };
    expect(panel(1, 1e6).v).toBeCloseTo(6, 1);
    expect(panel(1, 0.01).i).toBeCloseTo(0.5, 2);
    expect(panel(0.4, 0.01).i).toBeCloseTo(0.2, 2); // current follows the light
    expect(panel(0.1, 1e6).v).toBeGreaterThan(5); // voltage barely does
    expect(panel(0.1, 1e6).v).toBeLessThan(5.6);
    expect(panel(0, 1e6).v).toBeCloseTo(0, 3);
    // 6 V x 0.5 A would be 3 W; a real panel delivers about three quarters of that at its best load.
    const best = Math.max(...[6, 8, 10, 11, 12, 14, 18].map((load) => panel(1, load).w));
    expect(best).toBeGreaterThan(2.1);
    expect(best).toBeLessThan(2.6);
  });

  it('zener: clamps a higher supply to its rated voltage', () => {
    const clamp = (vin: number, vz: number) =>
      settled(build([P('V', 'vcc', { v: vin }), P('R', 'resistor', { r: 470 }), P('D', 'diode', { kind: 'zener', vz })], [W('V.p', 'R.a'), W('R.b', 'D.k'), W('D.a', 'G.p')])).voltage('D', 'k');
    expect(clamp(12, 5.1)).toBeCloseTo(5.1, 1);
    expect(clamp(24, 5.1)).toBeCloseTo(5.15, 1);
    expect(clamp(12, 3.3)).toBeCloseTo(3.3, 1);
    expect(clamp(3, 5.1)).toBeCloseTo(3, 2); // below the rating it does nothing
  });

  it('inductor: current rises along an L/R curve to V/R', () => {
    // 100 mH with 100 ohms in total: time constant 1 ms.
    const e = build([P('V', 'vcc', { v: 5 }), P('R', 'resistor', { r: 99 }), P('L', 'inductor', { l: 0.1, r: 1 }), P('A', 'ammeter')], [W('V.p', 'R.a'), W('R.b', 'L.a'), W('L.b', 'A.a'), W('A.b', 'G.p')]);
    run(e, 0.001);
    const early = (5 - e.voltage('R', 'b')) / 99;
    expect(early).toBeGreaterThan(0.05 * 0.55);
    expect(early).toBeLessThan(0.05 * 0.72);
    settled(e, 0.3);
    expect((e.view('A') as { current: number }).current).toBeCloseTo(0.05, 3);
  });

  it('net labels join parts without a wire, and only when the names match', () => {
    const e = settled(
      build(
        [P('V', 'vcc', { v: 5 }), P('N1', 'netlabel', { name: 'RAIL' }), P('N2', 'netlabel', { name: 'RAIL' }), P('N3', 'netlabel', { name: 'OTHER' }), P('N4', 'netlabel', { name: '' }), P('N5', 'netlabel', { name: '' }), P('R1', 'resistor', { r: 1000 }), P('R2', 'resistor', { r: 1000 }), P('R3', 'resistor', { r: 1000 })],
        [W('V.p', 'N1.p'), W('N2.p', 'R1.a'), W('R1.b', 'G.p'), W('N3.p', 'R2.a'), W('R2.b', 'G.p'), W('V.p', 'N4.p'), W('N5.p', 'R3.a'), W('R3.b', 'G.p')],
      ),
    );
    expect(e.voltage('R1', 'a')).toBeCloseTo(5, 2);
    expect(e.voltage('R2', 'a')).toBeCloseTo(0, 3);
    expect(e.voltage('R3', 'a')).toBeCloseTo(0, 3); // unnamed labels connect nothing
  });

  it('ammeter: reads the series current with its sign', () => {
    const e = settled(build([P('V', 'vcc', { v: 5 }), P('A', 'ammeter'), P('B', 'ammeter'), P('R', 'resistor', { r: 250 })], [W('V.p', 'A.a'), W('A.b', 'R.a'), W('R.b', 'B.b'), W('B.a', 'G.p')]), 0.25);
    expect((e.view('A') as { current: number }).current).toBeCloseTo(0.02, 4);
    expect((e.view('B') as { current: number }).current).toBeCloseTo(-0.02, 4);
    expect(e.voltage('R', 'a')).toBeGreaterThan(4.999);
  });

  const relayRig = (coilVolts: number, type = 'relay') => {
    const s = type === 'relay' ? [''] : ['1', '2'];
    const parts = [P('Vc', 'vcc', { v: coilVolts }), P('V', 'vcc', { v: 12 }), P('K', type, { v: 5, r: 70 })];
    const wires = [W('Vc.p', 'K.A1'), W('K.A2', 'G.p')];
    for (const x of s) {
      parts.push(P(`Ro${x}`, 'resistor', { r: 1000 }), P(`Rc${x}`, 'resistor', { r: 1000 }));
      wires.push(W('V.p', `K.COM${x}`), W(`K.NO${x}`, `Ro${x}.a`), W(`Ro${x}.b`, 'G.p'), W(`K.NC${x}`, `Rc${x}.a`), W(`Rc${x}.b`, 'G.p'));
    }
    return settled(build(parts, wires));
  };

  it('relay: contacts change over when the coil has enough voltage', () => {
    const off = relayRig(0);
    expect(off.voltage('K', 'NC')).toBeCloseTo(12, 1);
    expect(off.voltage('K', 'NO')).toBeCloseTo(0, 2);
    const on = relayRig(5);
    expect(on.voltage('K', 'NO')).toBeCloseTo(12, 1);
    expect(on.voltage('K', 'NC')).toBeCloseTo(0, 2);
    expect((on.view('K') as { on: boolean }).on).toBe(true);
    expect(relayRig(2.5).voltage('K', 'NO')).toBeCloseTo(0, 2); // half the rated voltage is not enough
    expect(relayRig(-5).voltage('K', 'NO')).toBeCloseTo(12, 1); // coil polarity does not matter
    const two = relayRig(5, 'relay-dpdt');
    expect(two.voltage('K', 'NO1')).toBeCloseTo(12, 1);
    expect(two.voltage('K', 'NO2')).toBeCloseTo(12, 1);
    expect(two.voltage('K', 'NC2')).toBeCloseTo(0, 2);
  });

  it('relay: holds on until the coil current has nearly gone (hysteresis)', () => {
    // 5 V relay pulls in above 3.5 V and lets go below 1.5 V; 2.5 V sits between the two.
    const design = normalizeDesign({
      parts: [P('G', 'gnd'), P('Vc', 'vcc', { v: 5 }), P('V', 'vcc', { v: 12 }), P('K', 'relay', { v: 5, r: 70 }), P('R', 'resistor', { r: 1000 })],
      wires: [W('Vc.p', 'K.A1'), W('K.A2', 'G.p'), W('V.p', 'K.COM'), W('K.NO', 'R.a'), W('R.b', 'G.p')],
    });
    const e = new Engine(design);
    run(e, 0.05);
    design.parts.find((p) => p.id === 'Vc')!.params.v = 2.5;
    e.load(design);
    run(e, 0.05);
    expect(e.voltage('K', 'NO')).toBeCloseTo(12, 1);
    design.parts.find((p) => p.id === 'Vc')!.params.v = 1;
    e.load(design);
    run(e, 0.05);
    expect(e.voltage('K', 'NO')).toBeCloseTo(0, 2);
  });

  it('motor: reaches its rated speed, draws stall current at the start, reverses with polarity', () => {
    const rig = (v: number, flip = false) => build([P('V', 'vcc', { v }), P('M', 'motor', { v: 6, rpm: 6000, stall: 0.8 }), P('A', 'ammeter')], flip ? [W('V.p', 'A.a'), W('A.b', 'M.b'), W('M.a', 'G.p')] : [W('V.p', 'A.a'), W('A.b', 'M.a'), W('M.b', 'G.p')]);
    const rpm = (e: Engine) => (e.view('M') as { rpm: number }).rpm;
    const e = rig(6);
    run(e, 0.002);
    expect(rpm(e)).toBeLessThan(600);
    settled(e, 1.5);
    expect(rpm(e)).toBeCloseTo(6000, -2);
    const noLoad = (e.view('A') as { current: number }).current; // about 8 % of stall, plus a little damping loss
    expect(noLoad).toBeGreaterThan(0.06);
    expect(noLoad).toBeLessThan(0.08);
    expect(rpm(settled(rig(3), 1.5))).toBeCloseTo(3000, -2);
    expect(rpm(settled(rig(6, true), 1.5))).toBeCloseTo(-6000, -2);
  });

  it('motor: starting current climbs to the stall current', () => {
    const e = build([P('V', 'vcc', { v: 6 }), P('R', 'resistor', { r: 0.1 }), P('M', 'motor', { v: 6, rpm: 6000, stall: 0.8 })], [W('V.p', 'R.a'), W('R.b', 'M.a'), W('M.b', 'G.p')]);
    run(e, 0.0005);
    expect((6 - e.voltage('R', 'b')) / 0.1).toBeLessThan(0.45); // the winding's inductance holds it back at first
    run(e, 0.004);
    expect((6 - e.voltage('R', 'b')) / 0.1).toBeGreaterThan(0.7);
  });

  it('RGB LED: each colour lights on its own pin, for either common', () => {
    const lit = (common: string, drive: number[]) => {
      const parts = [P('V', 'vcc', { v: 5 }), P('D', 'rgbled', { common })];
      const wires = [W('D.COM', common === 'anode' ? 'V.p' : 'G.p')];
      ['R', 'G', 'B'].forEach((pin, i) => {
        parts.push(P(`R${pin}`, 'resistor', { r: 220 }));
        const active = common === 'anode' ? 'G.p' : 'V.p';
        const idle = common === 'anode' ? 'V.p' : 'G.p';
        wires.push(W(drive[i] ? active : idle, `R${pin}.a`), W(`R${pin}.b`, `D.${pin}`));
      });
      const e = build(parts, wires);
      run(e, 0.01);
      e.view('D');
      run(e, 0.01);
      return (e.view('D') as { currents: number[] }).currents.map((i) => (i > 0.003 ? 1 : 0)).join('');
    };
    expect(lit('cathode', [1, 0, 0])).toBe('100');
    expect(lit('cathode', [0, 1, 1])).toBe('011');
    expect(lit('anode', [1, 0, 1])).toBe('101');
  });
});

describe('new examples', () => {
  it('relay: the firmware switches the 12 V lamps through transistor and relay, with no spike past the diode', () => {
    const e = new Engine(loadExample('relay'));
    const lamps = () => {
      ledCurrent(e, 'D2');
      ledCurrent(e, 'D3');
      run(e, 0.05);
      return [ledCurrent(e, 'D2') > 0.005, ledCurrent(e, 'D3') > 0.005];
    };
    run(e, 0.3);
    expect(lamps()).toEqual([true, false]);
    expect((e.view('A1') as { current: number }).current).toBeCloseTo(0.07, 2);
    // Step through the turn-off: the diode holds the collector within a volt of the supply.
    let peak = 0;
    for (let i = 0; i < 1800; i++) {
      run(e, 0.0005);
      peak = Math.max(peak, e.voltage('Q1', 'C'));
    }
    expect(peak).toBeLessThan(6);
    expect(peak).toBeGreaterThan(5);
    expect(lamps()).toEqual([false, true]);
    expect(e.unstable).toBe(false);
  });

  it('relay without the diode: the coil kicks the collector far above the supply', () => {
    const design = loadExample('relay');
    design.parts = design.parts.filter((p) => p.id !== 'D1');
    design.wires = design.wires.filter((w) => w.a.part !== 'D1' && w.b.part !== 'D1');
    // The spike is over in microseconds, so catch it with a probe on the collector.
    design.parts.push({ id: 'TP', type: 'probe', x: 0, y: 0, rot: 0, params: { label: 'collector', color: 0 } });
    design.wires.push({ id: 'tp', a: { part: 'TP', pin: 'p' }, b: { part: 'Q1', pin: 'C' }, pts: [] });
    const e = new Engine(normalizeDesign(design));
    run(e, 1.2);
    const peak = Math.max(...e.traces.get('TP')!.v);
    expect(peak).toBeGreaterThan(100);
    expect(peak).toBeLessThan(1000);
    run(e, 1.1);
    ledCurrent(e, 'D2');
    run(e, 0.05);
    expect(ledCurrent(e, 'D2')).toBeGreaterThan(0.005); // and it still works afterwards
  });

  it('servo: follows the Servo library and the buzzer plays the tone() pitches', () => {
    const e = new Engine(loadExample('servo'));
    const angle = () => (e.view('SV1') as { angle: number; powered: boolean }).angle;
    const pitches = new Set<number>();
    const listen = (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.01) {
        run(e, 0.01);
        const f = (e.view('BZ1') as { frequency: number | null }).frequency;
        if (f) pitches.add(Math.round(f / 10) * 10);
      }
    };
    listen(0.6);
    expect((e.view('SV1') as { powered: boolean }).powered).toBe(true); // through the "5V" net labels
    expect(angle()).toBeCloseTo(0, 0);
    listen(0.7);
    expect(angle()).toBeCloseTo(45, 0);
    listen(0.7);
    expect(angle()).toBeCloseTo(90, 0);
    expect([...pitches].sort((a, b) => a - b)).toEqual([440, 620, 800]);
    run(e, 0.3);
    expect((e.view('BZ1') as { frequency: number | null }).frequency).toBeNull(); // the 80 ms beep is over
    expect(e.unstable).toBe(false);
  });

  const withParams = (design: Design, id: string, params: Record<string, unknown>): Design => ({
    ...design,
    parts: design.parts.map((p) => (p.id === id ? { ...p, params: { ...p.params, ...params } } : p)),
  });
  /** Complete lines the sketch has printed so far. */
  const printed = (e: Engine) => (e.serial.get('U1') ?? '').split('\r\n').slice(0, -1);
  const lastLine = (e: Engine) => printed(e).at(-1) ?? '';
  const averageLed = (e: Engine, id = 'D1') => {
    ledCurrent(e, id);
    run(e, 0.05);
    return ledCurrent(e, id);
  };

  it('distance: the sketch times the HC-SR04 echo and reads the slider distance', () => {
    const design = loadExample('distance');
    const e = new Engine(withParams(design, 'US1', { distance: 50 }));
    run(e, 0.7);
    expect(Math.abs(parseInt(lastLine(e)) - 50)).toBeLessThanOrEqual(1);
    expect(lastLine(e)).toContain('cm');
    e.load(withParams(design, 'US1', { distance: 200 }));
    run(e, 0.8);
    expect(Math.abs(parseInt(lastLine(e)) - 200)).toBeLessThanOrEqual(3);
    e.load(withParams(design, 'US1', { distance: 420 })); // nothing in range
    run(e, 0.8);
    expect(lastLine(e)).toBe('out of range');
    expect(e.unstable).toBe(false);
  });

  it('dht: the Adafruit DHT library decodes the DHT22 frame, negative temperatures included', () => {
    const design = loadExample('dht');
    const e = new Engine(design);
    run(e, 0.3);
    expect(lastLine(e)).toBe('23.5 C  45 %');
    expect(averageLed(e)).toBeLessThan(0.001);
    e.load(withParams(design, 'TH1', { temp: -5.5, humidity: 80 }));
    run(e, 2.1);
    expect(lastLine(e)).toBe('-5.5 C  80 %');
    expect(averageLed(e)).toBeGreaterThan(0.005); // above 60 %
    expect(e.unstable).toBe(false);
  });

  it('keypad: the row scan finds the key that is held', () => {
    const design = loadExample('keypad');
    const e = new Engine(design);
    run(e, 0.1);
    expect(printed(e)).toEqual([]);
    for (const [key, text] of [[6, '6'], [12, '*'], [15, 'D'], [0, '1']] as const) {
      e.load(withParams(design, 'KP1', { key }));
      run(e, 0.1);
      expect(lastLine(e)).toBe(`Key ${text}`);
      expect(averageLed(e)).toBeGreaterThan(0.005);
      e.load(withParams(design, 'KP1', { key: -1 }));
      run(e, 0.1);
      expect(averageLed(e)).toBeLessThan(0.001);
    }
    expect(printed(e)).toHaveLength(4);
  });

  it('encoder: detents count up clockwise and down anticlockwise', () => {
    const design = loadExample('encoder');
    const e = new Engine(design);
    run(e, 0.1);
    const dim = averageLed(e);
    e.load(withParams(design, 'ENC1', { turn: 3 }));
    run(e, 0.1);
    expect(printed(e)).toEqual(['4', '5', '6']);
    expect(averageLed(e)).toBeGreaterThan(dim * 1.5);
    e.load(withParams(design, 'ENC1', { turn: -1 })); // four steps back
    run(e, 0.1);
    expect(printed(e).slice(3)).toEqual(['5', '4', '3', '2']);
    expect(e.unstable).toBe(false);
  });

  it('joystick: X turns the servo, Y dims the LED and the push lights it fully', () => {
    const design = loadExample('joystick');
    const e = new Engine(design);
    const angle = () => (e.view('SV1') as { angle: number }).angle;
    run(e, 0.4);
    expect(angle()).toBeGreaterThan(87);
    expect(angle()).toBeLessThan(92);
    const centre = averageLed(e);
    e.load(withParams(design, 'JOY1', { x: 1, y: 1 }));
    run(e, 0.5);
    expect(angle()).toBeGreaterThan(175);
    expect(averageLed(e)).toBeGreaterThan(centre * 1.6);
    e.load(withParams(design, 'JOY1', { x: -1, y: -1 }));
    run(e, 0.7);
    expect(angle()).toBeLessThan(5);
    expect(averageLed(e)).toBeLessThan(centre * 0.1);
    e.load(withParams(design, 'JOY1', { x: 0, y: -1, pressed: true }));
    run(e, 0.1);
    expect(averageLed(e)).toBeGreaterThan(centre * 1.6);
    expect(e.unstable).toBe(false);
  });

  it('light: the LED follows the photoresistor and the sketch works out the thermistor temperature', () => {
    const design = loadExample('light');
    const e = new Engine(design);
    run(e, 0.6);
    expect(Math.abs(parseFloat(lastLine(e)) - 25)).toBeLessThan(0.4);
    const dark = new Engine(withParams(withParams(design, 'LDR1', { light: 0.1 }), 'RT1', { temp: 60 }));
    run(dark, 0.6);
    expect(Math.abs(parseFloat(lastLine(dark)) - 60)).toBeLessThan(1);
    expect(averageLed(dark)).toBeGreaterThan(0.008);
    const bright = new Engine(withParams(withParams(design, 'LDR1', { light: 1 }), 'RT1', { temp: -10 }));
    run(bright, 0.6);
    expect(Math.abs(parseFloat(lastLine(bright)) + 10)).toBeLessThan(1);
    expect(averageLed(bright)).toBeLessThan(0.0005);
  });

  it('solar: the panel charges the battery in the light, the diode blocks in the dark, and the board runs either way', () => {
    const design = loadExample('solar');
    const measure = (light: number) => {
      const e = new Engine(withParams(design, 'PV1', { light }));
      run(e, 0.2);
      e.view('BT1');
      e.view('A1');
      run(e, 2); // two whole blink periods
      return { battery: (e.view('BT1') as { amps: number }).amps, charge: (e.view('A1') as { current: number }).current, unstable: e.unstable };
    };
    const sunny = measure(1);
    expect(sunny.charge).toBeCloseTo(0.5, 2); // what the TP4056 is set to
    expect(sunny.battery).toBeLessThan(-0.45); // most of it goes into the cell
    const dim = measure(0.2); // the panel can only give 0.2 A, so that is what the cell gets
    expect(dim.charge).toBeGreaterThan(0.17);
    expect(dim.charge).toBeLessThan(0.2);
    expect(dim.unstable).toBe(false);
    const dark = measure(0);
    expect(Math.abs(dark.charge)).toBeLessThan(0.002);
    expect(dark.battery).toBeGreaterThan(0.008); // now the cell feeds the board
    expect(dark.battery).toBeLessThan(0.03);
    expect(sunny.unstable || dark.unstable).toBe(false);
    // The cell fills up as it charges, the charger tapers off and then reports it full. (A small cell, to keep the test short.)
    const filling = new Engine(withParams(design, 'BT1', { capacity: 50, charge: 0.8 }));
    run(filling, 0.02);
    const early = (filling.view('BT1') as { level: number }).level;
    expect((filling.view('CH1') as { stage: string }).stage).toBe('charging');
    let peak = early;
    let highest = 0;
    const stages = new Set<string>();
    for (let i = 0; i < 40; i++) {
      run(filling, 0.025);
      peak = Math.max(peak, (filling.view('BT1') as { level: number }).level);
      highest = Math.max(highest, filling.voltage('BT1', '+'));
      stages.add((filling.view('CH1') as { stage: string }).stage);
    }
    expect(peak).toBeGreaterThan(0.98);
    expect(highest).toBeLessThan(4.21); // never above 4.2 V
    expect(stages.has('topping up')).toBe(true); // constant voltage, current tapering
    expect(stages.has('full')).toBe(true);
    // Once full the charger stops, and the board slowly draws the cell down again.
    expect((filling.view('BT1') as { level: number }).level).toBeLessThan(peak);
    expect(filling.unstable).toBe(false);
    // And the firmware keeps blinking on battery power.
    const e = new Engine(withParams(design, 'PV1', { light: 0 }));
    run(e, 0.25);
    const on = averageLed(e);
    run(e, 0.5);
    const off = averageLed(e);
    expect(Math.max(on, off)).toBeGreaterThan(0.004);
    expect(Math.min(on, off)).toBeLessThan(0.0005);
  }, 30_000);

  it('pir: the output swings around half the supply and the sketch lights the LED on movement', () => {
    const design = loadExample('pir');
    const motion = (on: boolean): Design => ({
      ...design,
      parts: design.parts.map((p) => (p.id === 'PIR1' ? { ...p, params: { ...p.params, motion: on } } : p)),
    });
    const e = new Engine(design);
    const out = () => e.voltage('PIR1', 'OUT');
    const lit = () => {
      ledCurrent(e, 'D1');
      run(e, 0.02);
      return ledCurrent(e, 'D1') > 0.005;
    };
    run(e, 0.4);
    expect(out()).toBeCloseTo(2.5, 1);
    expect(lit()).toBe(false);
    e.load(motion(true)); // something warm steps into view
    run(e, 0.15);
    expect(out()).toBeGreaterThan(3.5);
    expect(lit()).toBe(true);
    run(e, 3); // it stands still: the sensor gets used to it
    expect(out()).toBeCloseTo(2.5, 1);
    expect(lit()).toBe(false);
    e.load(motion(false)); // and leaves
    run(e, 0.15);
    expect(out()).toBeLessThan(1.5);
    expect(lit()).toBe(true);
    expect(e.unstable).toBe(false);
  });

  it('motor: PWM through the MOSFET sets the speed', () => {
    const speed = (pos: number) => {
      const design = loadExample('motor');
      design.parts.find((p) => p.id === 'RV1')!.params.pos = pos;
      const e = new Engine(design);
      run(e, 1.2);
      expect(e.unstable).toBe(false);
      return (e.view('M1') as { rpm: number }).rpm;
    };
    const slow = speed(0.7);
    const fast = speed(0.1);
    expect(slow).toBeGreaterThan(1500); // 30 % duty
    expect(slow).toBeLessThan(4500);
    expect(fast).toBeGreaterThan(slow * 1.5); // 90 % duty
    expect(fast).toBeLessThan(6100);
  });

  it('RGB LED: the fade starts red and moves to green', () => {
    const e = new Engine(loadExample('rgb'));
    const mix = () => {
      e.view('D1');
      run(e, 0.05);
      return (e.view('D1') as { currents: number[] }).currents;
    };
    run(e, 0.05);
    const start = mix();
    expect(start[0]).toBeGreaterThan(0.008);
    expect(start[1]).toBeLessThan(0.003);
    run(e, 0.85);
    const later = mix();
    expect(later[1]).toBeGreaterThan(later[0]);
    expect(later[2]).toBeLessThan(0.001);
  });

  it('4-digit display: multiplexed digits read as the stopwatch value', () => {
    const e = new Engine(loadExample('sevenseg4'));
    const FONT = ['1111110', '0110000', '1101101', '1111001', '0110011', '1011011', '1011111', '1110000', '1111111', '1111011'];
    const read = () => {
      let currents: number[] = [];
      for (let i = 0; i < 12; i++) {
        run(e, 0.016);
        currents = (e.view('DS1') as { currents: number[] }).currents;
      }
      return [0, 1, 2, 3].map((d) => {
        const bits = currents.slice(d * 8, d * 8 + 7).map((i) => (i > 0.0004 ? 1 : 0)).join('');
        return `${FONT.indexOf(bits)}${currents[d * 8 + 7] > 0.0004 ? '.' : ''}`;
      }).join('');
    };
    run(e, 2.31);
    // 2.3 s plus the 0.19 s spent reading: the last digit changes meanwhile, the others hold.
    expect(read()).toMatch(/^002\.[0-9-]+$/);
    expect(e.unstable).toBe(false);
  });
});

describe('voltage regulator', () => {
  const P = (id: string, type: string, params = {}) => ({ id, type, x: 0, y: 0, rot: 0 as const, params });
  let n = 0;
  const W = (a: string, b: string) => {
    const [ap, an] = a.split('.');
    const [bp, bn] = b.split('.');
    return { id: `r${++n}`, a: { part: ap, pin: an }, b: { part: bp, pin: bn }, pts: [] };
  };
  const AMS1117 = { kind: 'linear', vout: 3.3, dropout: 1.1, limit: 1, efficiency: 90 };
  const BUCK = { kind: 'switching', vout: 3.3, dropout: 0.5, limit: 3, efficiency: 90 };
  const rig = (params: object, vin: number, load: number) => {
    const e = new Engine(
      normalizeDesign({
        parts: [P('V', 'vcc', { v: vin }), P('G', 'gnd'), P('U', 'regulator', params), P('RL', 'resistor', { r: load })],
        wires: [W('V.p', 'U.VIN'), W('U.GND', 'G.p'), W('U.VOUT', 'RL.a'), W('RL.b', 'G.p')],
      }),
    );
    run(e, 0.25);
    expect(e.unstable).toBe(false);
    return e;
  };
  const view = (e: Engine) => e.view('U') as { amps: number; heat: number; limiting: boolean; dropout: boolean };
  const inputAmps = (e: Engine, vin: number) => -e.power!.parts.get('V')! / vin;

  it('switching: settles when fed through a resistance, whether or not the source can power the load', () => {
    // 5 V into 5 Ω is 5 W out, 5.56 W in. 12 V behind 6 Ω can give 6 W; behind 100 Ω only 0.36 W.
    const fed = (ohms: number) => {
      const e = new Engine(
        normalizeDesign({
          parts: [P('V', 'vcc', { v: 12 }), P('G', 'gnd'), P('Rs', 'resistor', { r: ohms }), P('U', 'regulator', { ...BUCK, vout: 5 }), P('RL', 'resistor', { r: 5 })],
          wires: [W('V.p', 'Rs.a'), W('Rs.b', 'U.VIN'), W('U.GND', 'G.p'), W('U.VOUT', 'RL.a'), W('RL.b', 'G.p')],
        }),
      );
      run(e, 0.02);
      expect(e.unstable).toBe(false);
      return { vin: e.voltage('U', 'VIN'), vout: e.voltage('U', 'VOUT'), dropout: view(e).dropout };
    };
    const enough = fed(6);
    expect(enough.vout).toBeCloseTo(5, 1);
    // The input sags to where the source delivers what the load takes, over the efficiency.
    expect((((12 - enough.vin) / 6) * enough.vin) / (enough.vout ** 2 / 5 / 0.9)).toBeCloseTo(1, 1);
    expect(enough.vin).toBeCloseTo(7.8, 1);
    const starved = fed(100);
    expect(starved.dropout).toBe(true);
    expect(starved.vout).toBeCloseTo(starved.vin - 0.5, 1);
    expect(starved.vin).toBeLessThan(2);
  });

  for (const [name, params] of [['linear', AMS1117], ['switching', BUCK]] as const) {
    it(`${name}: holds its output over input voltage and load`, () => {
      expect(rig(params, 5, 1000).voltage('U', 'VOUT')).toBeCloseTo(3.3, 2);
      expect(rig(params, 12, 33).voltage('U', 'VOUT')).toBeCloseTo(3.3, 1);
      expect(rig(params, 5, 6.6).voltage('U', 'VOUT')).toBeGreaterThan(3.27); // 500 mA
      expect(rig({ ...params, vout: 1.8 }, 5, 100).voltage('U', 'VOUT')).toBeCloseTo(1.8, 2);
    });

    it(`${name}: output follows a low input, one dropout below it`, () => {
      const e = rig(params, 3.6, 100);
      expect(e.voltage('U', 'VOUT')).toBeCloseTo(3.6 - params.dropout, 2);
      expect(view(e).dropout).toBe(true);
      expect(rig(params, 0.3, 100).voltage('U', 'VOUT')).toBeLessThan(0.01);
    });

    it(`${name}: limits the current into a short`, () => {
      const e = rig(params, 5, 0.5);
      expect(e.voltage('U', 'VOUT')).toBeCloseTo(params.limit * 0.5, 1);
      expect(view(e).limiting).toBe(true);
    });
  }

  it('linear: input current equals load current, the difference is heat', () => {
    const e = rig(AMS1117, 12, 33); // 100 mA
    expect(inputAmps(e, 12)).toBeCloseTo(0.105, 3); // load + 5 mA of its own
    expect(e.power!.parts.get('U')).toBeCloseTo(8.7 * 0.1 + 12 * 0.005, 2);
    expect(view(e).heat).toBeCloseTo(e.power!.parts.get('U')!, 3);
  });

  it('switching: input power is output power over efficiency, so it draws far less current', () => {
    const e = rig(BUCK, 12, 33); // 100 mA, 0.33 W
    const out = 3.3 * 0.1;
    expect(e.power!.parts.get('RL')).toBeCloseTo(out, 2);
    expect(inputAmps(e, 12) * 12).toBeCloseTo(out / 0.9, 2);
    expect(inputAmps(e, 12)).toBeLessThan(0.035);
    expect(e.power!.parts.get('U')).toBeCloseTo(out / 0.9 - out, 2);
    // At 50 % it wastes as much as it delivers (plus a few milliwatts of its own).
    expect(Math.abs(rig({ ...BUCK, efficiency: 50 }, 12, 33).power!.parts.get('U')! - out)).toBeLessThan(0.01);
  });

  it('does not feed current back into an unpowered input', () => {
    for (const params of [AMS1117, BUCK]) {
      const e = new Engine(
        normalizeDesign({
          parts: [P('V', 'vcc', { v: 3.3 }), P('G', 'gnd'), P('U', 'regulator', params), P('R', 'resistor', { r: 1000 })],
          wires: [W('V.p', 'U.VOUT'), W('U.GND', 'G.p'), W('U.VIN', 'R.a'), W('R.b', 'G.p')],
        }),
      );
      run(e, 0.01);
      expect(Math.abs(e.voltage('U', 'VIN'))).toBeLessThan(0.001);
    }
  });

  it('example: runs an ESP32-C3 from a 5 V supply', () => {
    const e = new Engine(loadExample('regulator'));
    run(e, 0.45);
    expect(e.voltage('U1', '3V3')).toBeCloseTo(3.3, 1);
    expect((e.view('U1') as { status: string | null }).status).toBeNull();
    expect(e.power!.parts.get('U2')).toBeGreaterThan(0.04); // (5 - 3.3) V x ~30 mA
    expect(e.unstable).toBe(false);
  });
});

describe('signal flow', () => {
  it('marks switching wires and points them away from whatever drives them', () => {
    const design = loadExample('neopixel');
    const e = new Engine(design);
    run(e, 0.45);
    const of = (a: string, b: string) => {
      const w = design.wires.find((w) => `${w.a.part}.${w.a.pin}` === a && `${w.b.part}.${w.b.pin}` === b)!;
      return e.signals.get(w.id);
    };
    expect(of('U1.PD6', 'R1.a')!.forward).toBe(true);
    expect(of('U1.PD6', 'R1.a')!.rate).toBeGreaterThan(1000);
    expect(of('R1.b', 'LED1.DIN')!.forward).toBe(true);
    // Supply and ground wires carry no signal.
    expect(e.signals.size).toBe(2);
  });

  it('reverses when the wire was drawn towards the driver, and ignores steady or slow lines', () => {
    const design = loadExample('neopixel');
    const w = design.wires.find((w) => w.a.part === 'U1' && w.a.pin === 'PD6')!;
    [w.a, w.b] = [w.b, w.a];
    const e = new Engine(design);
    run(e, 0.45);
    expect(e.signals.get(w.id)!.forward).toBe(false);

    const blink = new Engine(loadExample('blink'));
    run(blink, 1.3);
    expect(blink.signals.size).toBe(0);
  });
});

describe('optocouplers', () => {
  const P = (id: string, type: string, params = {}) => ({ id, type, x: 0, y: 0, rot: 0 as const, params });
  let n = 0;
  const W = (a: string, b: string) => {
    const [ap, an] = a.split('.');
    const [bp, bn] = b.split('.');
    return { id: `o${++n}`, a: { part: ap, pin: an }, b: { part: bp, pin: bn }, pts: [] };
  };
  /** 5 V through `rin` into the LED; the output pulls a 12 V rail down through `rload`. */
  const rig = (input: number, rin: number, rload: number, ctr = 100) => {
    const e = new Engine(
      normalizeDesign({
        parts: [
          P('Vi', 'vcc', { v: input }),
          P('Vo', 'vcc', { v: 12 }),
          P('G', 'gnd'),
          P('Ri', 'resistor', { r: rin }),
          P('Ro', 'resistor', { r: rload }),
          P('U', 'optocoupler', { ctr }),
        ],
        wires: [W('Vi.p', 'Ri.a'), W('Ri.b', 'U.A'), W('U.K', 'G.p'), W('Vo.p', 'Ro.a'), W('Ro.b', 'U.C'), W('U.E', 'G.p')],
      }),
    );
    run(e, 0.001);
    expect(e.unstable).toBe(false);
    return e;
  };

  it('saturates when the load needs less than CTR x LED current', () => {
    const e = rig(5, 380, 10_000); // 10 mA in, 1.2 mA needed
    expect(e.voltage('U', 'A')).toBeCloseTo(1.2, 1);
    expect(e.voltage('U', 'C')).toBeLessThan(0.1);
  });

  it('passes CTR x LED current in its linear region', () => {
    const e = rig(5, 3800, 1000, 200); // 1 mA in, CTR 200 % -> 2 mA out
    const led = (5 - e.voltage('U', 'A')) / 3800;
    expect((12 - e.voltage('U', 'C')) / 1000).toBeCloseTo(2 * led, 4);
    expect(led).toBeGreaterThan(0.0009);
  });

  it('blocks with the LED off', () => {
    expect(rig(0, 380, 10_000).voltage('U', 'C')).toBeGreaterThan(11.99);
  });

  it('TLP291-4 channels work independently', () => {
    const parts = [P('Vi', 'vcc', { v: 5 }), P('Vo', 'vcc', { v: 12 }), P('G', 'gnd'), P('U', 'tlp291-4')];
    const wires = [];
    for (let ch = 1; ch <= 4; ch++) {
      parts.push(P(`Ri${ch}`, 'resistor', { r: 380 }), P(`Ro${ch}`, 'resistor', { r: 4700 }));
      // Only channels 1 and 3 are driven.
      wires.push(W(ch % 2 ? 'Vi.p' : 'G.p', `Ri${ch}.a`), W(`Ri${ch}.b`, `U.A${ch}`), W(`U.K${ch}`, 'G.p'));
      wires.push(W('Vo.p', `Ro${ch}.a`), W(`Ro${ch}.b`, `U.C${ch}`), W(`U.E${ch}`, 'G.p'));
    }
    const e = new Engine(normalizeDesign({ parts, wires }));
    run(e, 0.001);
    expect([1, 2, 3, 4].map((ch) => (e.voltage('U', `C${ch}`) < 0.2 ? 'on' : e.voltage('U', `C${ch}`) > 11.9 ? 'off' : '?'))).toEqual(['on', 'off', 'on', 'off']);
    expect(e.unstable).toBe(false);
  });

  it('example: the firmware switches a 12 V LED through the coupler', () => {
    const e = new Engine(loadExample('optocoupler'));
    const read = () => {
      ledCurrent(e, 'D1');
      run(e, 0.05);
      return ledCurrent(e, 'D1');
    };
    run(e, 0.2);
    expect(read()).toBeCloseTo(0.01, 2);
    run(e, 0.5);
    expect(read()).toBeLessThan(1e-6);
    expect(e.unstable).toBe(false);
  });
});

describe('displays', () => {
  it('7-segment display shows the digits the firmware counts through', () => {
    const e = new Engine(loadExample('sevenseg'));
    const lit = () => (e.view('DS1') as { currents: number[] }).currents.map((i) => (i > 0.0005 ? 1 : 0)).join('');
    const read = () => {
      lit();
      run(e, 0.05);
      return lit();
    };
    run(e, 0.2);
    expect(read()).toBe('11111100'); // 0: a b c d e f
    run(e, 0.5);
    expect(read()).toBe('01100000'); // 1: b c
    run(e, 0.5);
    expect(read()).toBe('11011010'); // 2: a b d e g
    run(e, 3);
    expect(read()).toBe('11111110'); // 8: all seven
    expect(e.unstable).toBe(false);
  });

  it('LCD 16x2 decodes 4-bit HD44780 traffic from the LiquidCrystal library', () => {
    const e = new Engine(loadExample('lcd'));
    run(e, 1.5);
    const view = e.view('LCD1') as { powered: boolean; on: boolean; cells: number[]; cgram: number[]; backlight: number; contrast: number };
    const text = (row: number) => String.fromCharCode(...view.cells.slice(row * 16, row * 16 + 16));
    expect(view.powered && view.on).toBe(true);
    expect(text(0)).toBe('Hello, world! \0 ');
    expect(text(1)).toBe('Uptime: 1 s     ');
    expect(view.cgram.slice(0, 8)).toEqual([0, 10, 31, 31, 14, 4, 0, 0]);
    expect(view.backlight).toBeGreaterThan(0.005);
    expect(view.contrast).toBe(1);
  });
});

describe('WS2812', () => {
  const colors = (e: Engine, id: string) => (e.view(id) as { colors: number[] }).colors;
  const channels = (rgb: number) => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];

  it('AVR drives an 8-pixel strip with the NeoPixel library', () => {
    const e = new Engine(loadExample('neopixel'));
    run(e, 0.1);
    const first = [...colors(e, 'LED1')];
    expect(first).toHaveLength(8);
    // A rainbow: every pixel lit, all different, none brighter than the brightness limit allows.
    expect(new Set(first).size).toBe(8);
    for (const rgb of first) {
      expect(Math.max(...channels(rgb))).toBeGreaterThan(100);
      expect(Math.max(...channels(rgb))).toBeLessThanOrEqual(121);
    }
    run(e, 0.2);
    expect(colors(e, 'LED1')).not.toEqual(first);
    expect(e.unstable).toBe(false);
  });

  it('ESP32-C3 drives three chained pixels, each passing data to the next', () => {
    const e = new Engine(loadExample('esp32c3-neopixel'));
    run(e, 0.1);
    expect(e.view('U1')).toMatchObject({ status: null });
    expect([colors(e, 'LED1')[0], colors(e, 'LED2')[0], colors(e, 'LED3')[0]]).toEqual([0xff0000, 0x00ff00, 0x0000ff]);
    run(e, 0.3);
    expect([colors(e, 'LED1')[0], colors(e, 'LED2')[0], colors(e, 'LED3')[0]]).toEqual([0x00ff00, 0x0000ff, 0xff0000]);
  });

  it('stays dark without its supply', () => {
    const design = loadExample('neopixel');
    const e = new Engine({ ...design, wires: design.wires.filter((w) => w.a.part !== 'V2') });
    run(e, 0.1);
    expect(colors(e, 'LED1').every((rgb) => rgb === 0)).toBe(true);
  });
});

describe('examples', () => {
  it('blink toggles pin 13 every 500 ms', () => {
    const e = new Engine(loadExample('blink'));
    run(e, 0.25);
    expect(e.voltage('TP1', 'p')).toBeGreaterThan(4);
    run(e, 0.5);
    expect(e.voltage('TP1', 'p')).toBeLessThan(0.1);
    run(e, 0.5);
    expect(e.voltage('TP1', 'p')).toBeGreaterThan(4);
  });

  it('button toggles the LED through the internal pull-up', () => {
    const design = loadExample('button');
    const e = new Engine(design);
    run(e, 0.1);
    expect(e.voltage('U1', 'PD2')).toBeGreaterThan(4.5);
    expect(ledCurrent(e, 'D1')).toBeLessThan(1e-6);
    const press = (pressed: boolean): Design => ({
      ...design,
      parts: design.parts.map((p) => (p.id === 'SW1' ? { ...p, params: { pressed } } : p)),
    });
    e.load(press(true));
    run(e, 0.1);
    e.load(press(false));
    run(e, 0.1);
    expect(ledCurrent(e, 'D1')).toBeGreaterThan(0.005);
    expect(e.serial.get('U1')).toContain('LED on');
  });

  it('fade reads the pot through the ADC and the RC filter recovers the PWM average', () => {
    const e = new Engine(loadExample('fade'));
    run(e, 0.4);
    expect(e.voltage('U1', 'PC0')).toBeCloseTo(3.25, 1);
    expect(e.serial.get('U1')).toMatch(/A0 = 66\d/);
    expect(e.voltage('TP2', 'p')).toBeGreaterThan(2.9);
    expect(e.voltage('TP2', 'p')).toBeLessThan(3.6);
  });

  it('shift register lights exactly one LED at a time', () => {
    const e = new Engine(loadExample('shift'));
    run(e, 0.3);
    for (let i = 1; i <= 8; i++) e.view(`D${i}`);
    run(e, 0.02);
    const lit = [1, 2, 3, 4, 5, 6, 7, 8].filter((i) => ledCurrent(e, `D${i}`) > 0.002);
    expect(lit.length).toBeGreaterThanOrEqual(1);
    expect(lit.length).toBeLessThanOrEqual(2);
    expect(e.unstable).toBe(false);
  });

  it('ESP32-C3 runs RISC-V firmware: ADC, PWM, input pull-up and serial at 3.3 V', () => {
    const design = loadExample('esp32c3');
    const e = new Engine(design);
    run(e, 0.6);
    expect(e.view('U1')).toMatchObject({ status: null });
    expect(e.serial.get('U1')).toContain('ESP32-C3 ready');
    // Wiper at 60% from the 3.3 V end: 0.4 * 3.3 V.
    expect(e.voltage('U1', 'IO2')).toBeCloseTo(1.32, 1);
    expect(e.serial.get('U1')).toMatch(/pot = 1\.3\d V/);
    // Pull-up holds the button input high; its LED is off.
    expect(e.voltage('U1', 'IO9')).toBeGreaterThan(3.2);
    expect(ledCurrent(e, 'D2')).toBeLessThan(1e-6);
    // 40% duty PWM: the blue LED conducts for part of each period.
    const fade = ledCurrent(e, 'D1');
    run(e, 0.1);
    const average = ledCurrent(e, 'D1');
    expect(average).toBeGreaterThan(0.0005);
    expect(average).toBeLessThan(0.004);
    expect(fade).toBeGreaterThan(0);

    e.load({ ...design, parts: design.parts.map((p) => (p.id === 'SW1' ? { ...p, params: { pressed: true } } : p)) });
    run(e, 0.2);
    ledCurrent(e, 'D2');
    run(e, 0.05);
    expect(ledCurrent(e, 'D2')).toBeGreaterThan(0.004);
    expect(e.unstable).toBe(false);
  });

  it('ESP32-C3 refuses to run from a 5 V supply', () => {
    const design = loadExample('esp32c3');
    const e = new Engine({
      ...design,
      parts: design.parts.map((p) => (p.id === 'V1' ? { ...p, params: { v: 5 } } : p)),
    });
    run(e, 0.01);
    expect(e.view('U1')).toEqual({ status: 'Supply over 3.6 V' });
  });

  // The C6, H2 and S3 run on the same emulated processor as the C3; what is checked here is what
  // differs: their GPIO numbers (the S3's go up to 48), their ADC pins and their clock.
  it.each([
    ['esp32c6', 'ESP32-C6', { pot: 6, fade: 15, led: 23, button: 20 }],
    ['esp32h2', 'ESP32-H2', { pot: 5, fade: 12, led: 27, button: 22 }],
    ['esp32s3', 'ESP32-S3', { pot: 4, fade: 38, led: 48, button: 45 }],
  ] as const)('%s: ADC, 1 kHz PWM, pull-up and serial on its own pins', (id, name, pins) => {
    const design = loadExample(id);
    const e = new Engine(design);
    run(e, 1.25);
    expect(e.view('U1')).toMatchObject({ status: null });
    expect(e.serial.get('U1')).toContain(`${name} ready`);
    // Wiper at 60% from the 3.3 V end: 0.4 * 3.3 V.
    expect(e.voltage('U1', `IO${pins.pot}`)).toBeCloseTo(1.32, 1);
    // millis() keeps time at this chip's clock: a report every 500 ms.
    expect(e.serial.get('U1')!.match(/pot = 1\.3\d V/g)).toHaveLength(2);
    // analogWrite() is 1 kHz whatever the clock, at 40% duty.
    const pwm = traceStats(e.traces.get('TP1'), e.time)!;
    expect(pwm.frequency).toBeCloseTo(1000, -1);
    expect(pwm.duty).toBeCloseTo(0.4, 1);
    // Pull-up holds the button input high; its LED is off.
    expect(e.voltage('U1', `IO${pins.button}`)).toBeGreaterThan(3.2);
    expect(e.voltage('U1', `IO${pins.led}`)).toBeLessThan(0.1);

    e.load({ ...design, parts: design.parts.map((p) => (p.id === 'SW1' ? { ...p, params: { pressed: true } } : p)) });
    run(e, 0.2);
    expect(e.voltage('U1', `IO${pins.button}`)).toBeLessThan(0.1);
    expect(e.voltage('U1', `IO${pins.led}`)).toBeGreaterThan(2.5);
    // No other pin of the chip was disturbed: every GPIO but the four in use is still floating low.
    const used = new Set([pins.pot, pins.fade, pins.led, pins.button].map((n) => `IO${n}`));
    for (const pin of getComponent(id)!.pins) {
      if (pin.id.startsWith('IO') && !used.has(pin.id)) expect(Math.abs(e.voltage('U1', pin.id)), pin.id).toBeLessThan(0.01);
    }
  });

  it('labels the ADC and serial pins of each chip', () => {
    const s3 = getComponent('esp32s3')!;
    expect(s3.pins.find((p) => p.id === 'IO4')!.label).toBe('IO4 A3');
    expect(s3.pins.find((p) => p.id === 'IO21')!.label).toBe('IO21');
    expect(s3.pins.find((p) => p.id === 'IO44')!.label).toBe('IO44 RX');
    expect(getComponent('esp32h2')!.pins.find((p) => p.id === 'IO1')!.label).toBe('IO1 A0');
  });
});

describe('ESPHome board', () => {
  /** Stands in for the Home Assistant bridge: records what the device reports and can send it commands. */
  function fakeBridge() {
    const published: Description[] = [];
    const link: Link = { publish: (d) => published.push(d), alive() {}, onCommand: null };
    setLinkFactory(() => link);
    return { link, published, states: () => published.at(-1)!.states as Record<string, any> };
  }
  afterEach(() => setLinkFactory(null));

  it('boots from its YAML and describes its entities', () => {
    const { published } = fakeBridge();
    const e = new Engine(loadExample('esphome'));
    run(e, 0.01);
    expect(e.view('U1')).toMatchObject({ status: null });
    expect(published[0]).toMatchObject({ name: 'sim-esp32c3', model: 'ESP32-C3' });
    expect(published[0].entities.map((x) => [x.type, x.id])).toEqual([
      ['switch', 'led'],
      ['binary_sensor', 'button'],
      ['sensor', 'level'],
      ['light', 'lamp'],
    ]);
    expect(e.serial.get('U1')).toMatch(/sim-esp32c3: 4 entities/);
  });

  it('switches a pin on a command and holds it', () => {
    const { link, states } = fakeBridge();
    const e = new Engine(loadExample('esphome'));
    run(e, 0.01);
    expect(e.voltage('U1', 'IO8')).toBeLessThan(0.05);
    link.onCommand!({ id: 'led', state: true });
    run(e, 0.01);
    expect(e.voltage('U1', 'IO8')).toBeGreaterThan(2);
    expect(ledCurrent(e, 'D2')).toBeGreaterThan(0.002);
    expect(states().led).toBe(true);
    link.onCommand!({ id: 'led', state: false });
    run(e, 0.01);
    expect(e.voltage('U1', 'IO8')).toBeLessThan(0.05);
  });

  it('dims a light with PWM at the gamma-corrected duty cycle', () => {
    const { link, states } = fakeBridge();
    const e = new Engine(loadExample('esphome'));
    run(e, 0.01);
    link.onCommand!({ id: 'lamp', state: true, brightness: 0.5 });
    run(e, 0.1);
    const pwm = traceStats(e.traces.get('TP1'), e.time)!;
    expect(pwm.frequency).toBeCloseTo(1000, -1);
    expect(pwm.duty).toBeCloseTo(Math.pow(0.5, 2.8), 2);
    expect(states().lamp).toEqual({ state: true, brightness: 0.5 });
    link.onCommand!({ id: 'lamp', brightness: 1 });
    run(e, 0.01);
    expect(e.voltage('U1', 'IO5')).toBeGreaterThan(2); // full brightness is a steady level
  });

  it('reports a button through its pull-up and a voltage on its ADC pin', () => {
    const { states } = fakeBridge();
    const design = loadExample('esphome');
    const e = new Engine(design);
    run(e, 0.01);
    expect(e.voltage('U1', 'IO10')).toBeGreaterThan(3); // INPUT_PULLUP
    expect(states().button).toBe(false); // inverted: released is off
    expect(states().level).toBeNull(); // no reading yet
    run(e, 0.6);
    expect(states().level).toBeCloseTo(e.voltage('U1', 'IO0'), 3);
    expect(e.serial.get('U1')).toMatch(/'Level': \d\.\d\d V/);

    design.parts.find((p) => p.id === 'SW1')!.params.pressed = true;
    e.load(design);
    run(e, 0.01);
    expect(states().button).toBe(true);
  });

  it('does not run a configuration with a mistake in it', () => {
    fakeBridge();
    const design = loadExample('esphome');
    design.parts.find((p) => p.id === 'U1')!.params.yamlLive = 'esphome:\n  name: x\nswitch:\n  - platform: gpio\n    name: A\n    pin: GPIO99';
    const e = new Engine(design);
    run(e, 0.01);
    expect(e.view('U1')).toEqual({ status: 'No firmware' });
  });
});

/** Builds a design from part and wire shorthand: ['R1', 'resistor', { r: 100 }] and 'R1.a V1.p'. */
function sketchDesign(parts: [string, string, Record<string, any>?][], wires: string[]): Design {
  return {
    parts: parts.map(([id, type, params]) => ({ id, type, x: 0, y: 0, rot: 0, params: { ...getComponent(type)!.defaults, ...params } })),
    wires: wires.map((w, i) => {
      const [a, b] = w.split(' ').map((end) => ({ part: end.split('.')[0], pin: end.split('.')[1] }));
      return { id: `w${i}`, a, b, pts: [] };
    }),
  };
}

describe('IR2104 gate driver', () => {
  /** A half bridge on 12 V with a bootstrap diode and capacitor, loaded with 100 Ω to ground. */
  const bridge = (input: number, shutdown = 5, vcc = 12) =>
    sketchDesign(
      [
        ['V', 'vcc', { v: vcc }],
        ['VIN', 'vcc', { v: input }],
        ['VSD', 'vcc', { v: shutdown }],
        ['G', 'gnd'],
        ['U', 'ir2104'],
        ['D', 'diode'],
        ['C', 'capacitor', { c: 1e-7 }],
        ['QH', 'nmos'],
        ['QL', 'nmos'],
        ['R', 'resistor', { r: 100 }],
      ],
      [
        'V.p U.VCC', 'U.COM G.p', 'VIN.p U.IN', 'VSD.p U.SD',
        'V.p D.a', 'D.k U.VB', 'U.VB C.a', 'C.b U.VS',
        'V.p QH.D', 'QH.S U.VS', 'U.HO QH.G',
        'U.VS QL.D', 'QL.S G.p', 'U.LO QL.G',
        'U.VS R.a', 'R.b G.p',
      ],
    );
  const gate = (e: Engine, q: string) => e.voltage(q, 'G') - e.voltage(q, 'S');

  it('turns the lower MOSFET on with IN low and charges the bootstrap capacitor', () => {
    const e = new Engine(bridge(0));
    run(e, 0.001);
    expect(gate(e, 'QL')).toBeCloseTo(12, 1);
    expect(gate(e, 'QH')).toBeCloseTo(0, 2);
    expect(e.voltage('U', 'VS')).toBeLessThan(0.05);
    expect(e.voltage('U', 'VB')).toBeGreaterThan(11); // 12 V less the diode
    expect(e.view('U')).toEqual({ status: null });
  });

  it('drives the upper gate above the supply from the bootstrap capacitor', () => {
    const e = new Engine(bridge(0));
    run(e, 0.001);
    e.load(bridge(5));
    run(e, 0.0001);
    expect(gate(e, 'QL')).toBeCloseTo(0, 2);
    expect(e.voltage('U', 'VS')).toBeGreaterThan(11.9); // output at the rail
    expect(e.voltage('U', 'HO')).toBeGreaterThan(22); // gate a capacitor's charge above it
    expect(gate(e, 'QH')).toBeGreaterThan(10);
  });

  it('leaves both MOSFETs off for the dead time between one and the other', () => {
    const e = new Engine(bridge(0));
    run(e, 0.001);
    e.load(bridge(5));
    run(e, 200e-9);
    expect(gate(e, 'QL')).toBeLessThan(0.1);
    expect(gate(e, 'QH')).toBeLessThan(0.1);
    run(e, 600e-9);
    expect(gate(e, 'QH')).toBeGreaterThan(10);
    // And the same on the way back.
    e.load(bridge(0));
    run(e, 200e-9);
    expect(gate(e, 'QL')).toBeLessThan(0.1);
    expect(gate(e, 'QH')).toBeLessThan(0.1);
    run(e, 600e-9);
    expect(gate(e, 'QL')).toBeGreaterThan(10);
  });

  it('accepts 3.3 V logic and keeps its state between the thresholds', () => {
    const e = new Engine(bridge(3.3));
    run(e, 0.001);
    expect(gate(e, 'QL')).toBeLessThan(0.1); // high side selected
    e.load(bridge(2)); // neither high nor low: no change
    run(e, 0.0001);
    expect(gate(e, 'QL')).toBeLessThan(0.1);
    e.load(bridge(0.5));
    run(e, 0.0001);
    expect(gate(e, 'QL')).toBeGreaterThan(10);
  });

  it('switches both off when shut down, with SD left open, and below its supply threshold', () => {
    let e = new Engine(bridge(5, 0));
    run(e, 0.001);
    expect([gate(e, 'QH'), gate(e, 'QL')].every((v) => v < 0.1)).toBe(true);
    expect(e.view('U')).toEqual({ status: 'Shut down' });

    const open = bridge(0);
    open.wires = open.wires.filter((w) => w.a.part !== 'VSD');
    e = new Engine(open);
    run(e, 0.001);
    expect(gate(e, 'QL')).toBeLessThan(0.1);

    e = new Engine(bridge(0, 5, 8)); // never reached 8.9 V
    run(e, 0.001);
    expect(gate(e, 'QL')).toBeLessThan(0.1);
    expect(e.view('U')).toEqual({ status: 'VCC under 8.9 V' });
    e.load(bridge(0, 5, 12));
    run(e, 0.001);
    e.load(bridge(0, 5, 8.5)); // above the 8.2 V it drops out at
    run(e, 0.001);
    expect(gate(e, 'QL')).toBeGreaterThan(8);
  });
});

describe('L298 motor driver', () => {
  /** Bridge A on 12 V with a 12 Ω load between its outputs and a 0.5 Ω current-sense resistor. */
  const driver = (in1: number, in2: number, enable = 5, logic = 5) =>
    sketchDesign(
      [
        ['V', 'vcc', { v: 12 }],
        ['V5', 'vcc', { v: logic }],
        ['V1', 'vcc', { v: in1 }],
        ['V2', 'vcc', { v: in2 }],
        ['VE', 'vcc', { v: enable }],
        ['G', 'gnd'],
        ['U', 'l298'],
        ['R', 'resistor', { r: 12 }],
        ['RS', 'resistor', { r: 0.5 }],
      ],
      [
        'V.p U.VS', 'V5.p U.VSS', 'U.GND G.p', 'V1.p U.IN1', 'V2.p U.IN2', 'VE.p U.ENA',
        'U.OUT1 R.a', 'R.b U.OUT2', 'U.SENSA RS.a', 'RS.b G.p', 'U.SENSB G.p',
      ],
    );
  const across = (e: Engine) => e.voltage('U', 'OUT1') - e.voltage('U', 'OUT2');

  it('drives the load one way or the other, losing the saturation voltage of both transistors', () => {
    let e = new Engine(driver(5, 0));
    run(e, 0.001);
    const amps = across(e) / 12;
    expect(amps).toBeCloseTo((12 - 2 * 0.7) / (12 + 0.65 + 0.5 + 0.5), 2);
    // Datasheet: total drop between 1.8 V and 3.2 V at 1 A.
    const drop = 12 - across(e) - e.voltage('U', 'SENSA');
    expect(drop).toBeGreaterThan(1.8);
    expect(drop).toBeLessThan(3.2);
    expect(e.voltage('U', 'SENSA')).toBeCloseTo(amps * 0.5, 3); // the load current, measured

    e = new Engine(driver(0, 5));
    run(e, 0.001);
    expect(across(e)).toBeCloseTo(-amps * 12, 3);
  });

  it('brakes with both inputs alike and lets go when disabled', () => {
    let e = new Engine(driver(5, 5));
    run(e, 0.001);
    expect(across(e)).toBeCloseTo(0, 6);
    expect(e.voltage('U', 'OUT1')).toBeCloseTo(11.3, 2);

    e = new Engine(driver(0, 0));
    run(e, 0.001);
    expect(across(e)).toBeCloseTo(0, 6);

    e = new Engine(driver(5, 0, 0));
    run(e, 0.001);
    expect(across(e)).toBeCloseTo(0, 6);
    expect(e.voltage('U', 'SENSA')).toBeCloseTo(0, 6);
  });

  it('does nothing without its logic supply, and reads 3.3 V inputs as high', () => {
    let e = new Engine(driver(5, 0, 5, 0));
    run(e, 0.001);
    expect(across(e)).toBeCloseTo(0, 6);
    expect(e.view('U')).toEqual({ status: 'No 5 V on VSS' });

    e = new Engine(driver(3.3, 0, 3.3));
    run(e, 0.001);
    expect(across(e)).toBeGreaterThan(8);
  });

  it('runs a motor forwards and backwards', () => {
    const design = driver(5, 0);
    Object.assign(design.parts.find((p) => p.id === 'R')!, { type: 'motor', params: { v: 12, rpm: 6000, stall: 1 } });
    const e = new Engine(design);
    run(e, 0.5);
    const forward = (e.view('R') as { rpm: number }).rpm;
    expect(forward).toBeGreaterThan(4000);
    design.parts.find((p) => p.id === 'V1')!.params.v = 0;
    design.parts.find((p) => p.id === 'V2')!.params.v = 5;
    e.load(design);
    run(e, 0.5);
    expect((e.view('R') as { rpm: number }).rpm).toBeCloseTo(-forward, -2);
  });
});

describe('Schottky diode part', () => {
  it('is placed as a Schottky and drops about 0.3 V', () => {
    const e = new Engine(
      sketchDesign(
        [['V', 'vcc', { v: 5 }], ['R', 'resistor', { r: 430 }], ['D', 'schottky'], ['G', 'gnd']],
        ['V.p R.a', 'R.b D.a', 'D.k G.p'],
      ),
    );
    run(e, 0.001);
    expect(getComponent('schottky')!.defaults.kind).toBe('schottky');
    expect(e.voltage('D', 'a')).toBeCloseTo(0.3, 1);
  });
});
