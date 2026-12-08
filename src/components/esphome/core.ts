/**
 * What an ESPHome firmware would do with the board, done directly: no firmware is compiled or
 * emulated. Each configured entity drives or reads its pin the way the ESPHome component of the
 * same name does, and reports to Home Assistant through the bridge link.
 *
 * Time is counted in microseconds (a 1 MHz "clock"), fine enough for LEDC PWM up to 40 kHz.
 */
import { PinState, type McuCore } from '../mcu/core';
import type { DeviceConfig, Entity } from './config';
import type { Command, Description, Link } from './link';

type Light = Extract<Entity, { type: 'light' }>;
type Sensor = Extract<Entity, { type: 'sensor' }>;

const SLOTS = 32;
/** ESPHome takes the first reading shortly after boot rather than a whole interval later. */
const FIRST_READING_US = 500_000;
/** Binary sensors start reporting this long after boot, once pull resistors have settled the pins. */
const SETTLE_US = 1000;

export class EsphomeCore implements McuCore {
  readonly clockHz = 1_000_000;
  /** Microseconds since boot. */
  private now = 0;
  private readonly pins: PinState[] = new Array(SLOTS).fill(PinState.Input);
  private readonly volts = new Float64Array(SLOTS);
  private readonly levels: boolean[] = new Array(SLOTS).fill(false);
  private readonly states: Record<string, any> = {};
  /** PWM lights: entity, period and high time in microseconds (high 0 or the period = steady). */
  private readonly pwm: { light: Light; period: number; high: number }[] = [];
  private readonly sensors: { sensor: Sensor; next: number }[] = [];

  constructor(
    private readonly config: DeviceConfig,
    private readonly model: string,
    private readonly log: (line: string) => void,
    private readonly link: Link | null,
  ) {
    for (const e of config.entities) {
      if (e.type === 'switch') {
        this.states[e.id] = false; // restore_mode ALWAYS_OFF, the default
        this.pins[e.slot] = e.inverted ? PinState.High : PinState.Low;
      } else if (e.type === 'light') {
        this.states[e.id] = { state: false, brightness: 1 };
        if (e.dimmable) this.pwm.push({ light: e, period: Math.round(1e6 / e.frequency), high: 0 });
        this.applyLight(e);
      } else if (e.type === 'binary_sensor') {
        this.states[e.id] = null; // known after the first look at the pin
        this.pins[e.slot] = e.pull === 'up' ? PinState.InputPullUp : e.pull === 'down' ? PinState.InputPullDown : PinState.Input;
      } else {
        this.states[e.id] = null;
        this.sensors.push({ sensor: e, next: FIRST_READING_US });
      }
    }
    this.log(`[C][app] ${config.name}: ${config.entities.length} entities on a simulated ${model}`);
    for (const w of config.warnings) this.log(`[W][config] ${w}`);
    if (link) link.onCommand = (command) => this.command(command);
    this.publish();
  }

  /** A command from Home Assistant. */
  command({ id, state, brightness }: Command) {
    const e = this.config.entities.find((x) => x.id === id);
    if (e?.type === 'switch' && state !== undefined) {
      this.states[id] = state;
      this.pins[e.slot] = state !== e.inverted ? PinState.High : PinState.Low;
      this.log(`[D][switch] '${e.name}' turning ${state ? 'ON' : 'OFF'}`);
    } else if (e?.type === 'light') {
      const s = this.states[id];
      if (state !== undefined) s.state = state;
      if (brightness !== undefined && e.dimmable) s.brightness = Math.max(0, Math.min(1, brightness));
      this.applyLight(e);
      this.log(`[D][light] '${e.name}' ${s.state ? `ON${e.dimmable ? `, brightness ${Math.round(s.brightness * 100)}%` : ''}` : 'OFF'}`);
    } else return;
    this.publish();
  }

  private applyLight(e: Light) {
    const { state, brightness } = this.states[e.id];
    // The duty cycle is the brightness after gamma correction, as the monochromatic light writes it.
    let duty = !state ? 0 : e.dimmable ? Math.pow(brightness, e.gamma) : 1;
    if (e.inverted) duty = 1 - duty;
    const pwm = this.pwm.find((p) => p.light === e);
    if (pwm) pwm.high = Math.round(duty * pwm.period);
    else this.pins[e.slot] = duty > 0.5 ? PinState.High : PinState.Low;
  }

  private publish() {
    if (!this.link) return;
    const description: Description = {
      name: this.config.name,
      friendlyName: this.config.friendlyName,
      model: this.model,
      entities: this.config.entities.map((e) => ({
        type: e.type,
        id: e.id,
        name: e.name,
        deviceClass: 'deviceClass' in e ? e.deviceClass : undefined,
        unit: e.type === 'sensor' ? e.unit : undefined,
        decimals: e.type === 'sensor' ? e.decimals : undefined,
        dimmable: e.type === 'light' ? e.dimmable : undefined,
      })),
      states: structuredClone(this.states),
    };
    this.link.publish(description);
  }

  run(cycles: number): number {
    this.link?.alive();
    const start = this.now;
    let stop = start + cycles;
    // Stop at the next PWM edge, so the circuit sees it at the right moment.
    for (const { period, high } of this.pwm) {
      if (high <= 0 || high >= period) continue;
      const phase = this.now % period;
      stop = Math.min(stop, this.now + (phase < high ? high - phase : period - phase));
    }
    const settled = this.now < SETTLE_US && stop >= SETTLE_US;
    this.now = stop;
    if (settled) this.readInputs();
    let read = false;
    for (const s of this.sensors) {
      if (s.next > this.now) continue;
      s.next += Math.round(s.sensor.interval * 1e6);
      const value = this.volts[s.sensor.slot] * s.sensor.multiply + s.sensor.offset;
      this.states[s.sensor.id] = value;
      this.log(`[D][sensor] '${s.sensor.name}': ${value.toFixed(s.sensor.decimals)} ${s.sensor.unit}`);
      read = true;
    }
    if (read) this.publish();
    return stop - start;
  }

  pinState(pin: number): PinState {
    for (const { light, period, high } of this.pwm) {
      if (light.slot === pin) return this.now % period < high ? PinState.High : PinState.Low;
    }
    return this.pins[pin];
  }

  setInput(pin: number, high: boolean) {
    this.levels[pin] = high;
    if (this.now >= SETTLE_US) this.readInputs();
  }

  private readInputs() {
    let changed = false;
    for (const e of this.config.entities) {
      if (e.type !== 'binary_sensor') continue;
      const state = this.levels[e.slot] !== e.inverted;
      if (this.states[e.id] === state) continue;
      this.states[e.id] = state;
      this.log(`[D][binary_sensor] '${e.name}': ${state ? 'ON' : 'OFF'}`);
      changed = true;
    }
    if (changed) this.publish();
  }

  setAnalog(channel: number, volts: number, reference: number) {
    this.volts[channel] = Math.min(volts, reference);
  }

  serialWrite() {}
}
