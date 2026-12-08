/**
 * Arranges a circuit so that a person can read it: where parts go, which way they face, and the
 * path each wire takes.
 *
 * Placing works outwards from parts that already have a place. A part is put beside the pin it is
 * wired to, on the side that pin sticks out of, turned to face it, and moved along until it is
 * clear of everything else. Run on every part at once this is the "tidy" of a whole circuit.
 *
 * Routing tries a handful of right-angled paths for each wire and keeps the cheapest: paths
 * through a part's body or along another net's wire cost most, then crossings, bends and length.
 * Neither step looks ahead, so the result is tidy rather than optimal.
 */
import { pinPos, rotate, snap } from '../core/geometry';
import { buildNetlist, pinKey } from '../core/netlist';
import { getComponent } from '../core/registry';
import type { Design, Part, Pt, Rot, Wire } from '../core/types';
import { routeSegments } from '../ui/wires';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the first part of an empty sheet goes. */
const ORIGIN = { x: 400, y: 300 };
/** Space kept clear around a body, and under it for the label. */
const MARGIN = 14;
const LABEL_ROOM = 16;
const LABEL_SIDE = 50;
/** Wire length between a pin and the part placed next to it; longer beside a chip, where wires fan out. */
const REACH = 40;
const REACH_CHIP = 100;
/** A part with more pins than this is a chip: it is not turned, and its neighbours keep their distance. */
const CHIP_PINS = 4;

const UNKNOWN_BOX: Box = { x: -15, y: -15, w: 30, h: 30 };

