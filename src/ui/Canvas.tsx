import { useEffect, useMemo, useRef, useState } from 'react';
import { pinPos, rotate, snap } from '../core/geometry';
import { getComponent } from '../core/registry';
import type { Design, Part, PinRef, Pt } from '../core/types';
import {
  addPart,
  addWire,
  checkpoint,
  clearSelection,
  connectTouchingPins,
  copySelection,
  cutSelection,
  duplicateSelection,
  deleteSelection,
  getEngine,
  liveView,
  moveParts,
  pasteParts,
  redo,
  rotateSelection,
  selectAll,
  selectParts,
  selectWire,
  setPlacing,
  splitWire,
  undo,
  updateParams,
  useStore,
} from '../store';
import { Guard } from './Guard';
import { nearestOnWire, pathData, voltageColor, wirePoints } from './wires';

type Drag =
  | { kind: 'pan'; startX: number; startY: number; viewX: number; viewY: number }
  | {
      /** Rubber-band selection. */
      kind: 'marquee';
      start: Pt;
      /** Parts that stay selected whatever the box covers (Shift held). */
      keep: string[];
    }
  | {
      kind: 'part';
      /** The part under the pointer. */
      id: string;
      /** Every part that moves with it. */
      ids: string[];
      start: Pt;
      /** The design when the drag began; positions are computed from it. */
      base: Design;
      moved: boolean;
      /** The press was consumed by the part itself (e.g. a push button while simulating). */
      pressed: boolean;
      /** Set when the gesture began on a pin: a click wires, a drag moves the part. */
      pin?: PinRef;
    };

/** Bounding box of a part's body in world coordinates, accounting for rotation. */
/** A sheet position in the part's own, unrotated coordinates. */
/** Drawn for a part whose component is not installed, or whose symbol failed to draw. */
const unknownPart = (
  <>
    <rect x={-15} y={-15} width={30} height={30} rx={4} fill="var(--chip)" stroke="var(--warn)" strokeDasharray="3 3" />
    <text textAnchor="middle" dominantBaseline="central" fill="var(--warn)" fontSize={14}>
      ?
    </text>
  </>
);

const localPoint =(part: Part, world: Pt): Pt => rotate({ x: world.x - part.x, y: world.y - part.y }, 4 - part.rot);

