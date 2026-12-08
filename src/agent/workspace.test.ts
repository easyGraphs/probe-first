import { afterEach, describe, expect, it } from 'vitest';
import { getComponent } from '../core/registry';
import { loadExample } from '../examples';
import { setCompiler, Workspace, type Operation } from './index';

/** An LED on 5 V through a resistor. */
const LED: Operation[] = [
  { op: 'add', type: 'vcc', params: { v: 5 } },
  { op: 'add', type: 'resistor', params: { r: '330' } },
  { op: 'add', type: 'led', params: { color: 'red' } },
  { op: 'add', type: 'gnd', id: 'G1' },
  { op: 'connect', a: 'V1.p', b: 'R1.a' },
  { op: 'connect', a: 'R1.b', b: 'D1.a' },
  { op: 'connect', a: 'D1.k', b: 'G1.p' },
];

describe('agent workspace', () => {
  afterEach(() => setCompiler(null));

  it('lists the library, and describes parts in full when asked', () => {
    const w = new Workspace();
    const all = w.findParts();
    expect(all.parts).toContain('resistor: Resistor [Passive]');
    expect(all.parts.length).toBeGreaterThan(40);

    const [chip] = w.findParts({ types: ['ir2104'] }).parts as any[];
    expect(chip.pins).toEqual(['VCC', 'IN', 'SD (SD̅)', 'COM', 'VB', 'HO', 'VS', 'LO']);
    const diodes = w.findParts({ query: 'schottky diode' }).parts as any[];
    expect(diodes.map((d) => d.type)).toEqual(['diode', 'schottky']);
    const diode = diodes[1];
    expect(diode.params.find((p: any) => p.key === 'kind')).toMatchObject({ default: 'schottky', options: ['rectifier', 'schottky', 'zener'] });
    expect(w.findParts({ types: ['nope'] })).toEqual({ parts: [], unknown: ['nope'] });
    // A board's default sketch is not poured into the answer.
    const [uno] = w.findParts({ types: ['atmega328p'] }).parts as any[];
    expect(JSON.stringify(uno).length).toBeLessThan(2500);
  });

  it('builds a circuit from operations, names the parts and reports the nets', () => {
    const w = new Workspace();
    const result = w.edit(LED);
    expect(result).toEqual({ applied: 7, added: ['V1', 'R1', 'D1', 'G1'], warnings: [] });
    const described = w.describe();
    expect(described.parts[1]).toEqual({ id: 'R1', type: 'resistor', params: { r: 330 } });
    expect(described.nets).toEqual({ N1: ['V1.p', 'R1.a'], N2: ['R1.b', 'D1.a'], GND: ['D1.k'] });
    // Parts are set apart from each other, so nothing lies on top of anything.
    const xs = w.design.parts.map((p) => p.x);
    expect(new Set(xs).size).toBe(4);
  });

  it('applies all steps or none, and says which step was wrong', () => {
    const w = new Workspace();
    w.edit(LED);
    const before = w.exportDesign();
    const bad: [Operation[], RegExp][] = [
      [[{ op: 'add', type: 'resistor' }, { op: 'connect', a: 'R2.a', b: 'D1.x' }], /Step 2 \(connect\): D1 \(led\) has no pin "x"\. Its pins: a, k/],
      [[{ op: 'connect', a: 'R1.a', b: 'U7.D13' }], /there is no part "U7"/],
      [[{ op: 'connect', a: 'R1.a', b: 'R1' }], /not a pin; write it as Part\.Pin/],
      [[{ op: 'add', type: 'flux-capacitor' }], /Step 1 \(add\): there is no part type/],
      [[{ op: 'set', part: 'R1', params: { ohms: 5 } }], /resistor has no parameter "ohms"\. It has: r/],
      [[{ op: 'set', part: 'R1', params: { r: 'lots' } }], /not a number/],
      [[{ op: 'set', part: 'D1', params: { color: 'pink' } }], /must be one of/],
      [[{ op: 'add', type: 'led', id: 'D1' }], /already a part "D1"/],
      [[{ op: 'disconnect', a: 'V1.p', b: 'D1.k' }], /no wire joins/],
      [[{ op: 'remove', part: 'R9' }], /no part "R9"/],
      [[{ op: 'connect', a: 'R1.a', b: 'R1.a' }], /itself/],
      [[{ op: 'weld' } as any], /unknown operation/],
    ];
    for (const [ops, message] of bad) {
      expect(() => w.edit(ops)).toThrow(message);
      expect(w.exportDesign()).toEqual(before);
    }
  });

  it('removes, disconnects and renames, and warns about what is left hanging', () => {
    const w = new Workspace();
    w.edit(LED);
    w.edit([{ op: 'connect', a: 'R1.a', b: 'V1.p' }]); // already there, the other way round
    expect(w.design.wires).toHaveLength(3);

    expect(w.edit([{ op: 'rename', part: 'D1', to: 'LED_A' }]).warnings).toEqual([]);
    expect(w.describe().nets.GND).toEqual(['LED_A.k']);
    expect(w.edit([{ op: 'disconnect', a: 'LED_A.k' }]).warnings).toEqual(['Unconnected pins: LED_A.k.']);
    expect(w.edit([{ op: 'remove', part: 'G1' }, { op: 'add', type: 'capacitor' }]).warnings).toEqual([
      'No ground: add a "gnd" part, or no voltage has a reference.',
      'Not connected to anything: C1.',
      'Unconnected pins: LED_A.k.',
    ]);
    w.edit([{ op: 'remove', part: 'R1' }]);
    expect(w.design.wires).toHaveLength(0);
  });

  it('runs the circuit and measures it', async () => {
    const w = new Workspace();
    w.edit(LED);
    expect(() => w.measure()).toThrow(/not running/);
    const state = await w.run({ seconds: 0.3 });
    expect(state).toEqual({ simulating: true, time: 0.3, limits: [] });

    const m = w.measure({ pins: ['D1.a', 'V1.p'], parts: ['D1', 'G1'] }) as any;
    expect(m.volts['V1.p']).toBeCloseTo(5, 3);
    expect(m.volts['D1.a']).toBeGreaterThan(1.5);
    const amps = (5 - m.volts['D1.a']) / 330;
    expect(m.parts.D1.shows.current).toBeCloseTo(amps, 4);
    expect(m.parts.D1.watts).toBeCloseTo(amps * m.volts['D1.a'], 3);
    expect(m.parts.G1).toEqual({}); // asked for by name, so listed
    expect(m.totalWatts).toBeCloseTo(5 * amps, 3);

    // An edit while it runs takes effect, as in the editor.
    w.edit([{ op: 'set', part: 'R1', params: { r: '3.3k' } }]);
    await w.run({ seconds: 0.3 });
    const dimmer = w.measure() as any;
    expect(dimmer.parts.D1.shows.current).toBeLessThan(amps / 5);
    expect(dimmer.parts.G1).toBeUndefined(); // nothing to show, not asked for
    expect((await w.simulate('stop')).simulating).toBe(false);
  });

  it('runs firmware, reads its serial output and sends to it', async () => {
    const w = new Workspace();
    const loaded = w.importDesign(JSON.stringify(loadExample('esp32c3')));
    expect(loaded.parts).toBeGreaterThan(10);
    expect(w.describe().parts.find((p) => p.id === 'U1')!.params!.hex).toMatch(/^\(\d+ characters\)$/);
    await w.run({ seconds: 0.7, send: [{ part: 'U1', text: 'hello\n' }] });
    const m = w.measure({ parts: ['U1', 'TP1'] }) as any;
    expect(m.parts.U1.shows).toEqual({ status: null });
    expect(m.parts.U1.serial).toMatch(/pot = \d\.\d\d V/);
    expect(m.parts.TP1.shows.frequency).toBeCloseTo(1000, -1);
    // The same signal over a longer stretch, and a window that makes no sense.
    const longer = w.measure({ parts: ['TP1'], window: 0.2 }) as any;
    expect(longer.parts.TP1.shows.frequency).toBeCloseTo(1000, -1);
    expect(longer.parts.TP1.shows.max).toBeGreaterThan(3);
    expect(() => w.measure({ window: 0 })).toThrow(/window/);
    await expect(w.run({ seconds: 0.1, send: [{ part: 'U9', text: 'x' }] })).rejects.toThrow(/no part "U9"/);
  });

  it('builds a sketch with the compiler it is given before starting', async () => {
    const built: string[] = [];
    const hex = loadExample('blink').parts.find((p) => p.type === 'atmega328p')!.params.hex;
    setCompiler(async (code, chip) => {
      built.push(`${chip}:${code.length}`);
      if (code.includes('broken')) throw new Error('sketch.ino:1: error: expected unqualified-id');
      return hex;
    });
    const w = new Workspace();
    w.edit([
      { op: 'add', type: 'atmega328p', params: { code: 'void setup(){} void loop(){}' } },
      { op: 'add', type: 'vcc' },
      { op: 'add', type: 'gnd', id: 'G1' },
      { op: 'connect', a: 'V1.p', b: 'U1.VCC' },
      { op: 'connect', a: 'U1.GND', b: 'G1.p' },
      // Pins by what is printed beside them: D13 is PB5, A0 is PC0, TX is PD1.
      { op: 'add', type: 'resistor' },
      { op: 'connect', a: 'U1.D13', b: 'R1.a' },
      { op: 'connect', a: 'U1.A0', b: 'R1.b' },
    ]);
    expect(w.design.wires.slice(2).map((x) => x.a.pin)).toEqual(['PB5', 'PC0']);
    expect(w.describe().warnings).toEqual([]); // a chip's free pins are not a mistake
    expect(() => w.edit([{ op: 'connect', a: 'U1.TX', b: 'U1.D99' }])).toThrow(/has no pin "D99"\. Its pins: VCC, RESET \(RESET̅\), PC0 \(A0\)/);
    await w.run({ seconds: 0.05 });
    expect(built).toEqual(['atmega328p:28']);
    expect((w.measure({ parts: ['U1'] }) as any).parts.U1.shows).toEqual({ status: null });
    await w.run({ seconds: 0.05 });
    expect(built).toHaveLength(1); // not rebuilt while unchanged

    await w.simulate('stop');
    w.edit([{ op: 'set', part: 'U1', params: { code: 'broken' } }]);
    await expect(w.simulate('start')).rejects.toThrow(/U1 could not be built:\nsketch\.ino:1: error/);
  });

  it('refuses what is not a design, keeps unknown parts, and limits a run', async () => {
    const w = new Workspace();
    expect(() => w.importDesign({ nodes: [] })).toThrow(/not a design/);
    const result = w.importDesign({ parts: [{ id: 'X1', type: 'acme/thing', x: 0, y: 0, rot: 0, params: {} }], wires: [] });
    expect(result.warnings[0]).toMatch(/Unknown part types.*acme\/thing/);
    expect(w.describe().parts[0]).toEqual({ id: 'X1', type: 'acme/thing', problem: 'unknown part type' });
    await expect(w.run({ seconds: 0 })).rejects.toThrow(/between 0 and 60/);
    await expect(w.run({ seconds: 600 })).rejects.toThrow(/between 0 and 60/);
    await expect(w.simulate('reset')).rejects.toThrow(/not running/);
  });
});

