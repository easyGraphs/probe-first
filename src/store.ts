import { create } from 'zustand';
import './components';
import { normalizeDesign } from './core/design';
import { pinPos, snap } from './core/geometry';
import { getComponent } from './core/registry';
import type { Design, Part, PinRef, Pt, Rot, Wire } from './core/types';
import { loadExample } from './examples';
import { Engine, type Trace } from './sim/engine';
import { routeSegments, wirePoints } from './ui/wires';

/** Any number of parts, or a single wire. */
export interface Selection {
  parts: string[];
  wire: string | null;
}
const NOTHING: Selection = { parts: [], wire: null };

interface State {
  design: Design;
  selection: Selection;
  /** Component type being placed from the palette. */
  placing: string | null;
  running: boolean;
  /** Increments once per rendered simulation frame. */
  frame: number;
  /** Simulated seconds per real second, smoothed. */
  speed: number;
  /** Bumped when the view should re-centre on the design. */
  fitToken: number;
  /** Firmware is being built ahead of a simulation run. */
  preparing: boolean;
  /** Problem to show the user, e.g. a compile error. */
  notice: string | null;
  past: Design[];
  future: Design[];
}

// Named after the project's first name; kept so designs saved in the browser are still found.
const STORAGE_KEY = 'schematic-editor.design.v1';

function initialDesign(): Design {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return joinTouching(normalizeDesign(JSON.parse(saved)));
  } catch {
    // fall through to the starter circuit
  }
  return loadExample('blink');
}

export const useStore = create<State>(() => ({
  design: initialDesign(),
  selection: NOTHING,
  placing: null,
  running: false,
  frame: 0,
  speed: 1,
  fitToken: 0,
  preparing: false,
  notice: null,
  past: [],
  future: [],
}));

const get = useStore.getState;
const set = useStore.setState;

// ---------------------------------------------------------------- simulation

let engine: Engine | null = null;
let liveViews = new Map<string, unknown>();
let lastFrame = 0;
let shownFault: Engine['fault'] = null;

export const getEngine = () => engine;
/** The view() snapshot each device published for the current frame. */
export const liveView = (partId: string) => liveViews.get(partId);

function tick(now: number) {
  if (!engine) return;
  const wall = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
  lastFrame = now;
  const before = engine.time;
  engine.advance(wall, 12);
  const views = new Map<string, unknown>();
  for (const part of get().design.parts) {
    try {
      const v = engine.view(part.id);
      if (v !== undefined) views.set(part.id, v);
    } catch (e) {
      console.error(`view() of ${part.id} failed`, e);
    }
  }
  // A part's model threw: say so once, instead of leaving a simulation that silently stands still.
  if (engine.fault !== shownFault) {
    shownFault = engine.fault;
    if (shownFault) {
      const where = shownFault.part ? `The model of ${shownFault.part} failed` : 'A part failed while simulating';
      set({ notice: `${where}, so the simulation is paused:\n${shownFault.message}`, ...(shownFault.part ? { selection: { parts: [shownFault.part], wire: null } } : {}) });
    }
  }
  liveViews = views;
  const ratio = (engine.time - before) / wall;
  set((s) => ({ frame: s.frame + 1, speed: s.speed * 0.9 + ratio * 0.1 }));
  requestAnimationFrame(tick);
}

export async function startSimulation() {
  if (engine || get().preparing) return;
  set({ preparing: true, notice: null, placing: null });
  // Let components get ready first; microcontrollers compile sketches that are new or edited.
  for (const part of get().design.parts) {
    const prepare = getComponent(part.type)?.prepare;
    if (!prepare) continue;
    try {
      const patch = await prepare(part);
      if (patch) updateParams(part.id, patch, false);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ preparing: false, notice: `${part.id} could not be built:\n${message}`, selection: { parts: [part.id], wire: null } });
      return;
    }
  }
  engine = new Engine(get().design);
  lastFrame = performance.now();
  set({ running: true, preparing: false, speed: 1 });
  requestAnimationFrame(tick);
}

export const dismissNotice = () => set({ notice: null });

/** How much scope history stays on screen after the simulation stops. */
const SCOPE_KEEP_SECONDS = 5;