function worldBox(part: Part) {
  const box = getComponent(part.type)?.box ?? { x: -15, y: -15, w: 30, h: 30 };
  const a = rotate({ x: box.x, y: box.y }, part.rot);
  const b = rotate({ x: box.x + box.w, y: box.y + box.h }, part.rot);
  return {
    x: part.x + Math.min(a.x, b.x),
    y: part.y + Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

/** Faster signals flow faster, in four steps from a slow clock to megahertz data. */
const flowSeconds = (rate: number) => `${[1.1, 0.75, 0.5, 0.32][Math.max(0, Math.min(3, Math.floor(Math.log10(rate / 20) / 1.2)))]}s`;

export function Canvas() {
  const design = useStore((s) => s.design);
  const selection = useStore((s) => s.selection);
  const placing = useStore((s) => s.placing);
  const running = useStore((s) => s.running);
  const fitToken = useStore((s) => s.fitToken);
  useStore((s) => s.frame); // re-render every simulation frame

  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [cursor, setCursor] = useState<Pt>({ x: 0, y: 0 });
  const [wiring, setWiring] = useState<{ from: PinRef; pts: Pt[] } | null>(null);
  const [hoverPin, setHoverPin] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [panReady, setPanReady] = useState(false);
  const spaceDown = useRef(false);
  /** Where the pointer is on the sheet, or null when it is elsewhere. Paste lands here. */
  const pointer = useRef<Pt | null>(null);
  const selectedParts = useMemo(() => new Set(selection.parts), [selection.parts]);

  const parts = useMemo(() => new Map(design.parts.map((p) => [p.id, p])), [design.parts]);
  const engine = running ? getEngine() : null;

  const pinUse = useMemo(() => {
    const count = new Map<string, number>();
    for (const w of design.wires) {
      for (const end of [w.a, w.b]) {
        const key = `${end.part}.${end.pin}`;
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
    return count;
  }, [design.wires]);

  // Centre the design when one is loaded.
  useEffect(() => {
    const svg = svgRef.current;
    const { parts } = useStore.getState().design;
    if (!svg || !parts.length) return;
    const boxes = parts.map(worldBox);
    const x0 = Math.min(...boxes.map((b) => b.x)) - 110; // room for labels beside upright parts
    const y0 = Math.min(...boxes.map((b) => b.y)) - 40;
    const x1 = Math.max(...boxes.map((b) => b.x + b.w)) + 40;
    const y1 = Math.max(...boxes.map((b) => b.y + b.h)) + 40;
    const { width, height } = svg.getBoundingClientRect();
    const k = Math.min(1.6, Math.max(0.3, Math.min(width / (x1 - x0), height / (y1 - y0))));
    setView({ k, x: (width - (x0 + x1) * k) / 2, y: (height - (y0 + y1) * k) / 2 });
  }, [fitToken]);

  // Scroll pans; pinch or Ctrl/Cmd + scroll zooms around the pointer.
  // Registered manually because React's wheel listener is passive.
  useEffect(() => {
    const svg = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!e.ctrlKey && !e.metaKey) {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
        return;
      }
      const rect = svg.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.01));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  function zoomAt(px: number, py: number, factor: number) {
    setView((v) => {
      const k = Math.min(4, Math.max(0.2, v.k * factor));
      return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
    });
  }

  useEffect(() => {
    const typing = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest('input, textarea, select');
    const onKey = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (e.key === ' ') {
        e.preventDefault();
        spaceDown.current = true;
        setPanReady(true);
      } else if (e.key === 'Escape') {
        setWiring(null);
        setPlacing(null);
        clearSelection();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelection();
      } else if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && key === 'c') {
        copySelection();
      } else if (mod && key === 'x') {
        cutSelection();
      } else if (mod && key === 'v') {
        pasteParts(pointer.current ?? undefined);
      } else if (mod && key === 'd') {
        e.preventDefault();
        duplicateSelection();
      } else if (mod && key === 'a') {
        e.preventDefault();
        selectAll();
      } else if (!mod && key === 'r') {
        rotateSelection();
      } else if (!mod && (e.key === '+' || e.key === '=' || e.key === '-')) {
        const rect = svgRef.current!.getBoundingClientRect();
        zoomAt(rect.width / 2, rect.height / 2, e.key === '-' ? 1 / 1.25 : 1.25);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        spaceDown.current = false;
        setPanReady(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // A wire in progress cannot outlive the part it started from.
  useEffect(() => {
    if (wiring && !parts.has(wiring.from.part)) setWiring(null);
  }, [parts, wiring]);

  const toWorld = (e: { clientX: number; clientY: number }): Pt => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: (e.clientX - rect.left - view.x) / view.k, y: (e.clientY - rect.top - view.y) / view.k };
  };

  function onPointerDown(e: React.PointerEvent) {
    const target = e.target as Element;
    const world = toWorld(e);
    const at = { x: snap(world.x), y: snap(world.y) };
    svgRef.current!.setPointerCapture(e.pointerId);

    if (e.button === 1 || (e.button === 0 && spaceDown.current)) {
      drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, viewX: view.x, viewY: view.y };
      return;
    }
    if (e.button !== 0) {
      setWiring(null);
      setPlacing(null);
      return;
    }

    const pinEl = target.closest('[data-pin]');
    const partEl = target.closest('[data-part]');
    const wireEl = target.closest('[data-wire]');

    if (placing) {
      const id = addPart(placing, at.x, at.y);
      if (id) selectParts([id]);
      if (!e.shiftKey) setPlacing(null);
      return;
    }

    if (wiring) {
      if (pinEl) {
        const [part, pin] = pinEl.getAttribute('data-pin')!.split('.');
        addWire(wiring.from, { part, pin }, wiring.pts);
        setWiring(null);
      } else if (wireEl) {
        const wire = design.wires.find((w) => w.id === wireEl.getAttribute('data-wire'));
        const points = wire && wirePoints(wire, parts);
        const hit = points && nearestOnWire(points, world);
        if (wire && hit) splitWire(wire.id, hit.index, hit.at, wiring);
        setWiring(null);
      } else {
        setWiring({ ...wiring, pts: [...wiring.pts, at] });
      }
      return;
    }

    if (pinEl || partEl) {
      const [id, pin] = pinEl ? pinEl.getAttribute('data-pin')!.split('.') : [partEl!.getAttribute('data-part')!];
      const part = parts.get(id);
      if (!part) return;
      const inGroup = selectedParts.has(id);
      let pressed = false;
      if (!pinEl) {
        if (e.shiftKey || e.metaKey || e.ctrlKey) {
          // Add to, or take out of, the selection.
          selectParts(inGroup ? selection.parts.filter((p) => p !== id) : [...selection.parts, id]);
          return;
        }
        if (!inGroup) selectParts([id]);
        if (!inGroup || selection.parts.length === 1) {
          const patch = getComponent(part.type)?.interaction?.press?.(part, running, localPoint(part, world));
          if (patch) {
            updateParams(id, patch, false);
            pressed = true;
          }
        }
      }
      drag.current = {
        kind: 'part',
        id,
        ids: inGroup ? selection.parts : [id],
        start: world,
        base: useStore.getState().design,
        moved: false,
        pressed,
        pin: pinEl ? { part: id, pin } : undefined,
      };
      return;
    }

    if (wireEl) {
      selectWire(wireEl.getAttribute('data-wire')!);
      return;
    }

    const keep = e.shiftKey ? selection.parts : [];
    if (!e.shiftKey) clearSelection();
    drag.current = { kind: 'marquee', start: world, keep };
  }

  function onPointerMove(e: React.PointerEvent) {
    const world = toWorld(e);
    setCursor({ x: snap(world.x), y: snap(world.y) });
    pointer.current = world;
    const pinEl = (e.target as Element).closest?.('[data-pin]');
    setHoverPin(pinEl ? pinEl.getAttribute('data-pin') : null);

    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      setView((v) => ({ ...v, x: d.viewX + e.clientX - d.startX, y: d.viewY + e.clientY - d.startY }));
    } else if (d.kind === 'marquee') {
      const box = {
        x: Math.min(d.start.x, world.x),
        y: Math.min(d.start.y, world.y),
        w: Math.abs(world.x - d.start.x),
        h: Math.abs(world.y - d.start.y),
      };
      setMarquee(box);
      const inside = design.parts
        .filter((p) => {
          const b = worldBox(p);
          return b.x < box.x + box.w && b.x + b.w > box.x && b.y < box.y + box.h && b.y + b.h > box.y;
        })
        .map((p) => p.id);
      selectParts([...new Set([...d.keep, ...inside])]);
    } else if (d.pressed) {
      const part = parts.get(d.id);
      const patch = part && getComponent(part.type)?.interaction?.drag?.(part, running, localPoint(part, world));
      if (patch) updateParams(d.id, patch, false);
    } else if (!running) {
      // Parts stay where they are while the simulation runs; dragging is for operating them.
      const dx = snap(world.x - d.start.x);
      const dy = snap(world.y - d.start.y);
      if (!d.moved && dx === 0 && dy === 0) return;
      if (!d.moved) {
        checkpoint();
        if (d.pin) selectParts(d.ids);
        d.moved = true;
      }
      moveParts(d.base, d.ids, dx, dy);
    }
  }

  /** `e` is null when the browser took the pointer away (a touch turned into a scroll, say): let go, but click nothing. */
  function onPointerUp(e: React.PointerEvent | null) {
    const d = drag.current;
    drag.current = null;
    setMarquee(null);
    if (!d || d.kind !== 'part') return;
    const part = useStore.getState().design.parts.find((p) => p.id === d.id);
    if (!part) return;
    const interaction = getComponent(part.type)?.interaction;
    const released = interaction?.release?.(part, running);
    if (released) updateParams(d.id, released, false);
    if (d.moved) connectTouchingPins(d.ids);
    if (d.moved || d.pressed || !e) return;
    if (d.pin) {
      setWiring({ from: d.pin, pts: [] });
    } else {
      // Where the pointer is now, not where it last moved: a tap on a touch screen never moves.
      const clicked = interaction?.click?.(part, running, localPoint(part, toWorld(e)));
      if (clicked) updateParams(d.id, clicked, false);
    }
  }

  function onDoubleClick(e: React.MouseEvent) {
    const wireEl = (e.target as Element).closest('[data-wire]');
    const wire = wireEl && design.wires.find((w) => w.id === wireEl.getAttribute('data-wire'));
    const points = wire && wirePoints(wire, parts);
    const hit = points && nearestOnWire(points, toWorld(e));
    if (wire && hit) splitWire(wire.id, hit.index, hit.at);
  }

  const wiringFrom = wiring && parts.get(wiring.from.part);
  const placingDef = placing ? getComponent(placing) : undefined;
  const grid = 10 * view.k;

  return (
    <svg
      ref={svgRef}
      className={`canvas ${panReady ? 'grab' : placing || wiring ? 'crosshair' : ''} ${running ? 'running' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => onPointerUp(null)}
      onPointerLeave={() => (pointer.current = null)}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      <defs>
        <pattern id="grid" width={grid * 2} height={grid * 2} patternUnits="userSpaceOnUse" x={view.x} y={view.y}>
          <circle cx={0.8} cy={0.8} r={0.8} fill="var(--grid)" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#grid)" />

      <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
        {design.wires.map((wire) => {
          const points = wirePoints(wire, parts);
          if (!points) return null;
          const d = pathData(points);
          const selected = selection.wire === wire.id;
          const signal = engine?.signals.get(wire.id);
          // A switching line would flicker between the high and low colours, so it gets a steady one of its own.
          const color = signal ? 'var(--signal)' : engine ? voltageColor(engine.voltage(wire.a.part, wire.a.pin)) : 'var(--wire)';
          return (
            <g key={wire.id} data-wire={wire.id}>
              <path d={d} fill="none" stroke="transparent" strokeWidth={12} />
              {selected && <path d={d} fill="none" stroke="var(--select)" strokeWidth={5} opacity={0.5} />}
              <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
              {signal && (
                <path
                  d={d}
                  className="flow"
                  style={{ animationDuration: flowSeconds(signal.rate), animationDirection: signal.forward ? 'normal' : 'reverse' }}
                />
              )}
            </g>
          );
        })}

        {design.parts.map((part) => {
          const def = getComponent(part.type);
          const selected = selectedParts.has(part.id);
          const box = worldBox(part);
          const label = def && [def.hideLabel ? '' : part.id, def.valueLabel?.(part) ?? ''].filter(Boolean).join('  ');
          return (
            <g key={part.id}>
              <g data-part={part.id} className={getComponent(part.type)?.interaction ? 'part operable' : 'part'}>
                <rect x={box.x - 3} y={box.y - 3} width={box.w + 6} height={box.h + 6} fill="transparent" />
                <g transform={`translate(${part.x} ${part.y}) rotate(${part.rot * 90})`}>
                  {def ? (
                    <Guard key={`${part.type} ${!!engine}`} name={`${part.id} (${part.type})`} fallback={unknownPart}>
                      <def.Symbol
                        part={part}
                        live={engine ? liveView(part.id) : undefined}
                        voltage={engine ? (pin) => engine.voltage(part.id, pin) : null}
                      />
                    </Guard>
                  ) : (
                    unknownPart
                  )}
                </g>
                {selected && (
                  <rect
                    x={box.x - 5}
                    y={box.y - 5}
                    width={box.w + 10}
                    height={box.h + 10}
                    rx={5}
                    fill="none"
                    stroke="var(--select)"
                    strokeWidth={1.2}
                    strokeDasharray="4 3"
                    pointerEvents="none"
                  />
                )}
              </g>
              {label &&
                (def.labelBeside ? (
                  <text className="part-label" x={box.x + box.w + 6} y={box.y + box.h / 2 + 3} textAnchor="start">
                    {label}
                  </text>
                ) : part.rot & 1 ? (
                  // Upright parts are labelled beside the body, clear of the wires above and below.
                  <text className="part-label" x={box.x - 6} y={box.y + box.h / 2 + 3} textAnchor="end">
                    {label}
                  </text>
                ) : (
                  <text className="part-label" x={box.x + box.w / 2} y={box.y + box.h + 13} textAnchor="middle">
                    {label}
                  </text>
                ))}
              {!def && (
                <text className="part-label" x={part.x} y={part.y + 30} textAnchor="middle">
                  {part.type}
                </text>
              )}
              {def?.pins.map((pin) => {
                const key = `${part.id}.${pin.id}`;
                const pos = pinPos(part, pin.id);
                const uses = pinUse.get(key) ?? 0;
                const active = hoverPin === key || (wiring?.from.part === part.id && wiring.from.pin === pin.id);
                return (
                  <g key={pin.id} data-pin={key} className="pin">
                    <circle cx={pos.x} cy={pos.y} r={8} fill="transparent" />
                    {uses >= 2 || (uses === 1 && def.pins.length === 1 && def.type === 'junction') ? (
                      <circle cx={pos.x} cy={pos.y} r={3.2} fill="var(--wire)" />
                    ) : (
                      uses === 0 && <circle cx={pos.x} cy={pos.y} r={2.4} fill="var(--canvas)" stroke="var(--pin)" strokeWidth={1.2} />
                    )}
                    {active && <circle cx={pos.x} cy={pos.y} r={6} fill="none" stroke="var(--select)" strokeWidth={1.6} />}
                  </g>
                );
              })}
            </g>
          );
        })}

        {wiring && wiringFrom && (
          <path
            d={pathData([pinPos(wiringFrom, wiring.from.pin), ...wiring.pts, cursor])}
            fill="none"
            stroke="var(--select)"
            strokeWidth={2}
            strokeDasharray="5 4"
            pointerEvents="none"
          />
        )}

        {marquee && (
          <rect
            {...marquee}
            fill="color-mix(in srgb, var(--select) 10%, transparent)"
            stroke="var(--select)"
            strokeWidth={1 / view.k}
            strokeDasharray={`${4 / view.k} ${3 / view.k}`}
            pointerEvents="none"
          />
        )}

        {placingDef && (
          <g transform={`translate(${cursor.x} ${cursor.y})`} opacity={0.6} pointerEvents="none">
            <placingDef.Symbol
              part={{ id: '', type: placingDef.type, x: 0, y: 0, rot: 0, params: placingDef.defaults }}
              live={undefined}
              voltage={null}
            />
          </g>
        )}
      </g>
    </svg>
  );
}
