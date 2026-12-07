/**
 * Checks that apply to every registered component and every bundled example, with nothing
 * written per part. A new component or example is covered as soon as it is registered, so
 * these catch the common mistakes (a mistyped pin id, a param without a default, a model
 * that throws when nothing is connected) before anyone reviews the change.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import '../components';
import { getComponent, listComponents } from '../core/registry';
import type { Design, Part } from '../core/types';
import { EXAMPLES, loadExample } from '../examples';
import { Engine } from './engine';

const GRID = 10;
const components = listComponents();

/** One part on an otherwise empty sheet, with nothing connected to it. */
const alone = (type: string): { design: Design; part: Part } => {
  const def = getComponent(type)!;
  const part: Part = { id: `${def.prefix}1`, type, x: 0, y: 0, rot: 0, params: structuredClone(def.defaults) };
  return { design: { parts: [part], wires: [] }, part };
};

describe('every component', () => {
  it('there are components registered', () => {
    expect(components.length).toBeGreaterThan(30);
  });

  describe.each(components.map((def) => [def.type, def] as const))('%s', (_type, def) => {
    it('describes itself', () => {
      for (const field of ['type', 'name', 'category', 'hint', 'prefix'] as const) {
        expect(def[field], field).toBeTypeOf('string');
        expect(def[field].trim(), field).not.toBe('');
      }
      expect(def.box.w).toBeGreaterThan(0);
      expect(def.box.h).toBeGreaterThan(0);
    });

    it('has uniquely named pins on the grid', () => {
      const ids = def.pins.map((p) => p.id);
      expect(new Set(ids).size, 'pin ids must be unique').toBe(ids.length);
      for (const pin of def.pins) {
        expect(pin.id).not.toBe('');
        expect(pin.x % GRID === 0 && pin.y % GRID === 0, `pin ${pin.id} at ${pin.x},${pin.y} is off the ${GRID} px grid`).toBe(true);
      }
    });

    it('has a default for every editable value', () => {
      for (const param of def.params) {
        expect(def.defaults, `param "${param.key}" has no default`).toHaveProperty(param.key);
        if (param.kind === 'select') {
          expect(param.options?.length, `select "${param.key}" needs options`).toBeGreaterThan(0);
          expect(param.options, `default of "${param.key}"`).toContain(def.defaults[param.key]);
        }
      }
      for (const key of def.transient ?? []) expect(def.defaults, `transient "${key}" has no default`).toHaveProperty(key);
    });

    it('draws without a running simulation', () => {
      const { part } = alone(def.type);
      const svg = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement('svg', null, node));
      expect(() => svg(createElement(def.Symbol, { part, live: undefined, voltage: null }))).not.toThrow();
      if (def.Icon) expect(() => svg(createElement(def.Icon!))).not.toThrow();
      if (def.valueLabel) expect(def.valueLabel(part)).toBeTypeOf('string');
    });

    it('simulates with nothing connected, and survives a rebuild', () => {
      const { design, part } = alone(def.type);
      const engine = new Engine(design);
      expect(engine.fault, 'fault while loading').toBeNull();
      engine.advance(0.02, 20_000);
      expect(engine.fault, 'fault while running').toBeNull();
      for (const pin of def.pins) {
        expect(Number.isFinite(engine.voltage(part.id, pin.id)), `voltage at ${pin.id} is not a number`).toBe(true);
      }
      expect(() => engine.view(part.id)).not.toThrow();

      // Every edit while simulating rebuilds the circuit and hands the old device to adopt().
      engine.load(design);
      engine.advance(0.02, 20_000);
      expect(engine.fault, 'fault after a rebuild').toBeNull();
      expect(Number.isFinite(engine.time)).toBe(true);
    });
  });
});

describe('every example', () => {
  it('has a unique id', () => {
    const ids = EXAMPLES.map((ex) => ex.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  describe.each(EXAMPLES.map((ex) => [ex.id, ex] as const))('%s', (_id, ex) => {
    const design = loadExample(ex.id);

    it('uses registered parts and wires existing pins', () => {
      const parts = new Map(design.parts.map((p) => [p.id, p]));
      expect(parts.size, 'part ids must be unique').toBe(design.parts.length);
      for (const part of design.parts) expect(getComponent(part.type), `unknown part type "${part.type}"`).toBeDefined();
      for (const wire of design.wires) {
        for (const end of [wire.a, wire.b]) {
          const part = parts.get(end.part);
          expect(part, `wire to missing part ${end.part}`).toBeDefined();
          const pins = getComponent(part!.type)!.pins.map((p) => p.id);
          expect(pins, `${end.part} has no pin "${end.pin}"`).toContain(end.pin);
        }
      }
    });

    it('ships firmware built from its sketch', () => {
      if (!ex.sketch) return;
      const programmed = design.parts.filter((p) => p.params.code);
      expect(programmed.length, 'no part carries the sketch').toBeGreaterThan(0);
      for (const part of programmed) {
        expect(part.params.hex, `run "npm run build:examples" to compile ${ex.id}`).toMatch(/^:[0-9A-F]{8,}/i);
      }
    });

    it('runs without a fault', () => {
      const engine = new Engine(design);
      expect(engine.fault, 'fault while loading').toBeNull();
      engine.advance(0.05, 30_000);
      expect(engine.fault, 'fault while running').toBeNull();
      expect(engine.time).toBeGreaterThan(0.04);
    });
  });
});
