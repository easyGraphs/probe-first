import { pinPos, snap } from '../core/geometry';
import type { Part, Pt, Wire } from '../core/types';

export interface Segment {
  a: Pt;
  b: Pt;
  /** Index of the stretch between bend points this segment belongs to (0 = from the first pin). */
  index: number;
}

/** Expands pin → bends → pin into horizontal and vertical segments (horizontal first). */
export function routeSegments(points: Pt[]): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p = points[i];
    const q = points[i + 1];
    if (p.x !== q.x && p.y !== q.y) {
      const corner = { x: q.x, y: p.y };
      out.push({ a: p, b: corner, index: i }, { a: corner, b: q, index: i });
    } else {
      out.push({ a: p, b: q, index: i });
    }
  }
  return out;
}

export function wirePoints(wire: Wire, parts: Map<string, Part>): Pt[] | null {
  const a = parts.get(wire.a.part);
  const b = parts.get(wire.b.part);
  if (!a || !b) return null;
  return [pinPos(a, wire.a.pin), ...wire.pts, pinPos(b, wire.b.pin)];
}

export function pathData(points: Pt[]): string {
  const segs = routeSegments(points);
  if (!segs.length) return '';
  return `M${segs[0].a.x} ${segs[0].a.y}` + segs.map((s) => `L${s.b.x} ${s.b.y}`).join('');
}

/** The grid point on the wire closest to `p`, and which stretch of the wire it is on. */
export function nearestOnWire(points: Pt[], p: Pt): { at: Pt; index: number } | null {
  let best: { at: Pt; index: number; d: number } | null = null;
  for (const s of routeSegments(points)) {
    const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, Math.min(lo, hi)), Math.max(lo, hi));
    const at = { x: snap(clamp(p.x, s.a.x, s.b.x)), y: snap(clamp(p.y, s.a.y, s.b.y)) };
    const d = Math.hypot(at.x - p.x, at.y - p.y);
    if (!best || d < best.d) best = { at, index: s.index, d };
  }
  return best && { at: best.at, index: best.index };
}

/** Wire colour for a voltage: cool grey at 0 V through to warm orange at 5 V and above. */
export function voltageColor(v: number): string {
  const t = Math.min(1, Math.max(0, v / 5));
  const lo = [86, 104, 130];
  const hi = [255, 138, 61];
  const c = lo.map((l, i) => Math.round(l + (hi[i] - l) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