/** A part's body on the sheet, rotation applied. */
export function partBox(part: Part): Box {
  const box = getComponent(part.type)?.box ?? UNKNOWN_BOX;
  const a = rotate({ x: box.x, y: box.y }, part.rot);
  const b = rotate({ x: box.x + box.w, y: box.y + box.h }, part.rot);
  return { x: part.x + Math.min(a.x, b.x), y: part.y + Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** The space a part needs: its body, a margin, and room for its label where the editor draws it. */
function room(part: Part): Box {
  const b = partBox(part);
  const beside = getComponent(part.type)?.labelBeside;
  const left = !beside && part.rot & 1 ? LABEL_SIDE : 0; // upright parts are labelled on their left
  const right = beside ? LABEL_SIDE : 0;
  const below = !beside && !(part.rot & 1) ? LABEL_ROOM : 0;
  return { x: b.x - MARGIN - left, y: b.y - MARGIN, w: b.w + 2 * MARGIN + left + right, h: b.h + 2 * MARGIN + below };
}

/** The direction a pin sticks out of its part, as a unit step on the sheet. */
function facing(part: Part, pinId: string): Pt {
  const def = getComponent(part.type);
  const pin = def?.pins.find((p) => p.id === pinId);
  if (!def || !pin) return { x: 1, y: 0 };
  const { box } = def;
  // How far the pin is beyond each edge of the body; the largest says which edge it leaves by.
  const out: [number, Pt][] = [
    [box.x - pin.x, { x: -1, y: 0 }],
    [pin.x - (box.x + box.w), { x: 1, y: 0 }],
    [box.y - pin.y, { x: 0, y: -1 }],
    [pin.y - (box.y + box.h), { x: 0, y: 1 }],
  ];
  out.sort((p, q) => q[0] - p[0]);
  return rotate(out[0][1], part.rot);
}

const isChip = (part: Part) => (getComponent(part.type)?.pins.length ?? 0) > CHIP_PINS;

/** Where the editor writes a part's name and value, roughly: wires are kept off it when they can be. */
function labelBox(part: Part): Box | null {
  const def = getComponent(part.type);
  if (!def || (def.hideLabel && !def.valueLabel)) return null;
  const b = partBox(part);
  if (def.labelBeside) return { x: b.x + b.w + 2, y: b.y + b.h / 2 - 6, w: LABEL_SIDE, h: 12 };
  if (part.rot & 1) return { x: b.x - 2 - LABEL_SIDE, y: b.y + b.h / 2 - 6, w: LABEL_SIDE, h: 12 };
  return { x: b.x + b.w / 2 - LABEL_SIDE / 2, y: b.y + b.h + 4, w: LABEL_SIDE, h: 12 };
}

// ---- placing --------------------------------------------------------------------------------------

/**
 * Gives a place to the parts named in `ids`, leaving every other part where it is. Changes
 * `design` in place.
 */
export function placeParts(design: Design, ids: Iterable<string>) {
  const waiting = new Set(ids);
  if (!waiting.size) return;
  const byId = new Map(design.parts.map((p) => [p.id, p]));
  const placed = design.parts.filter((p) => !waiting.has(p.id));
  const taken = placed.map(room);

  /** Wires at each pin: what a part is directly connected to, in the order it was wired. */
  const links = new Map<string, { part: string; pin: string }[]>();
  for (const w of design.wires) {
    for (const [from, to] of [[w.a, w.b], [w.b, w.a]] as const) {
      const key = pinKey(from.part, from.pin);
      if (!links.has(key)) links.set(key, []);
      links.get(key)!.push(to);
    }
  }

  const free = (part: Part) => {
    const box = room(part);
    return !taken.some((t) => overlaps(box, t));
  };
  const settle = (part: Part) => {
    taken.push(room(part));
    placed.push(part);
    waiting.delete(part.id);
    queue.push(part);
  };

  /** Puts `part` so that its pin `pinId` is near `at`, in the direction `dir` from it. */
  function placeBeside(part: Part, pinId: string, at: Pt, dir: Pt, reach: number) {
    const def = getComponent(part.type);
    const pin = def?.pins.find((p) => p.id === pinId) ?? { x: 0, y: 0 };
    const back = { x: -dir.x, y: -dir.y };
    // Two-pin parts are turned so that this pin faces the one it connects to; others stay upright.
    let rot: Rot = 0;
    if (def && def.pins.length === 2) {
      for (const r of [0, 1, 3, 2] as Rot[]) {
        const f = facing({ ...part, rot: r }, pinId);
        if (f.x === back.x && f.y === back.y) {
          rot = r;
          break;
        }
      }
    }
    part.rot = rot;
    const f = facing(part, pinId);
    // A pin that points sideways to the approach (a ground symbol beside a horizontal lead) is set off
    // to that side, so the wire turns a corner into it instead of running through the symbol.
    const aside = f.x * dir.x + f.y * dir.y === 0 ? { x: -f.x * 30, y: -f.y * 30 } : { x: 0, y: 0 };
    const offset = rotate(pin, rot);
    const across = { x: dir.y, y: dir.x }; // perpendicular to the approach
    // Near the pin first, alternately to either side and further along each time, so that parts on a
    // row of chip pins fan out. Staggering them in line instead gives straight wires, but each wire
    // then runs through the label of the part on the next pin.
    for (let further = 0; further < 4; further++) {
      const d = reach + further * 60;
      for (let step = 0; step <= 40; step++) {
        const shift = (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 20;
        part.x = snap(at.x + dir.x * d + aside.x + across.x * shift - offset.x);
        part.y = snap(at.y + dir.y * d + aside.y + across.y * shift - offset.y);
        if (free(part)) return;
      }
    }
    placeApart(part);
  }

  /** A place clear of everything, for a part that is not connected to anything placed. */
  function placeApart(part: Part) {
    part.rot = 0;
    if (!taken.length) {
      part.x = ORIGIN.x;
      part.y = ORIGIN.y;
      return;
    }
    const right = Math.max(...taken.map((t) => t.x + t.w));
    const top = Math.min(...taken.map((t) => t.y));
    const box = getComponent(part.type)?.box ?? UNKNOWN_BOX;
    part.x = snap(right + MARGIN + 40 - box.x);
    part.y = snap(top + MARGIN - box.y);
    while (!free(part)) part.y += 20;
  }

  const queue: Part[] = [...placed];
  while (waiting.size) {
    const from = queue.shift();
    if (!from) {
      // Nothing placed leads to what is left: start again from the part with the most pins.
      const next = [...waiting].map((id) => byId.get(id)!).sort((a, b) => (getComponent(b.type)?.pins.length ?? 0) - (getComponent(a.type)?.pins.length ?? 0))[0];
      placeApart(next);
      settle(next);
      continue;
    }
    for (const pin of getComponent(from.type)?.pins ?? []) {
      for (const other of links.get(pinKey(from.id, pin.id)) ?? []) {
        const part = byId.get(other.part);
        if (!part || !waiting.has(part.id)) continue;
        const reach = isChip(from) || isChip(part) ? REACH_CHIP : REACH;
        placeBeside(part, other.pin, pinPos(from, pin.id), facing(from, pin.id), reach);
        settle(part);
      }
    }
  }
}

// ---- routing --------------------------------------------------------------------------------------

interface Run {
  a: Pt;
  b: Pt;
  net: number;
}

const COST_BODY = 1000;
const COST_SHARED = 400;
const COST_BACKWARDS = 250;
const COST_LABEL = 60;
const COST_CROSSING = 25;
const COST_BEND = 6;

/** True if the stretch from a to b passes through the box (touching its edge does not count). */
function through(a: Pt, b: Pt, box: Box) {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  return x0 < box.x + box.w && x1 > box.x && y0 < box.y + box.h && y1 > box.y;
}

/** How two stretches of wire meet: lying along each other, crossing, or not at all. */
function meeting(p: Run, a: Pt, b: Pt): 'along' | 'cross' | null {
  const pv = p.a.x === p.b.x;
  const qv = a.x === b.x;
  const span = (u: number, v: number) => [Math.min(u, v), Math.max(u, v)] as const;
  if (pv === qv) {
    if (pv ? p.a.x !== a.x : p.a.y !== a.y) return null;
    const [p0, p1] = pv ? span(p.a.y, p.b.y) : span(p.a.x, p.b.x);
    const [q0, q1] = pv ? span(a.y, b.y) : span(a.x, b.x);
    return Math.min(p1, q1) > Math.max(p0, q0) ? 'along' : null;
  }
  const [v, h] = pv ? [p, { a, b }] : [{ a, b }, p];
  const [hx0, hx1] = span(h.a.x, h.b.x);
  const [vy0, vy1] = span(v.a.y, v.b.y);
  return v.a.x > hx0 && v.a.x < hx1 && h.a.y > vy0 && h.a.y < vy1 ? 'cross' : null;
}

/**
 * Chooses the bend points of the wires named in `ids`, around the parts and the other wires as
 * they are. Changes `design` in place.
 */
export function routeWires(design: Design, ids: Iterable<string>) {
  const todo = new Set(ids);
  if (!todo.size) return;
  const byId = new Map(design.parts.map((p) => [p.id, p]));
  const netlist = buildNetlist(design);
  const netOf = (w: Wire) => netlist.nodeOf.get(pinKey(w.a.part, w.a.pin)) ?? -2;
  const bodies = design.parts.map((p) => partBox(p));
  const labels = design.parts.map(labelBox).filter((b): b is Box => !!b);
  const ends = (w: Wire) => {
    const a = byId.get(w.a.part);
    const b = byId.get(w.b.part);
    return a && b ? { a, b, from: pinPos(a, w.a.pin), to: pinPos(b, w.b.pin) } : null;
  };

  /** Every pin with its net: a wire drawn over a pin of another net would look connected to it. */
  const pins: { at: Pt; net: number }[] = [];
  for (const part of design.parts) {
    for (const pin of getComponent(part.type)?.pins ?? []) {
      pins.push({ at: pinPos(part, pin.id), net: netlist.nodeOf.get(pinKey(part.id, pin.id)) ?? -2 });
    }
  }
  const over = (a: Pt, b: Pt, p: Pt) =>
    p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);

  /** The stretches of every wire that keeps its path. */
  const laid: Run[] = [];
  const lay = (w: Wire) => {
    const e = ends(w);
    if (!e) return;
    const net = netOf(w);
    for (const s of routeSegments([e.from, ...w.pts, e.to])) laid.push({ a: s.a, b: s.b, net });
  };
  for (const w of design.wires) if (!todo.has(w.id)) lay(w);

  // Short wires first: they have the least choice, and the long ones can go around them.
  const order = design.wires
    .filter((w) => todo.has(w.id) && ends(w))
    .sort((p, q) => {
      const d = (w: Wire) => {
        const e = ends(w)!;
        return Math.abs(e.from.x - e.to.x) + Math.abs(e.from.y - e.to.y);
      };
      return d(p) - d(q);
    });

  for (const wire of order) {
    const e = ends(wire)!;
    const net = netOf(wire);
    const { from, to } = e;
    const fa = facing(e.a, wire.a.pin);
    const fb = facing(e.b, wire.b.pin);
    // Just outside each pin, where a wire can turn without touching the body it left.
    const oa = { x: from.x + fa.x * 20, y: from.y + fa.y * 20 };
    const ob = { x: to.x + fb.x * 20, y: to.y + fb.y * 20 };

    const xs = new Set<number>();
    const ys = new Set<number>();
    const [x0, x1] = [Math.min(from.x, to.x), Math.max(from.x, to.x)];
    const [y0, y1] = [Math.min(from.y, to.y), Math.max(from.y, to.y)];
    for (let x = x0 - 60; x <= x1 + 60; x += 10) xs.add(x);
    for (let y = y0 - 60; y <= y1 + 60; y += 10) ys.add(y);
    // Around the outside of everything, for when the space between is full.
    const all = bodies.length ? bodies : [UNKNOWN_BOX];
    ys.add(snap(Math.max(...all.map((b) => b.y + b.h)) + 30)).add(snap(Math.min(...all.map((b) => b.y)) - 30));
    xs.add(snap(Math.max(...all.map((b) => b.x + b.w)) + 30)).add(snap(Math.min(...all.map((b) => b.x)) - 30));

    const candidates: Pt[][] = [[], [{ x: from.x, y: to.y }]];
    for (const x of xs) candidates.push([{ x, y: from.y }, { x, y: to.y }]);
    for (const y of ys) candidates.push([{ x: from.x, y }, { x: to.x, y }]);
    for (const y of ys) candidates.push([{ x: oa.x, y: from.y }, { x: oa.x, y }, { x: ob.x, y }, { x: ob.x, y: to.y }]);
    for (const x of xs) candidates.push([{ x: from.x, y: oa.y }, { x, y: oa.y }, { x, y: ob.y }, { x: to.x, y: ob.y }]);

    let best: { pts: Pt[]; cost: number } | null = null;
    for (const pts of candidates) {
      const segments = routeSegments([from, ...pts, to]).filter((s) => s.a.x !== s.b.x || s.a.y !== s.b.y);
      if (!segments.length) continue;
      let cost = COST_BEND * (segments.length - 1);
      for (const s of segments) {
        cost += (Math.abs(s.a.x - s.b.x) + Math.abs(s.a.y - s.b.y)) / 10;
        for (const body of bodies) if (through(s.a, s.b, body)) cost += COST_BODY;
        for (const text of labels) if (through(s.a, s.b, text)) cost += COST_LABEL;
        for (const pin of pins) if (pin.net !== net && over(s.a, s.b, pin.at)) cost += COST_SHARED;
        for (const run of laid) {
          const how = meeting(run, s.a, s.b);
          if (how === 'along' && run.net !== net) cost += COST_SHARED;
          else if (how === 'cross' && run.net !== net) cost += COST_CROSSING;
        }
      }
      // A wire should set off the way its pin points, and arrive against the way the other points.
      const first = segments[0];
      const last = segments[segments.length - 1];
      if ((first.b.x - first.a.x) * fa.x + (first.b.y - first.a.y) * fa.y < 0) cost += COST_BACKWARDS;
      if ((last.a.x - last.b.x) * fb.x + (last.a.y - last.b.y) * fb.y < 0) cost += COST_BACKWARDS;
      if (!best || cost < best.cost) best = { pts, cost };
    }

    // Keep only the points where the path really turns.
    const path = [from, ...(best?.pts ?? []), to];
    const corners = routeSegments(path)
      .filter((s) => s.a.x !== s.b.x || s.a.y !== s.b.y)
      .map((s) => s.b)
      .slice(0, -1);
    wire.pts = corners.filter((c, i) => {
      const before = i === 0 ? from : corners[i - 1];
      const after = i === corners.length - 1 ? to : corners[i + 1];
      return !((before.x === c.x && c.x === after.x) || (before.y === c.y && c.y === after.y));
    });
    lay(wire);
  }
}

/** Places the parts in `parts` and routes the wires in `wires` plus every wire at a part that moved. */
export function arrange(design: Design, parts: Iterable<string>, wires: Iterable<string> = []) {
  const moved = new Set(parts);
  placeParts(design, moved);
  const reroute = new Set(wires);
  for (const w of design.wires) if (moved.has(w.a.part) || moved.has(w.b.part)) reroute.add(w.id);
  routeWires(design, reroute);
}

/** Arranges the whole circuit afresh. */
export function tidy(design: Design) {
  arrange(design, design.parts.map((p) => p.id));
}

/** How many times a wire passes through a part's body, and lies along a wire of another net: for tests and reports. */
export function layoutFaults(design: Design) {
  const byId = new Map(design.parts.map((p) => [p.id, p]));
  const netlist = buildNetlist(design);
  const bodies = design.parts.map((p) => partBox(p));
  const runs: Run[] = [];
  let throughBodies = 0;
  let shared = 0;
  for (const w of design.wires) {
    const a = byId.get(w.a.part);
    const b = byId.get(w.b.part);
    if (!a || !b) continue;
    const net = netlist.nodeOf.get(pinKey(w.a.part, w.a.pin)) ?? -2;
    for (const s of routeSegments([pinPos(a, w.a.pin), ...w.pts, pinPos(b, w.b.pin)])) {
      for (const body of bodies) if (through(s.a, s.b, body)) throughBodies++;
      for (const run of runs) if (run.net !== net && meeting(run, s.a, s.b) === 'along') shared++;
      runs.push({ a: s.a, b: s.b, net });
    }
  }
  let overlapping = 0;
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) if (overlaps(bodies[i], bodies[j])) overlapping++;
  return { throughBodies, shared, overlapping };
}
