import { getComponent } from './registry';
import type { Part, Pt } from './types';

export const GRID = 10;
export const snap = (v: number) => Math.round(v / GRID) * GRID;

export function rotate(p: Pt, rot: number): Pt {
  switch (rot & 3) {
    case 1:
      return { x: -p.y, y: p.x };
    case 2:
      return { x: -p.x, y: -p.y };
    case 3:
      return { x: p.y, y: -p.x };
    default:
      return { x: p.x, y: p.y };
  }
}

export function pinPos(part: Part, pinId: string): Pt {
  const pin = getComponent(part.type)?.pins.find((p) => p.id === pinId);
  if (!pin) return { x: part.x, y: part.y };
  const r = rotate(pin, part.rot);
  return { x: part.x + r.x, y: part.y + r.y };
}

const SI: [number, string][] = [
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
];

/** 4700 -> "4.7k", 1e-7 -> "100n" */
export function formatSI(v: number, digits = 3): string {
  if (!isFinite(v)) return '—';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  const [mul, suffix] = SI.find(([m]) => abs >= m * 0.9995) ?? SI[SI.length - 1];
  return `${parseFloat((v / mul).toPrecision(digits))}${suffix}`;
}

/** Parses "4.7k", "100n", "10u", "10µ", "1e-6" and plain numbers. */
export function parseSI(text: string): number | null {
  const m = text.trim().match(/^(-?\d*\.?\d+(?:e-?\d+)?)\s*([a-zA-Zµ]?)/);
  if (!m) return null;
  const mult: Record<string, number> = { M: 1e6, k: 1e3, K: 1e3, m: 1e-3, u: 1e-6, µ: 1e-6, n: 1e-9, p: 1e-12 };
  const value = parseFloat(m[1]) * (mult[m[2]] ?? 1);
  return isFinite(value) ? value : null;
}