describe('ratings, checked while running', () => {
  it('reports an LED without its resistor and a resistor that would burn', async () => {
    const w = new Workspace();
    w.edit([
      { op: 'add', type: 'vcc', params: { v: 5 } },
      { op: 'add', type: 'gnd', id: 'G1' },
      { op: 'add', type: 'resistor', params: { r: '47' } },
      { op: 'add', type: 'led' },
      { op: 'connect', a: 'V1.p', b: 'R1.a' },
      { op: 'connect', a: 'R1.b', b: 'D1.a' },
      { op: 'connect', a: 'D1.k', b: 'G1.p' },
      // Ten ohms straight across the supply: 2.5 W in a quarter-watt part.
      { op: 'add', type: 'resistor', params: { r: '10' } },
      { op: 'connect', a: 'V1.p', b: 'R2.a' },
      { op: 'connect', a: 'R2.b', b: 'G1.p' },
    ]);
    const { limits } = (await w.run({ seconds: 0.5 })) as any;
    expect(limits).toHaveLength(2);
    expect(limits[0]).toMatch(/^D1 current: 6\d(\.\d+)?mA, rated for 30mA$/);
    expect(limits[1]).toMatch(/^R2 power: 2\.(49|5)W, rated for 250mW$/); // the supply sags a little under 0.5 A
    // Put right, the same run is clean.
    w.edit([{ op: 'set', part: 'R1', params: { r: '330' } }, { op: 'remove', part: 'R2' }]);
    expect(((await w.run({ seconds: 0.5 })) as any).limits).toEqual([]);
  });

  it('reports a chip pin driven past its rating and one held above the supply', async () => {
    const w = new Workspace();
    w.importDesign(JSON.stringify(loadExample('blink')));
    // The example's LED has a resistor; take it out of the path.
    const led = w.design.parts.find((p) => p.type === 'led')!;
    const r = w.design.parts.find((p) => p.type === 'resistor')!;
    w.edit([{ op: 'remove', part: r.id }, { op: 'connect', a: 'U1.D13', b: `${led.id}.a` }]);
    const direct = (await w.run({ seconds: 1.2 })) as any;
    expect(direct.limits.join('\n')).toMatch(/U1 current at pin PB5: \d+(\.\d+)?mA, rated for 40mA/);
    expect(direct.limits.join('\n')).toMatch(new RegExp(`${led.id} current`));

    const esp = new Workspace();
    esp.importDesign(JSON.stringify(loadExample('esp32c3')));
    esp.edit([{ op: 'add', type: 'vcc', params: { v: 5 } }, { op: 'connect', a: 'V9.p', b: 'U1.IO4' }].map((o) => (o.op === 'add' ? { ...o, id: 'V9' } : o)) as Operation[]);
    const five = (await esp.run({ seconds: 0.2 })) as any;
    expect(five.limits.join('\n')).toMatch(/U1 voltage at pin IO4: 5V, rated for 3\.8V/);
  });

  it('every part with ratings stays within them at rest', () => {
    // A check on the checks: nothing may complain about a circuit that draws nothing.
    const w = new Workspace();
    const quiet = { view: undefined, voltage: () => 0, watts: 0 };
    for (const line of w.findParts().parts as string[]) {
      const type = line.slice(0, line.indexOf(':'));
      const [described] = w.findParts({ types: [type] }).parts as any[];
      expect(described.type).toBe(type);
    }
    w.edit([{ op: 'add', type: 'npn' }, { op: 'add', type: 'nmos' }, { op: 'add', type: 'rgbled' }, { op: 'add', type: 'esp32s3' }]);
    for (const part of w.design.parts) {
      expect(getComponent(part.type)!.limits!(part, quiet), part.type).toEqual([]);
    }
  });
});

