/**
 * Analog circuit solver: nodal analysis with Newton iteration for nonlinear
 * parts and backward-Euler companion models for capacitors.
 *
 * Every device is expressed as conductances and current sources (voltage
 * sources carry a tiny series resistance), so the system matrix is always
 * solvable, even for a dead short across a supply.
 */

export interface Device {
  /**
   * Add this device's conductances / currents for the present linearisation point.
   *
   * Must not change the device: it is called several times per step while the
   * solver iterates, and once more against the finished solution to measure the
   * device's power. Keep state changes in update(), accept() and digital().
   */
  stamp(c: Circuit, dt: number): void;
  /** Nonlinear devices: move the linearisation point to the new solution. Returns true when settled. */
  update?(c: Circuit): boolean;
  /**
   * Called once a solution is accepted, with the voltages that held during the
   * step; `c.time` is still the step's start. Also called after the instant
   * re-solves that follow a digital change, with `dt` = DT_INSTANT, so anything
   * integrated here must be scaled by `dt`.
   */
  accept?(c: Circuit, dt: number): void;
  /**
   * Digital behaviour evaluated on the solved voltages; `c.time` is the end of
   * the step. Returns true if the device's outputs changed, which triggers a
   * re-solve and another round, so it must come to rest: give thresholds some
   * hysteresis. Also runs right after every circuit rebuild, so input levels
   * remembered for edge detection have to be carried over in adopt().
   */
  digital?(c: Circuit): boolean;
  /**
   * Devices that act on their own schedule: the simulated time of their next
   * event, or Infinity when nothing is pending. A time step ends there, and
   * digital() is then called, which must move the event on. Steps are never
   * shorter than 100 ns, so closer events arrive that much late.
   */
  due?(): number;
}

const GMIN = 1e-9;
export const GND = -1;
const MAX_ITERATIONS = 80;
/** Stand-in for "no time passes" so capacitors hold their voltage across an instantaneous re-solve. */
export const DT_INSTANT = 1e-10;

export class Circuit {
  readonly x: Float64Array;
  private readonly A: Float64Array;
  private readonly rhs: Float64Array;
  devices: Device[] = [];
  /** Simulated time in seconds, for devices whose behaviour depends on timing. */
  time = 0;
  /** False if the last solve did not converge. */
  converged = true;
  /**
   * When set, every time step adds the energy each device absorbed (joules,
   * negative for a source) to the entry at its index in `devices`.
   */
  energy: Float64Array | null = null;
  /**
   * Filled in alongside `energy`: for each node, the largest conductance any
   * device has put on it and that device's index. The strongest connection
   * to a node is whatever is driving it.
   */
  readonly driveG: Float64Array;
  readonly driveBy: Int32Array;
  private metering = false;
  private metered = 0;
  private watts = 0;

  constructor(readonly n: number) {
    this.x = new Float64Array(n);
    this.A = new Float64Array(n * n);
    this.rhs = new Float64Array(n);
    this.driveG = new Float64Array(n);
    this.driveBy = new Int32Array(n).fill(-1);
  }

  private drives(node: number, g: number) {
    if (node >= 0 && g > this.driveG[node]) {
      this.driveG[node] = g;
      this.driveBy[node] = this.metered;
    }
  }

  /** Voltage of a node (ground is node -1). */
  v(node: number): number {
    return node < 0 ? 0 : this.x[node];
  }

  /** Conductance g between nodes a and b. */
  G(a: number, b: number, g: number) {
    if (this.metering) {
      const v = this.v(a) - this.v(b);
      this.watts += g * v * v;
      this.drives(a, g);
      this.drives(b, g);
      return;
    }
    const { A, n } = this;
    if (a >= 0) A[a * n + a] += g;
    if (b >= 0) A[b * n + b] += g;
    if (a >= 0 && b >= 0) {
      A[a * n + b] -= g;
      A[b * n + a] -= g;
    }
  }

  /** Current source pushing i amps from node a, through the device, into node b. */
  I(a: number, b: number, i: number) {
    if (this.metering) {
      this.watts += i * (this.v(a) - this.v(b));
      return;
    }
    if (a >= 0) this.rhs[a] -= i;
    if (b >= 0) this.rhs[b] += i;
  }

  /**
   * Raw matrix entry, for devices whose terminal currents depend on voltages
   * elsewhere (transistors): adds `g` amps per volt of node `col` to the
   * current leaving node `row` through the device.
   */
  transfer(row: number, col: number, g: number) {
    if (this.metering) {
      this.watts += this.v(row) * g * this.v(col);
      if (row === col) this.drives(row, g);
      return;
    }
    if (row >= 0 && col >= 0) this.A[row * this.n + col] += g;
  }

  /** Constant current `i` leaving node `node` through the device. */
  out(node: number, i: number) {
    if (this.metering) {
      this.watts += this.v(node) * i;
      return;
    }
    if (node >= 0) this.rhs[node] -= i;
  }

  solve(dt: number): boolean {
    const { A, rhs, x, n, devices } = this;
    if (dt < DT_INSTANT) dt = DT_INSTANT;
    this.converged = false;
    for (let iter = 0; iter < MAX_ITERATIONS && !this.converged; iter++) {
      A.fill(0);
      rhs.fill(0);
      for (let i = 0; i < n; i++) A[i * n + i] = GMIN;
      for (const d of devices) d.stamp(this, dt);
      gauss(A, rhs, n);
      x.set(rhs);
      this.converged = true;
      for (const d of devices) if (d.update && !d.update(this)) this.converged = false;
    }
    if (this.energy && dt > DT_INSTANT) this.meter(dt);
    for (const d of devices) d.accept?.(this, dt);
    return this.converged;
  }

  /**
   * Works out each device's power from the solution. A device's stamp is the
   * description of its terminal currents, so replaying it against the solved
   * voltages gives voltage × current for every terminal without the device
   * having to report anything itself.
   */
  private meter(dt: number) {
    const energy = this.energy!;
    this.metering = true;
    for (let i = 0; i < this.devices.length; i++) {
      this.watts = 0;
      this.metered = i;
      this.devices[i].stamp(this, dt);
      energy[i] += this.watts * dt;
    }
    this.metering = false;
  }
}

/** In-place Gaussian elimination with partial pivoting; the solution is left in b. */
function gauss(A: Float64Array, b: Float64Array, n: number) {
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(A[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const mag = Math.abs(A[r * n + col]);
      if (mag > best) {
        best = mag;
        pivot = r;
      }
    }
    if (pivot !== col) {
      for (let k = col; k < n; k++) {
        const t = A[col * n + k];
        A[col * n + k] = A[pivot * n + k];
        A[pivot * n + k] = t;
      }
      const t = b[col];
      b[col] = b[pivot];
      b[pivot] = t;
    }
    const d = A[col * n + col];
    if (d === 0) continue;
    for (let r = col + 1; r < n; r++) {
      const f = A[r * n + col] / d;
      if (f === 0) continue;
      for (let k = col; k < n; k++) A[r * n + k] -= f * A[col * n + k];
      b[r] -= f * b[col];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let k = r + 1; k < n; k++) sum -= A[r * n + k] * b[k];
    const d = A[r * n + r];
    b[r] = d === 0 ? 0 : sum / d;
  }
}
