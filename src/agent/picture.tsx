/**
 * Draws a circuit as a standalone SVG image, with the symbols the editor uses: the same picture as
 * its canvas (src/ui/Canvas.tsx), without the parts of it that are for a pointer.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { pinPos } from '../core/geometry';
import { pinKey } from '../core/netlist';
import { getComponent } from '../core/registry';
import type { Design, Part } from '../core/types';
import type { Engine } from '../sim/engine';
import { pathData, voltageColor, wirePoints } from '../ui/wires';
import { partBox } from './layout';

/** The editor's colours (src/styles.css), which the symbols refer to by name. */
const COLOURS = {
  canvas: '#0d1218',
  grid: '#253142',
  ink: '#d7e3f4',
  'ink-soft': '#93a4ba',
  chip: '#172130',
  wire: '#63b3ff',
  signal: '#2f8f83',
  pin: '#7d8da3',
  select: '#ffd23f',
  power: '#ff8a7a',
  warn: '#ffb347',
  ok: '#3ddc97',
  muted: '#7d8da3',
  text: '#d5deea',
  border: '#232d3a',
  bg: '#0b0f14',
};
const MARGIN = 50;

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const label = (x: number, y: number, anchor: string, text: string) =>
  `<text class="part-label" x="${x}" y="${y}" text-anchor="${anchor}">${escape(text)}</text>`;

function symbol(part: Part, engine: Engine | null): string {
  const def = getComponent(part.type);
  const unknown =
    '<rect x="-15" y="-15" width="30" height="30" rx="4" fill="var(--chip)" stroke="var(--warn)" stroke-dasharray="3 3"/>' +
    '<text text-anchor="middle" dominant-baseline="central" fill="var(--warn)" font-size="14">?</text>';
  if (!def) return unknown;
  try {
    return renderToStaticMarkup(
      <def.Symbol part={part} live={engine ? engine.view(part.id) : undefined} voltage={engine ? (pin) => engine.voltage(part.id, pin) : null} />,
    );
  } catch {
    return unknown; // a symbol that fails to draw must not cost the whole picture
  }
}

/** The circuit as SVG text. With an engine, wires are coloured by voltage and parts show their live state. */
export function picture(design: Design, engine: Engine | null): string {
  const parts = new Map(design.parts.map((p) => [p.id, p]));
  const uses = new Map<string, number>();
  for (const w of design.wires) for (const end of [w.a, w.b]) uses.set(pinKey(end.part, end.pin), (uses.get(pinKey(end.part, end.pin)) ?? 0) + 1);

  const xs: number[] = [];
  const ys: number[] = [];
  const out: string[] = [];

  for (const wire of design.wires) {
    const points = wirePoints(wire, parts);
    if (!points) continue;
    for (const p of points) xs.push(p.x), ys.push(p.y);
    const signal = engine?.signals.get(wire.id);
    const colour = signal ? 'var(--signal)' : engine ? voltageColor(engine.voltage(wire.a.part, wire.a.pin)) : 'var(--wire)';
    out.push(`<path d="${pathData(points)}" fill="none" stroke="${colour}" stroke-width="2" stroke-linejoin="round"/>`);
  }

  for (const part of design.parts) {
    const def = getComponent(part.type);
    const box = partBox(part);
    xs.push(box.x, box.x + box.w);
    ys.push(box.y, box.y + box.h);
    out.push(`<g transform="translate(${part.x} ${part.y}) rotate(${part.rot * 90})">${symbol(part, engine)}</g>`);

    const text = def ? [def.hideLabel ? '' : part.id, def.valueLabel?.(part) ?? ''].filter(Boolean).join('  ') : part.type;
    if (text) {
      if (def?.labelBeside) out.push(label(box.x + box.w + 6, box.y + box.h / 2 + 3, 'start', text));
      else if (part.rot & 1) out.push(label(box.x - 6, box.y + box.h / 2 + 3, 'end', text));
      else out.push(label(box.x + box.w / 2, box.y + box.h + 13, 'middle', text));
    }
    for (const pin of def?.pins ?? []) {
      const at = pinPos(part, pin.id);
      xs.push(at.x);
      ys.push(at.y);
      const n = uses.get(pinKey(part.id, pin.id)) ?? 0;
      if (n >= 2) out.push(`<circle cx="${at.x}" cy="${at.y}" r="3.2" fill="var(--wire)"/>`);
      else if (n === 0) out.push(`<circle cx="${at.x}" cy="${at.y}" r="2.4" fill="var(--canvas)" stroke="var(--pin)" stroke-width="1.2"/>`);
    }
  }

  const x0 = (xs.length ? Math.min(...xs) : 0) - MARGIN;
  const y0 = (ys.length ? Math.min(...ys) : 0) - MARGIN;
  const w = (xs.length ? Math.max(...xs) : 200) + MARGIN - x0;
  const h = (ys.length ? Math.max(...ys) : 100) + MARGIN - y0;
  const vars = Object.entries(COLOURS).map(([name, value]) => `--${name}:${value}`).join(';');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${w} ${h}" width="${w}" height="${h}" ` +
    `style="${vars};font-family:Inter,system-ui,sans-serif">` +
    `<style>.part-label{font-size:10px;fill:var(--ink-soft)}</style>` +
    `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="var(--canvas)"/>` +
    out.join('') +
    '</svg>'
  );
}