export interface ScopeData {
  time: number;
  traces: Map<string, Trace>;
  /** False when this is the recording kept from the last run. */
  live: boolean;
}
let lastRun: ScopeData | null = null;

/** Probe recordings: live while simulating, otherwise the tail of the previous run. */
export const getScopeData = (): ScopeData | null =>
  engine ? { time: engine.time, traces: engine.traces, live: true } : lastRun;

export function stopSimulation() {
  if (engine) {
    const from = engine.time - SCOPE_KEEP_SECONDS;
    const traces = new Map<string, Trace>();
    for (const [id, trace] of engine.traces) {
      // Keep one sample before the cut so the trace starts at the window's edge.
      const first = Math.max(0, trace.t.findIndex((t) => t >= from) - 1);
      traces.set(id, { t: trace.t.slice(first), v: trace.v.slice(first) });
    }
    lastRun = { time: engine.time, traces, live: false };
  }
  engine = null;
  liveViews = new Map();
  set({ running: false });
}

export function resetSimulation() {
  if (!engine) return;
  engine = new Engine(get().design);
}

// ------------------------------------------------------------------- editing

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Replaces the design. `record: false` is for continuous or transient changes
 * (dragging, pressing a button) that should not each become an undo step.
 */
function apply(design: Design, record = true) {
  const s = get();
  set({
    design,
    past: record ? [...s.past.slice(-99), s.design] : s.past,
    future: record ? [] : s.future,
  });
  engine?.load(design);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(get().design));
    } catch {
      // storage full or unavailable; the design simply is not persisted
    }
  }, 300);
}

/** Saves the current design as an undo step before a drag starts changing it. */
export function checkpoint() {
  const s = get();
  set({ past: [...s.past.slice(-99), s.design], future: [] });
}

export function undo() {
  const s = get();
  const previous = s.past[s.past.length - 1];
  if (!previous) return;
  set({ past: s.past.slice(0, -1), future: [s.design, ...s.future], selection: NOTHING });
  apply(previous, false);
}

export function redo() {
  const s = get();
  const next = s.future[0];
  if (!next) return;
  set({ past: [...s.past, s.design], future: s.future.slice(1), selection: NOTHING });
  apply(next, false);
}

