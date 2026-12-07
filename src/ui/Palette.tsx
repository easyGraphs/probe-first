import { useSyncExternalStore } from 'react';
import type { ComponentDefinition } from '../core/component';
import { listComponents, onRegistryChange } from '../core/registry';
import { setPlacing, useStore } from '../store';

let snapshot = listComponents();
const subscribe = (fn: () => void) =>
  onRegistryChange(() => {
    snapshot = listComponents();
    fn();
  });

function Thumbnail({ def }: { def: ComponentDefinition }) {
  const xs = [def.box.x, def.box.x + def.box.w, ...def.pins.map((p) => p.x)];
  const ys = [def.box.y, def.box.y + def.box.h, ...def.pins.map((p) => p.y)];
  const x = Math.min(...xs) - 4;
  const y = Math.min(...ys) - 4;
  const w = Math.max(...xs) - x + 4;
  const h = Math.max(...ys) - y + 4;
  const big = !!def.Icon || w > 100 || h > 100;
  return (
    <svg className="thumb" viewBox={big ? '-24 -16 48 32' : `${x} ${y} ${w} ${h}`}>
      {def.Icon ? (
        <def.Icon />
      ) : big ? (
        <>
          <rect x={-12} y={-13} width={24} height={26} rx={2} fill="var(--chip)" stroke="var(--ink)" strokeWidth={1.4} />
          <path d="M-18 -7H-12M-18 0H-12M-18 7H-12M12 -7H18M12 0H18M12 7H18" stroke="var(--ink)" strokeWidth={1.4} />
        </>
      ) : (
        <def.Symbol part={{ id: '', type: def.type, x: 0, y: 0, rot: 0, params: def.defaults }} live={undefined} voltage={null} />
      )}
    </svg>
  );
}

export function Palette() {
  const placing = useStore((s) => s.placing);
  const components = useSyncExternalStore(subscribe, () => snapshot);
  const groups = new Map<string, ComponentDefinition[]>();
  for (const def of components) {
    if (!groups.has(def.category)) groups.set(def.category, []);
    groups.get(def.category)!.push(def);
  }
  return (
    <aside className="palette">
      {[...groups].map(([category, defs]) => (
        <section key={category}>
          <div className="section-title">{category}</div>
          {defs.map((def) => (
            <button
              key={def.type}
              className={`palette-item ${placing === def.type ? 'active' : ''}`}
              title={def.hint}
              onClick={() => setPlacing(placing === def.type ? null : def.type)}
            >
              <Thumbnail def={def} />
              <span>{def.name}</span>
            </button>
          ))}
        </section>
      ))}
    </aside>
  );
}