describe('a script of things done during a run', () => {
  /** A button to 5 V with a pull-down, lighting an LED. */
  const BUTTON: Operation[] = [
    { op: 'add', type: 'vcc', params: { v: 5 } },
    { op: 'add', type: 'gnd', id: 'G1' },
    { op: 'add', type: 'button' },
    { op: 'add', type: 'resistor', params: { r: '330' } },
    { op: 'add', type: 'led' },
    { op: 'connect', a: 'V1.p', b: 'SW1.a' },
    { op: 'connect', a: 'SW1.b', b: 'R1.a' },
    { op: 'connect', a: 'R1.b', b: 'D1.a' },
    { op: 'connect', a: 'D1.k', b: 'G1.p' },
  ];

  it('presses, releases and measures at the times given', async () => {
    const w = new Workspace();
    w.edit(BUTTON);
    const result = (await w.run({
      seconds: 0.6,
      script: [
        { at: 0.1, measure: { pins: ['R1.a'] } },
        { at: 0.2, set: { part: 'SW1', params: { pressed: true } } },
        { at: 0.3, measure: { pins: ['R1.a'], parts: ['D1'] } },
        { at: 0.4, set: { part: 'SW1', params: { pressed: false } } },
        { at: 0.6, measure: { pins: ['R1.a'] } },
      ],
    })) as any;
    expect(result.time).toBe(0.6);
    expect(result.measurements.map((m: any) => m.at)).toEqual([0.1, 0.3, 0.6]);
    const volts = result.measurements.map((m: any) => m.volts['R1.a']);
    expect(volts[0]).toBeLessThan(0.1);
    expect(volts[1]).toBeCloseTo(5, 1);
    expect(volts[2]).toBeLessThan(0.1);
    expect(result.measurements[1].time).toBeCloseTo(0.3, 6);
    expect(result.measurements[1].parts.D1.shows.current).toBeGreaterThan(0.005);
    expect(w.design.parts.find((p) => p.id === 'SW1')!.params.pressed).toBe(false);
    // What the script did is not reported back as the user's doing.
    expect(w.describe().changedByUser).toBeUndefined();
  });

  it('checks the whole script before the run starts', async () => {
    const w = new Workspace();
    w.edit(BUTTON);
    const bad: [any, RegExp][] = [
      [{ at: 0.9, measure: {} }, /Script step 1: "at" is a time from the start of this run, 0 to 0\.5 s/],
      [{ at: 0.1 }, /give "set", "send" or "measure"/],
      [{ at: 0.1, set: { part: 'SW7', params: { pressed: true } } }, /no part "SW7"/],
      [{ at: 0.1, set: { part: 'SW1', params: { held: true } } }, /button has no parameter "held"/],
      [{ at: 0.1, send: { part: 'U1', text: 'x' } }, /no part "U1"/],
    ];
    for (const [step, message] of bad) {
      await expect(w.run({ seconds: 0.5, script: [{ at: 0, measure: {} }, step].slice(1) })).rejects.toThrow(message);
    }
    expect(w.describe().simulating).toBe(false);
  });
});

