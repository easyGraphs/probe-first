import { useEffect, useRef, useState } from 'react';
import { TRACE_COLORS } from '../components/probe';
import { getComponent } from '../core/registry';
import { getScopeData, updateParams, useStore } from '../store';

const WINDOWS = [
  { label: '20 ms', seconds: 0.02 },
  { label: '200 ms', seconds: 0.2 },
  { label: '2 s', seconds: 2 },
  { label: '5 s', seconds: 5 },
  { label: '10 s', seconds: 10 },
];

/** Plots every probe's voltage over the most recent stretch of simulated time. */
export function Scope() {
  const design = useStore((s) => s.design);
  const running = useStore((s) => s.running);
  const frame = useStore((s) => s.frame);
  const [windowIndex, setWindowIndex] = useState(2);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probes = design.parts.filter((p) => getComponent(p.type)?.probe);
  const shown = probes.filter((p) => !p.params.hidden);

  useEffect(() => {
    const canvas = canvasRef.current;
    const data = getScopeData();
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    let vMax = 5;
    let vMin = 0;
    if (data) {
      for (const probe of shown) {
        for (const v of data.traces.get(probe.id)?.v ?? []) {
          if (v > vMax) vMax = v;
          if (v < vMin) vMin = v;
        }
      }
    }
    const pad = { l: 34, r: 8, t: 8, b: 8 };
    const span = vMax - vMin || 1;
    const yOf = (v: number) => pad.t + (1 - (v - vMin) / span) * (h - pad.t - pad.b);

    g.font = '10px ui-monospace, monospace';
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const v = vMin + (span * i) / 5;
      g.strokeStyle = '#1e2836';
      g.beginPath();
      g.moveTo(pad.l, yOf(v));
      g.lineTo(w - pad.r, yOf(v));
      g.stroke();
      g.fillStyle = '#6b7c93';
      g.fillText(`${v.toFixed(1)}`, pad.l - 6, yOf(v));
    }
    if (!data) return;

    const seconds = WINDOWS[windowIndex].seconds;
    const t1 = data.time;
    const t0 = t1 - seconds;
    const xOf = (t: number) => pad.l + ((t - t0) / seconds) * (w - pad.l - pad.r);
    for (const probe of shown) {
      const trace = data.traces.get(probe.id);
      if (!trace || !trace.t.length) continue;
      // Binary search for the first sample inside the window.
      let lo = 0;
      let hi = trace.t.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (trace.t[mid] < t0) lo = mid + 1;
        else hi = mid;
      }
      g.strokeStyle = TRACE_COLORS[(probe.params.color ?? 0) % TRACE_COLORS.length];
      g.lineWidth = 1.5;
      g.beginPath();
      const first = Math.max(0, lo - 1);
      g.moveTo(Math.max(pad.l, xOf(trace.t[first])), yOf(trace.v[first]));
      for (let i = first + 1; i < trace.t.length; i++) g.lineTo(xOf(trace.t[i]), yOf(trace.v[i]));
      g.lineTo(xOf(t1), yOf(trace.v[trace.v.length - 1]));
      g.stroke();
    }
  }, [frame, running, windowIndex, probes.length, shown.length]);

  if (!probes.length) return null;
  return (
    <div className="scope">
      <div className="scope-side">
        <div className="section-title">Scope{!running && getScopeData() ? ' · stopped' : ''}</div>
        {probes.map((p) => (
          <button
            key={p.id}
            className={`legend ${p.params.hidden ? 'off' : ''}`}
            title={p.params.hidden ? 'Show this trace' : 'Hide this trace'}
            aria-pressed={!p.params.hidden}
            onClick={() => updateParams(p.id, { hidden: !p.params.hidden }, false)}
          >
            <i style={{ background: TRACE_COLORS[(p.params.color ?? 0) % TRACE_COLORS.length] }} />
            <span>{p.params.label || p.id}</span>
          </button>
        ))}
        <select value={windowIndex} onChange={(e) => setWindowIndex(Number(e.target.value))} title="Time span shown">
          {WINDOWS.map((win, i) => (
            <option key={win.label} value={i}>
              {win.label}
            </option>
          ))}
        </select>
      </div>
      <canvas ref={canvasRef} />
    </div>
  );
}
