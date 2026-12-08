import { describe, expect, it } from 'vitest';
import { pinPos } from '../core/geometry';
import { EXAMPLES, loadExample } from '../examples';
import { Workspace, type Operation } from './index';
import { layoutFaults, tidy } from './layout';

/** A board with two LEDs, a button and a pot, each with its own ground. */
const BOARD: Operation[] = [
  { op: 'add', type: 'atmega328p' },
  { op: 'add', type: 'vcc', params: { v: 5 } },
  { op: 'add', type: 'gnd', id: 'G1' },
  { op: 'connect', a: 'V1.p', b: 'U1.VCC' },
  { op: 'connect', a: 'U1.GND', b: 'G1.p' },
  { op: 'add', type: 'resistor', params: { r: '220' } },
  { op: 'add', type: 'led' },
  { op: 'add', type: 'gnd', id: 'G2' },
  { op: 'connect', a: 'U1.D13', b: 'R1.a' },
  { op: 'connect', a: 'R1.b', b: 'D1.a' },
  { op: 'connect', a: 'D1.k', b: 'G2.p' },
  { op: 'add', type: 'resistor', params: { r: '220' } },
  { op: 'add', type: 'led', params: { color: 'green' } },
  { op: 'add', type: 'gnd', id: 'G3' },
  { op: 'connect', a: 'U1.D12', b: 'R2.a' },
  { op: 'connect', a: 'R2.b', b: 'D2.a' },
  { op: 'connect', a: 'D2.k', b: 'G3.p' },
  { op: 'add', type: 'button' },
  { op: 'add', type: 'gnd', id: 'G4' },
  { op: 'connect', a: 'U1.D2', b: 'SW1.a' },
  { op: 'connect', a: 'SW1.b', b: 'G4.p' },
  { op: 'add', type: 'pot' },
  { op: 'add', type: 'vcc', params: { v: 5 } },
  { op: 'add', type: 'gnd', id: 'G5' },
  { op: 'connect', a: 'RV1.w', b: 'U1.A0' },
  { op: 'connect', a: 'V2.p', b: 'RV1.a' },
  { op: 'connect', a: 'RV1.b', b: 'G5.p' },
];

const CLEAN = { throughBodies: 0, shared: 0, overlapping: 0 };
const places = (w: Workspace) => w.design.parts.map((p) => [p.id, p.x, p.y, p.rot]);

