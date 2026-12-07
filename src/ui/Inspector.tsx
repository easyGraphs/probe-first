import { useEffect, useRef, useState } from 'react';
import type { ParamDef } from '../core/component';
import { formatSI, parseSI } from '../core/geometry';
import { getComponent } from '../core/registry';
import type { Part } from '../core/types';
import {
  checkpoint,
  deleteSelection,
  getEngine,
  getScopeData,
  liveView,
  rotateSelection,
  selectParts,
  updateParams,
  useStore,
} from '../store';
import { Guard } from './Guard';

function ValueField({ part, param }: { part: Part; param: ParamDef }) {
  const value = part.params[param.key];
  const [text, setText] = useState(formatSI(value));
  useEffect(() => setText(formatSI(value)), [value, part.id]);
  const commit = () => {
    // The field shows a rounded value; leaving it untouched must not round what is stored.
    if (text === formatSI(value)) return;
    const parsed = parseSI(text);
    if (parsed === null) setText(formatSI(value));
    else if (parsed !== value) updateParams(part.id, { [param.key]: parsed });
  };
  return (
    <div className="unit-input">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      <span>{param.unit}</span>
    </div>
  );
}

function Field({ part, param }: { part: Part; param: ParamDef }) {
  const value = part.params[param.key];
  // One undo step per edit: saved at the first change after the control is taken hold of.
  const saved = useRef(true);
  const change = (next: unknown) => {
    if (!saved.current) checkpoint();
    saved.current = true;
    updateParams(part.id, { [param.key]: next }, false);
  };
  const begin = () => {
    saved.current = false;
  };
  let control;
  if (param.kind === 'value') {
    control = <ValueField part={part} param={param} />;
  } else if (param.kind === 'select') {
    control = (
      <select value={value} onChange={(e) => updateParams(part.id, { [param.key]: e.target.value })}>
        {param.options?.map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  } else if (param.kind === 'slider') {
    control = (
      <input
        type="range"
        min={param.min ?? 0}
        max={param.max ?? 1}
        step={param.step ?? 0.01}
        value={value}
        onPointerDown={begin}
        onFocus={begin}
        onChange={(e) => change(Number(e.target.value))}
      />
    );
  } else {
    control = <input value={value ?? ''} onFocus={begin} onChange={(e) => change(e.target.value)} />;
  }
  return (
    <label className="field">
      <span>{param.label}</span>
      {control}
    </label>
  );
}

const watts = (w: number) => (Math.abs(w) < 1e-6 ? '0 W' : `${formatSI(w)}W`);

/** Where the power goes, largest first. Shown while simulating with nothing selected. */
function PowerPanel() {
  useStore((s) => s.frame >> 3);
  const design = useStore((s) => s.design);
  const power = getEngine()?.power;
  if (!power) return <p className="muted">Measuring…</p>;
  const rows = design.parts
    .map((part) => ({ part, def: getComponent(part.type), w: power.parts.get(part.id) ?? 0 }))
    .filter((r) => r.def && Math.abs(r.w) >= 1e-6)
    .sort((a, b) => b.w - a.w);
  const users = rows.filter((r) => r.w > 0);
  const sources = rows.filter((r) => r.w < 0);
  const peak = Math.max(1e-9, ...users.map((r) => r.w));
  return (
    <div className="power">
      <div className="power-total">
        <b>{watts(power.total)}</b>
        <span>drawn from the supplies · {watts(power.energy / 3600)}h so far</span>
      </div>
      {sources.map(({ part, def, w }) => (
        <button key={part.id} className="power-row" onClick={() => selectParts([part.id])}>
          <span>
            {part.id} <small>{[def!.valueLabel?.(part), def!.name.toLowerCase()].filter(Boolean).join(' ')}</small>
          </span>
          <b>
            {watts(-w)}
            {Number(part.params.v) ? ` · ${formatSI(-w / Number(part.params.v))}A` : ''}
          </b>
        </button>
      ))}
      <h3>Consumers</h3>
      {users.length === 0 && <p className="muted">Nothing is drawing power.</p>}
      {users.map(({ part, def, w }) => (
        <button key={part.id} className="power-row" onClick={() => selectParts([part.id])}>
          <span>
            {part.id} <small>{def!.name}</small>
          </span>
          <b>{watts(w)}</b>
          <i style={{ width: `${(w / peak) * 100}%` }} />
        </button>
      ))}
    </div>
  );
}

function PartInspector({ part }: { part: Part }) {
  const running = useStore((s) => s.running);
  useStore((s) => (s.running ? s.frame >> 3 : 0)); // refresh live values a few times a second
  const def = getComponent(part.type);
  const engine = running ? getEngine() : null;
  const recording = getScopeData();
  const trace = recording?.traces.get(part.id);
  if (!def) {
    return (
      <div className="inspector-body">
        <h2>{part.id}</h2>
        <p className="muted">
          The component “{part.type}” is not installed, so this part is not simulated. Its wiring is kept.
        </p>
        <button className="danger" onClick={deleteSelection}>
          Delete
        </button>
      </div>
    );
  }
  return (
    <div className="inspector-body">
      <h2>
        {def.hideLabel ? def.name : part.id} {!def.hideLabel && <small>{def.name}</small>}
      </h2>
      <p className="muted">{def.hint}</p>
      {def.params.map((param) => (
        <Field key={param.key} part={part} param={param} />
      ))}
      <div className="row">
        <button onClick={rotateSelection}>Rotate</button>
        <button className="danger" onClick={deleteSelection}>
          Delete
        </button>
      </div>
      {engine && def.pins.length <= 3 && !def.probe && (
        <div className="readings">
          {def.pins.map((pin) => (
            <div key={pin.id}>
              <span>{def.pins.length === 1 ? 'Voltage' : `Pin ${pin.label ?? pin.id}`}</span>
              <b>{engine.voltage(part.id, pin.id).toFixed(3)} V</b>
            </div>
          ))}
        </div>
      )}
      {engine?.power && def.createDevice && (
        <div className="readings">
          <div>
            <span>{(engine.power.parts.get(part.id) ?? 0) < -1e-6 ? 'Supplying' : 'Power'}</span>
            <b>{watts(Math.abs(engine.power.parts.get(part.id) ?? 0))}</b>
          </div>
        </div>
      )}
      {def.Panel && (
        <Guard key={`${part.id} ${running}`} name={`the panel of ${part.id}`} fallback={<p className="muted">This part's panel could not be shown.</p>}>
          <def.Panel
            part={part}
            live={engine ? liveView(part.id) : undefined}
            running={running}
            update={(patch) => updateParams(part.id, patch, false)}
            scope={recording && trace ? { time: recording.time, trace } : null}
            serial={{
              text: engine?.serial.get(part.id) ?? '',
              send: (text) => engine?.serialWrite(part.id, text),
            }}
          />
        </Guard>
      )}
    </div>
  );
}

export function Inspector() {
  const selection = useStore((s) => s.selection);
  const running = useStore((s) => s.running);
  const design = useStore((s) => s.design);
  const part = selection.parts.length === 1 ? design.parts.find((p) => p.id === selection.parts[0]) : undefined;
  const wire = selection.wire ? design.wires.find((w) => w.id === selection.wire) : undefined;

  return (
    <aside className="inspector">
      {selection.parts.length > 1 ? (
        <div className="inspector-body">
          <h2>{selection.parts.length} parts selected</h2>
          <p className="muted">Drag any of them to move the group. Wires between them keep their shape.</p>
          <div className="row">
            <button onClick={rotateSelection}>Rotate</button>
            <button className="danger" onClick={deleteSelection}>
              Delete
            </button>
          </div>
        </div>
      ) : part ? (
        <PartInspector key={part.id} part={part} />
      ) : wire ? (
        <div className="inspector-body">
          <h2>Wire</h2>
          <p className="muted">
            {wire.a.part}.{wire.a.pin} → {wire.b.part}.{wire.b.pin}
          </p>
          <p className="muted">Double-click a wire to add a junction you can branch from.</p>
          <button className="danger" onClick={deleteSelection}>
            Delete
          </button>
        </div>
      ) : (
        <div className="inspector-body">
          {running && (
            <>
              <h2>Power</h2>
              <PowerPanel />
            </>
          )}
          <h2>Getting around</h2>
          <dl className="help">
            <dt>Add a part</dt>
            <dd>Pick it on the left, then click the sheet. Hold Shift to place several.</dd>
            <dt>Wire</dt>
            <dd>Click a pin, click to add bends, then click another pin or a wire. Esc cancels.</dd>
            <dt>Select several</dt>
            <dd>Drag a box on the sheet, or Shift-click parts. ⌘A selects all.</dd>
            <dt>Copy / paste</dt>
            <dd>⌘C, ⌘X, ⌘V (pastes at the pointer), ⌘D duplicates. Parts only; wires are not copied.</dd>
            <dt>Move / rotate / delete</dt>
            <dd>Drag a selected part · R · Delete</dd>
            <dt>Pan</dt>
            <dd>Scroll, or hold Space and drag (or drag with the middle button).</dd>
            <dt>Zoom</dt>
            <dd>Pinch, or ⌘/Ctrl + scroll. Keys: + and −.</dd>
            <dt>Program a chip</dt>
            <dd>Select the microcontroller to edit and upload its firmware.</dd>
            <dt>While simulating</dt>
            <dd>Hold push buttons, click switches, and drag a selected potentiometer's slider.</dd>
          </dl>
        </div>
      )}
    </aside>
  );
}
