import { describe, expect, it } from 'vitest';
import { HISTORY_SECONDS, record, tail, traceStats, type Trace } from './trace';

/** A 1 kHz, 0 to 5 V square wave sampled every 10 µs, as a PWM pin gives the engine. */
function pwm(seconds: number): Trace {
  const trace: Trace = { t: [], v: [] };
  for (let i = 0; i < seconds * 100_000; i++) record(trace, i * 1e-5, i % 100 < 50 ? 5 : 0);
  return trace;
}

describe('probe recording', () => {
  it('still reaches back seconds on a signal that fills the full record in a fraction of one', () => {
    const trace = pwm(3);
    // The full record holds a quarter of a second at this rate.
    expect(trace.t.length).toBeLessThanOrEqual(24_000);
    expect(trace.t[0]).toBeGreaterThan(2.7);
    const old = trace.old!;
    expect(old.t[0]).toBeLessThan(0.01);
    // It joins the full record without a gap, in order.
    expect(old.t[old.t.length - 1]).toBeLessThan(trace.t[0]);
    expect(trace.t[0] - old.t[old.t.length - 1]).toBeLessThan(0.005);
    for (let i = 1; i < old.t.length; i++) expect(old.t[i]).toBeGreaterThan(old.t[i - 1]);
    // Every 10 ms of it still shows the full swing, so it plots as the band PWM is on a scope.
    for (let from = 0; from < 2.6; from += 0.01) {
      const part = old.v.filter((_, i) => old.t[i] >= from && old.t[i] < from + 0.01);
      expect(Math.min(...part)).toBe(0);
      expect(Math.max(...part)).toBe(5);
    }
    // Measurements use the full record and are unchanged.
    expect(traceStats(trace, 3)!.frequency).toBeCloseTo(1000, 0);
  });

  it('forgets what is older than the longest time span, and stays small', () => {
    const trace = pwm(14);
    const old = trace.old!;
    expect(old.t[0]).toBeGreaterThan(14 - HISTORY_SECONDS - 0.5);
    expect(old.t[0]).toBeLessThan(14 - HISTORY_SECONDS);
    expect(old.t.length).toBeLessThan(9000);
  });

  it('keeps a slow signal whole and cuts a recording at a moment', () => {
    const trace: Trace = { t: [], v: [] };
    for (let i = 0; i < 1000; i++) record(trace, i * 0.01, i);
    expect(trace.old).toBeUndefined();
    expect(tail(trace, 5).t[0]).toBeCloseTo(4.99);

    const fast = pwm(3);
    const whole = tail(fast, 1);
    expect(whole.old!.t[0]).toBeLessThan(1);
    expect(whole.old!.t[1]).toBeGreaterThanOrEqual(1);
    expect(whole.t).toEqual(fast.t);
    // Recent enough to lie in the full record: the thinned-out one is left out.
    expect(tail(fast, 2.9).old).toBeUndefined();
  });
});
