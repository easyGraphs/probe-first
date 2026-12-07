import type { ComponentDefinition } from './component';

const components = new Map<string, ComponentDefinition>();
const listeners = new Set<() => void>();

/** Adds a component to the library. Registering an existing type replaces it. */
export function registerComponent(def: ComponentDefinition) {
  for (const pin of def.pins) {
    if (pin.x % 10 !== 0 || pin.y % 10 !== 0) {
      throw new Error(`Component "${def.type}": pin "${pin.id}" is off the 10 px grid`);
    }
  }
  if (new Set(def.pins.map((p) => p.id)).size !== def.pins.length) {
    throw new Error(`Component "${def.type}" has duplicate pin ids`);
  }
  components.set(def.type, def);
  listeners.forEach((fn) => fn());
}

export const getComponent = (type: string): ComponentDefinition | undefined => components.get(type);

export const listComponents = (): ComponentDefinition[] => [...components.values()];

/** Notifies when the library changes (components can be registered at any time). */
export function onRegistryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