function nextId(prefix: string, taken: { id: string }[]): string {
  const used = new Set(taken.map((t) => t.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export function addPart(type: string, x: number, y: number): string | null {
  const def = getComponent(type);
  if (!def) return null;
  const { design } = get();
  const part: Part = { id: nextId(def.prefix, design.parts), type, x, y, rot: 0, params: { ...def.defaults } };
  if (def.probe) part.params.color = design.parts.filter((p) => getComponent(p.type)?.probe).length;
  apply(joinTouching({ ...design, parts: [...design.parts, part] }, [part.id]));
  return part.id;
}

export function updateParams(id: string, patch: Record<string, any>, record = true) {
  const { design } = get();
  apply(
    { ...design, parts: design.parts.map((p) => (p.id === id ? { ...p, params: { ...p.params, ...patch } } : p)) },
    record,
  );
}

/**
 * What looks connected is connected: an unwired pin resting on another pin is
 * joined to it, and one resting on a wire is spliced into that wire.
 */
function joinTouching(design: Design, partIds?: string[]): Design {
  let wires = design.wires;
  const byId = new Map(design.parts.map((p) => [p.id, p]));
  for (const part of design.parts) {
    if (partIds && !partIds.includes(part.id)) continue;
    for (const pin of getComponent(part.type)?.pins ?? []) {
      const me: PinRef = { part: part.id, pin: pin.id };
      if (wires.some((w) => samePin(w.a, me) || samePin(w.b, me))) continue;
      const at = pinPos(part, pin.id);

      let other: PinRef | undefined;
      for (const p of design.parts) {
        if (p.id === part.id) continue;
        const hit = getComponent(p.type)?.pins.find((q) => {
          const pos = pinPos(p, q.id);
          return pos.x === at.x && pos.y === at.y;
        });
        if (hit) {
          other = { part: p.id, pin: hit.id };
          break;
        }
      }
      if (other) {
        wires = [...wires, { id: nextId('w', wires), a: me, b: other, pts: [] }];
        continue;
      }

      for (const wire of wires) {
        const points = wirePoints(wire, byId);
        const seg = points && routeSegments(points).find(
          ({ a, b }) =>
            at.x >= Math.min(a.x, b.x) && at.x <= Math.max(a.x, b.x) &&
            at.y >= Math.min(a.y, b.y) && at.y <= Math.max(a.y, b.y),
        );
        if (!seg) continue;
        const rest = wires.filter((w) => w.id !== wire.id);
        const first: Wire = { id: wire.id, a: wire.a, b: me, pts: wire.pts.slice(0, seg.index) };
        const second: Wire = { id: nextId('w', wires), a: me, b: wire.b, pts: wire.pts.slice(seg.index) };
        wires = [...rest, first, second];
        break;
      }
    }
  }
  return wires === design.wires ? design : { ...design, wires };
}

/** Connects pins of the given parts (default: all) that rest on a wire or another pin. Not an undo step of its own. */
export function connectTouchingPins(partIds?: string[]) {
  const { design } = get();
  const joined = joinTouching(design, partIds);
  if (joined !== design) apply(joined, false);
}

// A hoisted declaration: joinTouching() needs it while the store is still being created.
function samePin(a: PinRef, b: PinRef) {
  return a.part === b.part && a.pin === b.pin;
}

export function addWire(a: PinRef, b: PinRef, pts: Pt[]) {
  const { design } = get();
  if (samePin(a, b)) return;
  const duplicate = design.wires.some(
    (w) => (samePin(w.a, a) && samePin(w.b, b)) || (samePin(w.a, b) && samePin(w.b, a)),
  );
  if (duplicate) return;
  const wire: Wire = { id: nextId('w', design.wires), a, b, pts };
  apply({ ...design, wires: [...design.wires, wire] });
}

/**
 * Cuts a wire in two at `at`, inserting a junction between the bend points
 * `index - 1` and `index`. Optionally connects a new wire to the junction.
 */
export function splitWire(wireId: string, index: number, at: Pt, connect?: { from: PinRef; pts: Pt[] }) {
  const { design } = get();
  const wire = design.wires.find((w) => w.id === wireId);
  if (!wire) return;
  const junction: Part = { id: nextId('J', design.parts), type: 'junction', x: at.x, y: at.y, rot: 0, params: {} };
  const j: PinRef = { part: junction.id, pin: 'p' };
  const wires = design.wires.filter((w) => w.id !== wireId);
  const add = (a: PinRef, b: PinRef, pts: Pt[]) => wires.push({ id: nextId('w', wires), a, b, pts });
  add(wire.a, j, wire.pts.slice(0, index));
  add(j, wire.b, wire.pts.slice(index));
  if (connect) add(connect.from, j, connect.pts);
  apply({ parts: [...design.parts, junction], wires });
}

export function deleteSelection() {
  const { design, selection } = get();
  if (!selection.parts.length && !selection.wire) return;
  const gone = new Set(selection.parts);
  apply({
    parts: design.parts.filter((p) => !gone.has(p.id)),
    wires: design.wires.filter((w) => w.id !== selection.wire && !gone.has(w.a.part) && !gone.has(w.b.part)),
  });
  set({ selection: NOTHING });
}

/** Wires that belong to a group of parts: both ends are inside it, so their bends travel with it. */
const internalWire = (w: Wire, ids: Set<string>) => ids.has(w.a.part) && ids.has(w.b.part);

/**
 * Moves a group of parts by (dx, dy) relative to where they were in `base`,
 * the design as it was when the drag began. Not an undo step by itself.
 */
export function moveParts(base: Design, partIds: string[], dx: number, dy: number) {
  const ids = new Set(partIds);
  apply(
    {
      parts: base.parts.map((p) => (ids.has(p.id) ? { ...p, x: p.x + dx, y: p.y + dy } : p)),
      wires: base.wires.map((w) =>
        internalWire(w, ids) ? { ...w, pts: w.pts.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })) } : w,
      ),
    },
    false,
  );
}

