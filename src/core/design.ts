import { getComponent } from './registry';
import type { Design } from './types';

/**
 * Makes a loaded design safe to use: fills in default params, and drops wires
 * that point at pins which do not exist. Parts whose component is not
 * registered are kept (and drawn as placeholders) so nothing is lost.
 */
export function normalizeDesign(design: Design): Design {
  const parts = (design.parts ?? []).map((p) => ({
    ...p,
    rot: ((p.rot ?? 0) & 3) as 0 | 1 | 2 | 3,
    params: { ...getComponent(p.type)?.defaults, ...p.params },
  }));
  const hasPin = (ref: { part: string; pin: string }) => {
    const part = parts.find((p) => p.id === ref?.part);
    const def = part && getComponent(part.type);
    return !!part && (!def || def.pins.some((pin) => pin.id === ref.pin));
  };
  const wires = (design.wires ?? [])
    .filter((w) => hasPin(w.a) && hasPin(w.b))
    .map((w) => ({ ...w, pts: w.pts ?? [] }));
  return { parts, wires };
}