describe('set_firmware', () => {
  afterEach(() => setCompiler(null));

  it('builds the new source at once, keeps it when it does not build, and restarts a running board', async () => {
    const hex = loadExample('blink').parts.find((p) => p.type === 'atmega328p')!.params.hex;
    const built: string[] = [];
    setCompiler(async (code) => {
      built.push(code);
      if (code.includes('broken')) throw new Error('sketch.ino:1: error: expected unqualified-id');
      return hex;
    });
    const w = new Workspace();
    w.importDesign(JSON.stringify(loadExample('blink')));
    await w.run({ seconds: 0.2 });
    const before = (w.measure() as any).time;

    const done = (await w.setFirmware({ part: 'U1', source: 'void setup(){} void loop(){} // v2' })) as any;
    expect(done).toMatchObject({ built: true, simulating: true, note: 'U1 restarted with the new firmware.' });
    expect(done.time).toBe(before);
    expect(built).toEqual(['void setup(){} void loop(){} // v2']);
    expect(w.design.parts.find((p) => p.id === 'U1')!.params.code).toContain('// v2');

    await expect(w.setFirmware({ part: 'U1', source: 'broken' })).rejects.toThrow(/U1 could not be built; the source is kept as you gave it:\nsketch\.ino:1: error/);
    expect(w.design.parts.find((p) => p.id === 'U1')!.params.code).toBe('broken');
    await expect(w.setFirmware({ part: 'R1', source: 'x' })).rejects.toThrow(/R1 \(resistor\) does not run firmware/);
    await expect(w.setFirmware({ part: 'U9', source: 'x' })).rejects.toThrow(/no part "U9"/);
    await expect(w.setFirmware({ part: 'U1', source: ' ' })).rejects.toThrow(/whole source/);
  });

  it('takes an ESPHome configuration for a board set to ESPHome', async () => {
    const w = new Workspace();
    w.importDesign(JSON.stringify(loadExample('esphome')));
    const yaml = w.design.parts.find((p) => p.id === 'U1')!.params.yaml as string;
    const renamed = yaml.replace(/name: .*/, 'name: bench-device');
    await w.setFirmware({ part: 'U1', source: renamed });
    const part = w.design.parts.find((p) => p.id === 'U1')!;
    expect(part.params.yaml).toBe(renamed);
    expect(part.params.yamlLive).toBe(renamed);
    await expect(w.setFirmware({ part: 'U1', source: 'esphome: [' })).rejects.toThrow(/could not be built/);
  });
});
