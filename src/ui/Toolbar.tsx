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

import { AgentLink } from './AgentLink';

const CONTRIBUTE_URL = 'https://github.com/easyGraphs/probe-first/blob/main/CONTRIBUTING.md';

/** The GitHub mark, drawn to sit beside button text. */
const GitHubMark = () => (
  <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);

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
      <AgentLink />
      <a
        className="contribute"
        href={CONTRIBUTE_URL}
        target="_blank"
        rel="noreferrer"
        title="Add a component, fix a model or report a bug: the project lives on GitHub"
      >
        <GitHubMark />
        Contribute
      </a>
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
