import { getComponent } from './registry';
import type { Design } from './types';

export const GROUND = -1;

export interface Netlist {
  /** Node index for "partId.pinId"; GROUND for anything tied to a ground symbol. */
  nodeOf: Map<string, number>;
  nodeCount: number;
  /** Connections made without a wire (matching net labels), as pairs of pin keys. */
  links: { a: string; b: string }[];
}

export const pinKey = (part: string, pin: string) => `${part}.${pin}`;

/** Groups pins joined by wires into electrical nodes. */
export function buildNetlist(design: Design): Netlist {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (parent.get(k) !== root) {
      const next = parent.get(k)!;
      parent.set(k, root);
      k = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return;
    parent.set(find(a), find(b));
  };

  const GND_KEY = '$gnd';
  parent.set(GND_KEY, GND_KEY);
  for (const part of design.parts) {
    const def = getComponent(part.type);
    if (!def) continue;
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id);
      parent.set(key, key);
      if (def.ground) union(key, GND_KEY);
    }
  }
  for (const w of design.wires) union(pinKey(w.a.part, w.a.pin), pinKey(w.b.part, w.b.pin));

  // Net labels: chain together every pin that carries the same name.
  const links: { a: string; b: string }[] = [];
  const named = new Map<string, string>();
  for (const part of design.parts) {
    const def = getComponent(part.type);
    const name = def?.net?.(part);
    if (!def || !name) continue;
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id);
      const previous = named.get(name);
      if (previous) {
        union(previous, key);
        links.push({ a: previous, b: key });
      }
      named.set(name, key);
    }
  }

  const groundRoot = find(GND_KEY);
  const index = new Map<string, number>();
  const nodeOf = new Map<string, number>();
  for (const key of parent.keys()) {
    if (key === GND_KEY) continue;
    const root = find(key);
    if (root === groundRoot) {
      nodeOf.set(key, GROUND);
      continue;
    }
    if (!index.has(root)) index.set(root, index.size);
    nodeOf.set(key, index.get(root)!);
  }
  return { nodeOf, nodeCount: index.size, links };
}