describe('layout', () => {
  it('places new parts on the grid, clear of each other, with wires that cross no part', () => {
    const w = new Workspace();
    w.edit(BOARD);
    expect(layoutFaults(w.design)).toEqual(CLEAN);
    for (const part of w.design.parts) {
      expect(part.x % 10 === 0 && part.y % 10 === 0, part.id).toBe(true);
    }
    for (const wire of w.design.wires) {
      for (const p of wire.pts) expect(p.x % 10 === 0 && p.y % 10 === 0, wire.id).toBe(true);
    }
    // A series resistor lies in line with the chip pin it hangs on, joined by one straight wire.
    const byId = new Map(w.design.parts.map((p) => [p.id, p]));
    const pin = pinPos(byId.get('U1')!, 'PB4');
    const lead = pinPos(byId.get('R2')!, 'a');
    expect(lead.y).toBe(pin.y);
    expect(lead.x).toBeGreaterThan(pin.x);
    expect(w.design.wires.find((x) => x.a.pin === 'PB4')!.pts).toEqual([]);
    // The one on the next pin is set to the side of it, clear of the first one's label.
    expect(Math.abs(pinPos(byId.get('R1')!, 'a').y - lead.y)).toBeGreaterThanOrEqual(40);
  });

  it('leaves what is on the sheet alone when more is added', () => {
    const w = new Workspace();
    w.edit(BOARD);
    const before = places(w);
    const wires = JSON.stringify(w.design.wires);
    w.edit([
      { op: 'add', type: 'probe', id: 'TP1' },
      { op: 'connect', a: 'TP1.p', b: 'U1.D13' },
      { op: 'add', type: 'buzzer' },
      { op: 'add', type: 'gnd', id: 'G6' },
      { op: 'connect', a: 'U1.D9', b: 'BZ1.a' },
      { op: 'connect', a: 'BZ1.b', b: 'G6.p' },
    ]);
    expect(places(w).slice(0, before.length)).toEqual(before);
    expect(JSON.stringify(w.design.wires.slice(0, 13))).toBe(wires);
    expect(layoutFaults(w.design)).toEqual(CLEAN);
    // Changing a value moves nothing either.
    w.edit([{ op: 'set', part: 'R1', params: { r: '1k' } }]);
    expect(places(w).slice(0, before.length)).toEqual(before);
  });

  it('copes with one ground and one supply shared by everything', () => {
    const w = new Workspace();
    w.edit([
      { op: 'add', type: 'vcc', params: { v: 12 } },
      { op: 'add', type: 'gnd', id: 'G1' },
      { op: 'add', type: 'resistor', params: { r: '1k' } },
      { op: 'add', type: 'resistor', params: { r: '2k' } },
      { op: 'add', type: 'capacitor' },
      { op: 'add', type: 'nmos' },
      { op: 'add', type: 'motor' },
      { op: 'add', type: 'schottky' },
      { op: 'connect', a: 'V1.p', b: 'R1.a' },
      { op: 'connect', a: 'R1.b', b: 'R2.a' },
      { op: 'connect', a: 'R2.b', b: 'G1.p' },
      { op: 'connect', a: 'R1.b', b: 'M1.G' },
      { op: 'connect', a: 'C1.a', b: 'R1.b' },
      { op: 'connect', a: 'C1.b', b: 'G1.p' },
      { op: 'connect', a: 'M1.S', b: 'G1.p' },
      { op: 'connect', a: 'V1.p', b: 'M2.a' },
      { op: 'connect', a: 'M2.b', b: 'M1.D' },
      { op: 'connect', a: 'D1.a', b: 'M1.D' },
      { op: 'connect', a: 'D1.k', b: 'V1.p' },
    ]);
    expect(layoutFaults(w.design)).toEqual(CLEAN);
  });

  it('gives unconnected parts a place of their own', () => {
    const w = new Workspace();
    w.edit([{ op: 'add', type: 'resistor' }, { op: 'add', type: 'atmega328p' }, { op: 'add', type: 'led' }]);
    expect(layoutFaults(w.design)).toEqual(CLEAN);
  });

  it('tidies a circuit without changing what is connected to what', async () => {
    const w = new Workspace();
    w.edit(BOARD);
    const nets = w.describe().nets;
    // Everything heaped on one spot, as a design written by hand might arrive.
    const heap = w.exportDesign();
    for (const part of heap.parts) Object.assign(part, { x: 0, y: 0, rot: 0 });
    for (const wire of heap.wires) wire.pts = [];
    w.importDesign(heap);
    expect(layoutFaults(w.design).overlapping).toBeGreaterThan(10);
    expect(w.tidy()).toEqual({ parts: 14, wires: 13, ...CLEAN });
    expect(w.describe().nets).toEqual(nets);
  });

  it('tidies every example without parts on top of each other', () => {
    for (const example of EXAMPLES) {
      const design = loadExample(example.id);
      tidy(design);
      const faults = layoutFaults(design);
      expect(faults.overlapping, example.id).toBe(0);
      for (const part of design.parts) expect(Number.isFinite(part.x + part.y), `${example.id} ${part.id}`).toBe(true);
    }
  });
});

describe('picture', () => {
  it('draws the circuit as a standalone SVG', () => {
    const w = new Workspace();
    w.edit(BOARD);
    const svg = w.picture();
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg).toContain('ATmega328P');
    expect(svg).toContain('>R1  220Ω<');
    expect(svg).toContain('--ink:#d7e3f4'); // the colours the symbols name travel with the image
    expect(svg.match(/<path d="M/g)!.length).toBeGreaterThanOrEqual(13);
    expect(svg).not.toMatch(/NaN|undefined/);
    expect(new Workspace().picture()).toContain('</svg>'); // an empty sheet is still an image
  });

  it('shows the live state while simulating', async () => {
    const w = new Workspace();
    w.edit([
      { op: 'add', type: 'vcc', params: { v: 5 } },
      { op: 'add', type: 'resistor', params: { r: '330' } },
      { op: 'add', type: 'led' },
      { op: 'add', type: 'gnd', id: 'G1' },
      { op: 'connect', a: 'V1.p', b: 'R1.a' },
      { op: 'connect', a: 'R1.b', b: 'D1.a' },
      { op: 'connect', a: 'D1.k', b: 'G1.p' },
    ]);
    const still = w.picture();
    expect(still).toContain('stroke="var(--wire)"');
    await w.run({ seconds: 0.1 });
    const live = w.picture();
    expect(live).toContain('stroke="rgb(255,138,61)"'); // the 5 V wire
    expect(live).not.toBe(still);
  });
});
