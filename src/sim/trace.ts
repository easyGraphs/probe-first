export interface Trace {
  t: number[];
  v: number[];
  /**
   * What came before `t`, thinned out: the lowest and the highest voltage of each short stretch.
   * A switching signal fills `t` in a fraction of a second, and this is what lets a scope still
   * draw the last ten seconds of it, as the band it would be on screen anyway.
   */
  old?: { t: number[]; v: number[] };
}

/** Samples kept in full, enough for the measurements and the scope's short time spans. */
const MAX_POINTS = 24_000;
/** How far back the thinned-out record goes: the scope's longest time span. */
export const HISTORY_SECONDS = 10;
/** One stretch of the thinned-out record; ten seconds are 4000 stretches, more than a scope is wide. */
const STRETCH = HISTORY_SECONDS / 4000;

/** Adds a sample. When the full record is full, its oldest quarter moves to the thinned-out one. */
export function record(trace: Trace, time: number, volts: number) {
  trace.t.push(time);
  trace.v.push(volts);
  if (trace.t.length <= MAX_POINTS) return;

  const count = MAX_POINTS / 4;
  const old = (trace.old ??= { t: [], v: [] });
  let from = 0;
  while (from < count) {
    const stretch = Math.floor(trace.t[from] / STRETCH);
    let low = from;
    let high = from;
    let to = from + 1;
    for (; to < count && Math.floor(trace.t[to] / STRETCH) === stretch; to++) {
      if (trace.v[to] < trace.v[low]) low = to;
      if (trace.v[to] > trace.v[high]) high = to;
    }
    // In the order they happened, so a rising edge still rises.
    for (const i of low === high ? [low] : [Math.min(low, high), Math.max(low, high)]) {
      old.t.push(trace.t[i]);
      old.v.push(trace.v[i]);
    }
    from = to;
  }
  trace.t.splice(0, count);
  trace.v.splice(0, count);

  // One sample from before the limit stays, so a plot of the whole span starts at its edge.
  const stale = old.t.findIndex((t) => t >= time - HISTORY_SECONDS) - 1;
  if (stale > 0) {
    old.t.splice(0, stale);
    old.v.splice(0, stale);
  }
}

/** The part of a recording from `from` on, with one sample before it so a plot starts at the edge. */
export function tail(trace: Trace, from: number): Trace {
  const cut = (t: number[], v: number[]) => {
    const first = Math.max(0, t.findIndex((at) => at >= from) - 1);
    return { t: t.slice(first), v: v.slice(first) };
  };
  // Nothing of the thinned-out record is needed when the full one reaches back far enough.
  if (!trace.old || trace.t[0] <= from) return cut(trace.t, trace.v);
  return { t: trace.t.slice(), v: trace.v.slice(), old: cut(trace.old.t, trace.old.v) };
}

export interface TraceStats {
  /** Most recent voltage. */
  value: number;
  /** Time-weighted average; over whole periods when the signal is periodic. */
  mean: number;
  min: number;
  max: number;
  /** Set when the signal is switching steadily (PWM, clocks): hertz and fraction of time high. */
  frequency: number | null;
  duty: number | null;
}

/**
 * Summarises the last `window` seconds of a recording. Each sample holds the
 * voltage for the interval since the previous sample.
 */
export function traceStats(trace: Trace | undefined, now: number, window = 0.05, maxPoints = 8000): TraceStats | null {
  if (!trace || !trace.t.length) return null;
  const { t, v } = trace;
  const end = t.length - 1;
  let start = end;
  while (start > 0 && t[start - 1] >= now - window && end - start < maxPoints) start--;

  let min = Infinity;
  let max = -Infinity;
  let area = 0;
  for (let i = start; i <= end; i++) {
    if (v[i] < min) min = v[i];
    if (v[i] > max) max = v[i];
    if (i > start) area += v[i] * (t[i] - t[i - 1]);
  }
  const span = t[end] - t[start];
  const stats: TraceStats = {
    value: v[end],
    mean: span > 0 ? area / span : v[end],
    min,
    max,
    frequency: null,
    duty: null,
  };
  if (max - min < 0.3) return stats;

  // Look for a steady square-ish wave: measure between the first and last rising edge.
  const mid = (min + max) / 2;
  let rises = 0;
  let firstRise = 0;
  let lastRise = 0;
  let highTime = 0;
  let cycleArea = 0;
  let pendingHigh = 0;
  let pendingArea = 0;
  for (let i = start + 1; i <= end; i++) {
    const dt = t[i] - t[i - 1];
    if (rises) {
      pendingArea += v[i] * dt;
      if (v[i] > mid) pendingHigh += dt;
    }
    if (v[i] > mid && v[i - 1] <= mid) {
      if (!rises) firstRise = t[i];
      lastRise = t[i];
      rises++;
      // Everything up to this edge belongs to completed periods.
      highTime += pendingHigh;
      cycleArea += pendingArea;
      pendingHigh = pendingArea = 0;
    }
  }
  if (rises >= 3 && lastRise > firstRise) {
    const total = lastRise - firstRise;
    stats.frequency = (rises - 1) / total;
    stats.duty = highTime / total;
    stats.mean = cycleArea / total;
  }
  return stats;
}
