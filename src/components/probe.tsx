import { useEffect, useRef } from 'react';
import type { ComponentDefinition, PanelProps } from '../core/component';
import { formatSI } from '../core/geometry';
import { traceStats, type TraceStats } from '../sim/trace';
import { Label, line } from './kit';

export const TRACE_COLORS = ['#ffd23f', '#4fd1c5', '#ff7ab6', '#8ab4ff', '#a3e635', '#ff9f43'];
const traceColor = (index: number | undefined) => TRACE_COLORS[(index ?? 0) % TRACE_COLORS.length];

/** A close-up of this probe's signal with its measurements. */
function ProbePanel({ part, scope, running }: PanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stats: TraceStats | null = scope ? traceStats(scope.trace, scope.time) : null;
  // Show a few whole periods of a switching signal, otherwise the last second.
  const seconds = stats?.frequency ? 4 / stats.frequency : 1;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!scope?.trace || !stats) return;

    const { t, v } = scope.trace;
    const t0 = scope.time - seconds;
    let first = t.length - 1;
    while (first > 0 && t[first - 1] >= t0) first--;
    let lo = Math.min(0, stats.min);
    let hi = Math.max(stats.max, lo + 1);
    for (let i = first; i < t.length; i++) {
      if (v[i] < lo) lo = v[i];
      if (v[i] > hi) hi = v[i];
    }
    const pad = 6;
    const xOf = (time: number) => ((time - t0) / seconds) * w;
    const yOf = (volts: number) => pad + (1 - (volts - lo) / (hi - lo)) * (h - 2 * pad);

    g.strokeStyle = '#1e2836';
    g.beginPath();
    for (const volts of [lo, (lo + hi) / 2, hi]) {
      g.moveTo(0, yOf(volts));
      g.lineTo(w, yOf(volts));
    }
    g.stroke();

    // Each sample holds for the interval before it, so draw the trace as steps.
    g.strokeStyle = traceColor(part.params.color);
    g.lineWidth = 1.5;
    g.beginPath();
    const begin = Math.max(0, first - 1);
    g.moveTo(Math.max(0, xOf(t[begin])), yOf(v[Math.min(begin + 1, t.length - 1)]));
    for (let i = begin + 1; i < t.length; i++) {
      g.lineTo(xOf(t[i - 1]), yOf(v[i]));
      g.lineTo(xOf(t[i]), yOf(v[i]));
    }
    g.stroke();

    if (stats.frequency) {
      g.strokeStyle = '#6b7c93';
      g.setLineDash([4, 4]);
      g.beginPath();
      g.moveTo(0, yOf(stats.mean));
      g.lineTo(w, yOf(stats.mean));
      g.stroke();
      g.setLineDash([]);
    }
  });

  if (!stats) return <p className="muted">Run the simulation to see this signal.</p>;
  const volts = (value: number) => `${value.toFixed(3)} V`;
  return (
    <div className="probe-panel">
      <div className="section-title">
        Signal · last {formatSI(seconds)}s{running ? '' : ' · stopped'}
      </div>
      <canvas ref={canvasRef} className="mini-scope" />
      <div className="readings">
        {stats.frequency ? (
          <>
            <div>
              <span>Average</span>
              <b>{volts(stats.mean)}</b>
            </div>
            <div>
              <span>Frequency</span>
              <b>{formatSI(stats.frequency)}Hz</b>
            </div>
            <div>
              <span>Duty cycle</span>
              <b>{(stats.duty! * 100).toFixed(1)} %</b>
            </div>
          </>
        ) : (
          <div>
            <span>Voltage</span>
            <b>{volts(stats.value)}</b>
          </div>
        )}
        <div>
          <span>Min / max</span>
          <b>
            {stats.min.toFixed(2)} / {stats.max.toFixed(2)} V
          </b>
        </div>
      </div>
    </div>
  );
}

export const probe: ComponentDefinition = {
  type: 'probe',
  name: 'Voltage probe',
  category: 'Tools',
  hint: 'Shows the node voltage and plots it on the scope. On a switching signal (PWM) it shows the average.',
  prefix: 'TP',
  hideLabel: true,
  pins: [{ id: 'p', x: 0, y: 0 }],
  box: { x: 6, y: -32, w: 58, h: 20 },
  defaults: { label: '', color: 0 },
  params: [{ key: 'label', label: 'Label', kind: 'text' }],
  probe: true,
  Symbol: ({ part, live }) => {
    const color = traceColor(part.params.color);
    const stats = live as TraceStats | undefined;
    // A fast-switching signal would flicker between its two levels; show its average instead.
    const text = !stats
      ? part.params.label || 'probe'
      : stats.frequency
        ? `≈${stats.mean.toFixed(2)} V`
        : `${stats.value.toFixed(2)} V`;
    return (
      <>
        <path d="M0 0L8 -12" {...line} stroke={color} />
        <rect x={6} y={-32} width={58} height={20} rx={4} fill="var(--chip)" stroke={color} strokeWidth={1.4} />
        <Label x={35} y={-22} rot={part.rot} fill={color} size={10} weight={600}>
          {text}
        </Label>
      </>
    );
  },
  Panel: ProbePanel,
};