/** Rotates the selected parts a quarter turn clockwise, as one group about its centre. */
export function rotateSelection() {
  const { design, selection } = get();
  const ids = new Set(selection.parts);
  const group = design.parts.filter((p) => ids.has(p.id));
  if (!group.length) return;
  const cx = snap(group.reduce((sum, p) => sum + p.x, 0) / group.length);
  const cy = snap(group.reduce((sum, p) => sum + p.y, 0) / group.length);
  const turn = (pt: Pt) => ({ x: cx - (pt.y - cy), y: cy + (pt.x - cx) });
  apply(
    joinTouching(
      {
        parts: design.parts.map((p) => (ids.has(p.id) ? { ...p, ...turn(p), rot: ((p.rot + 1) & 3) as Rot } : p)),
        wires: design.wires.map((w) => (internalWire(w, ids) ? { ...w, pts: w.pts.map(turn) } : w)),
      },
      selection.parts,
    ),
  );
}

let clipboard: Part[] = [];
let pasteCount = 0;

/** Copies the selected parts. Wires are not copied. */
export function copySelection() {
  const { design, selection } = get();
  const ids = new Set(selection.parts);
  const parts = design.parts.filter((p) => ids.has(p.id));
  if (!parts.length) return;
  clipboard = parts.map((p) => ({ ...p, params: { ...p.params } }));
  pasteCount = 0;
}

export function cutSelection() {
  copySelection();
  if (get().selection.parts.length) deleteSelection();
}

/**
 * Pastes the copied parts as new, unwired parts and selects them. With `at`
 * the group is centred there; otherwise each paste lands a step further from
 * the originals.
 */
export function pasteParts(at?: Pt) {
  if (!clipboard.length) return;
  const { design } = get();
  pasteCount++;
  let dx = 20 * pasteCount;
  let dy = 20 * pasteCount;
  if (at) {
    const xs = clipboard.map((p) => p.x);
    const ys = clipboard.map((p) => p.y);
    dx = snap(at.x - (Math.min(...xs) + Math.max(...xs)) / 2);
    dy = snap(at.y - (Math.min(...ys) + Math.max(...ys)) / 2);
  }
  const parts = [...design.parts];
  const added: string[] = [];
  for (const source of clipboard) {
    const def = getComponent(source.type);
    const copy: Part = {
      ...source,
      id: nextId(def?.prefix ?? 'X', parts),
      x: source.x + dx,
      y: source.y + dy,
      params: { ...source.params },
    };
    // A copy starts at rest, and a copied probe gets its own trace colour.
    for (const held of def?.transient ?? []) copy.params[held] = def!.defaults[held];
    if (def?.probe) copy.params.color = parts.filter((p) => getComponent(p.type)?.probe).length;
    parts.push(copy);
    added.push(copy.id);
  }
  apply({ ...design, parts });
  selectParts(added);
}

export function duplicateSelection() {
  const saved = clipboard;
  const count = pasteCount;
  copySelection();
  pasteParts();
  clipboard = saved;
  pasteCount = count;
}

/** Puts in place a design changed by something other than the pointer (a connected agent). One undo step. */
export function applyDesign(design: Design) {
  const had = new Set(get().design.parts.map((p) => p.id));
  apply(design);
  const ids = new Set(design.parts.map((p) => p.id));
  const { selection, fitToken } = get();
  set({
    // New parts may have landed outside what is on screen: bring the whole circuit into view.
    fitToken: design.parts.some((p) => !had.has(p.id)) ? fitToken + 1 : fitToken,
    selection: {
      parts: selection.parts.filter((id) => ids.has(id)),
      wire: design.wires.some((w) => w.id === selection.wire) ? selection.wire : null,
    },
  });
}

/** Replaces the whole design (examples, imports, clear). Undoable. */
export function replaceDesign(design: Design) {
  if (get().running) stopSimulation();
  lastRun = null;
  apply(joinTouching(normalizeDesign(design)));
  set((s) => ({ selection: NOTHING, placing: null, fitToken: s.fitToken + 1 }));
}

export const selectParts = (parts: string[]) => set({ selection: { parts, wire: null } });
export const selectWire = (wire: string) => set({ selection: { parts: [], wire } });
export const clearSelection = () => set({ selection: NOTHING });
export const selectAll = () => selectParts(get().design.parts.map((p) => p.id));
export const setPlacing = (placing: string | null) => set({ placing });
