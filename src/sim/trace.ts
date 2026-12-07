export interface Trace {
  t: number[];
  v: number[];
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
