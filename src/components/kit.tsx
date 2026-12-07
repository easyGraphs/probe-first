/** Drawing helpers shared by component symbols. */
import type { ReactNode } from 'react';
import type { ComponentDefinition } from '../core/component';
import type { Part } from '../core/types';

/** Standard line style for symbol outlines. */
export const line = {
  fill: 'none',
  stroke: 'var(--ink)',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** Text that stays readable (never upside down) whatever the part's rotation. */
export function Label(props: {
  x: number;
  y: number;
  rot: number;
  anchor?: 'start' | 'middle' | 'end';
  size?: number;
  fill?: string;
  weight?: number;
  children: ReactNode;
}) {
  const { x, y, rot, anchor = 'middle', size = 9, fill = 'var(--ink-soft)', weight = 400 } = props;
  const flip = rot === 2 || rot === 3;
  const flipped = anchor === 'start' ? 'end' : anchor === 'end' ? 'start' : 'middle';
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fontWeight={weight}
      fill={fill}
      textAnchor={flip ? flipped : anchor}
      dominantBaseline="central"
      transform={flip ? `rotate(180 ${x} ${y})` : undefined}
      style={{ userSelect: 'none', pointerEvents: 'none' }}
    >
      {props.children}
    </text>
  );
}

/**
 * A reading that is always horizontal, placed relative to the part's centre in
 * sheet directions (not the part's own), for values people read at a glance.
 * Vertical parts usually have a wire above and below, so they get their own
 * position, normally to one side.
 */
export function Readout(props: {
  rot: number;
  /** Offset and alignment for a part lying flat (rotation 0 or 180°). */
  flat: [number, number, 'start' | 'middle' | 'end'];
  /** The same for a part standing upright (90° or 270°). */
  upright: [number, number, 'start' | 'middle' | 'end'];
  size?: number;
  fill?: string;
  weight?: number;
  children: ReactNode;
}) {
  const { rot, size = 9, fill = 'var(--ink-soft)', weight = 600 } = props;
  const [dx, dy, anchor] = rot % 2 ? props.upright : props.flat;
  return (
    <text
      x={dx}
      y={dy}
      fontSize={size}
      fontWeight={weight}
      fill={fill}
      textAnchor={anchor}
      dominantBaseline="central"
      transform={`rotate(${-rot * 90})`}
      style={{ userSelect: 'none', pointerEvents: 'none' }}
    >
      {props.children}
    </text>
  );
}

/** Rectangular IC body with pin stubs and pin names, derived from the definition's pins and box. */
export function ChipSymbol({ def, part, children }: { def: ComponentDefinition; part: Part; children?: ReactNode }) {
  const { box } = def;
  return (
    <>
      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={4} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.6} />
      {def.pins.map((pin) => {
        const left = pin.x < 0;
        const edge = left ? box.x : box.x + box.w;
        return (
          <g key={pin.id}>
            <line x1={pin.x} y1={pin.y} x2={edge} y2={pin.y} {...line} />
            <Label x={edge + (left ? 6 : -6)} y={pin.y} rot={part.rot} anchor={left ? 'start' : 'end'} fill="var(--ink)">
              {pin.label ?? pin.id}
            </Label>
          </g>
        );
      })}
      <Label x={0} y={box.y + 14} rot={part.rot} size={10} weight={600} fill="var(--ink)">
        {def.name}
      </Label>
      {children}
    </>
  );
}
