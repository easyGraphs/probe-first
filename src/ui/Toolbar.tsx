import { useRef } from 'react';
import { formatSI } from '../core/geometry';
import { getComponent } from '../core/registry';
import { EXAMPLES, loadExample } from '../examples';
import {
  getEngine,
  redo,
  replaceDesign,
  resetSimulation,
  clearSelection,
  startSimulation,
  stopSimulation,
  undo,
  useStore,
} from '../store';

export function Toolbar() {
  const running = useStore((s) => s.running);
  const preparing = useStore((s) => s.preparing);
  const design = useStore((s) => s.design);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const speed = useStore((s) => s.speed);
  useStore((s) => (s.running ? s.frame >> 2 : 0));
  const fileRef = useRef<HTMLInputElement>(null);
  const engine = getEngine();

  const hasGround = design.parts.some((p) => getComponent(p.type)?.ground);
  const warning = !design.parts.length
    ? null
    : !hasGround
      ? 'No ground symbol: voltages have no reference.'
      : running && engine?.unstable
        ? 'The circuit did not settle; results may be off.'
        : null;

  function exportDesign() {
    const blob = new Blob([JSON.stringify(design, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'schematic.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function importDesign(file: File) {
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.parts) || !Array.isArray(data.wires)) throw new Error();
      replaceDesign(data);
    } catch {
      alert('That file is not a schematic saved from this editor.');
    }
  }

  return (
    <header className="toolbar">
      <strong className="brand">Probe First</strong>
      {running ? (
        <button className="stop" onClick={stopSimulation}>
          ■ Stop
        </button>
      ) : (
        <button className="primary" onClick={startSimulation} disabled={preparing}>
          {preparing ? 'Compiling…' : '▶ Simulate'}
        </button>
      )}
      <button onClick={resetSimulation} disabled={!running} title="Restart firmware and discharge capacitors">
        Reset
      </button>
      {running && engine && (
        <span className="clock">
          {engine.time.toFixed(2)} s <em>· {Math.round(Math.min(speed, 1) * 100)}% speed</em>
        </span>
      )}
      {running && engine?.power && (
        <button className="power-chip" onClick={clearSelection} title="Power drawn from the supplies. Click for the breakdown.">
          ⚡ {engine.power.total < 1e-6 ? '0 W' : `${formatSI(engine.power.total)}W`}
        </button>
      )}
      {warning && <span className="warning">{warning}</span>}
      <span className="grow" />
      <select
        value=""
        onChange={(e) => e.target.value && replaceDesign(loadExample(e.target.value))}
        title="Load an example circuit"
      >
        <option value="">Examples…</option>
        {EXAMPLES.map((ex) => (
          <option key={ex.id} value={ex.id} title={ex.description}>
            {ex.name}
          </option>
        ))}
      </select>
      <button onClick={undo} disabled={!canUndo} title="Undo (⌘Z)">
        Undo
      </button>
      <button onClick={redo} disabled={!canRedo} title="Redo (⇧⌘Z)">
        Redo
      </button>
      <button onClick={exportDesign}>Export</button>
      <button onClick={() => fileRef.current?.click()}>Import</button>
      <button onClick={() => replaceDesign({ parts: [], wires: [] })} disabled={!design.parts.length}>
        Clear
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) importDesign(file);
          e.target.value = '';
        }}
      />
    </header>
  );
}
