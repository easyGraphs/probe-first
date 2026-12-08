/**
 * Reads an ESPHome YAML configuration and picks out what the simulated board can do.
 *
 * Only GPIO-level components are simulated (see SUPPORTED below). Anything else in the file is
 * left out and named in `warnings`, so a real configuration can be pasted and partly works.
 * Mistakes in the simulated parts (an unknown pin, a missing name) are errors.
 */
import { parseDocument } from 'yaml';

export interface BoardPins {
  /** GPIO numbers of the board, in emulator slot order. */
  gpio: number[];
  /** GPIO numbers that can measure a voltage. */
  adc: number[];
}

interface Common {
  /** Object id: unique on the device, and what the entity is called in Home Assistant. */
  id: string;
  name: string;
  /** Index of the pin in the board's GPIO list. */
  slot: number;
  inverted: boolean;
}
export type Entity =
  | (Common & { type: 'switch' })
  | (Common & { type: 'binary_sensor'; pull: 'up' | 'down' | null; deviceClass: string })
  | (Common & {
      type: 'sensor';
      /** Seconds between readings. */
      interval: number;
      /** reading = volts × multiply + offset */
      multiply: number;
      offset: number;
      unit: string;
      decimals: number;
      deviceClass: string;
    })
  | (Common & { type: 'light'; dimmable: boolean; frequency: number; gamma: number });

export interface DeviceConfig {
  name: string;
  friendlyName: string;
  entities: Entity[];
  warnings: string[];
}

/** Sections that configure the real chip's radio, logging and updates: accepted, nothing to simulate. */
const IGNORED = new Set([
  'esphome', 'esp32', 'substitutions', 'wifi', 'api', 'ota', 'logger', 'captive_portal', 'mdns', 'web_server',
  'improv_serial', 'esp32_improv', 'safe_mode', 'time', 'network', 'preferences', 'external_components',
]);
const SUPPORTED = 'switch (gpio), binary_sensor (gpio), sensor (adc), output (gpio, ledc), light (binary, monochromatic)';

const list = (v: unknown): any[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const isMap = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const flag = (v: unknown) => v === true || /^(true|yes|on)$/i.test(String(v));

/** "10s", "500ms", "2min" -> seconds. */
function seconds(v: unknown, what: string): number {
  const m = /^\s*([\d.]+)\s*(ms|s|sec|min|h)?\s*$/.exec(String(v));
  const scale = { ms: 0.001, s: 1, sec: 1, min: 60, h: 3600 }[m?.[2] ?? 's']!;
  const value = m ? Number(m[1]) * scale : NaN;
  if (!(value > 0)) throw new Error(`${what}: "${v}" is not a time such as 10s or 500ms.`);
  return value;
}

/** Replaces $name and ${name} from the substitutions section in every string. */
function substitute(value: any, vars: Record<string, any>): any {
  if (typeof value === 'string')
    return value.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, a, b) => (a ?? b) in vars ? String(vars[a ?? b]) : all);
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
  return value;
}

export function parseConfig(text: string, board: BoardPins): DeviceConfig {
  const doc = parseDocument(text, { merge: true });
  if (doc.errors.length) {
    const e = doc.errors[0];
    throw new Error(`YAML, line ${e.linePos?.[0].line ?? '?'}: ${e.message.split('\n')[0]}`);
  }
  const raw = doc.toJS();
  if (!isMap(raw)) throw new Error('The configuration is empty. It needs at least "esphome:" with a name.');
  const root = substitute(raw, isMap(raw.substitutions) ? raw.substitutions : {}) as Record<string, any>;

  const name = String(root.esphome?.name ?? '');
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name))
    throw new Error('"esphome: name:" is required: lower-case letters, digits and hyphens, at most 31 characters.');

  const warnings: string[] = [];
  const entities: Entity[] = [];

  /** `GPIO4`, `4`, or a map with number, inverted and mode. */
  function pin(spec: unknown, what: string, needs?: 'adc') {
    const map = isMap(spec) ? spec : { number: spec };
    const m = /^\s*(?:GPIO)?(\d+)\s*$/i.exec(String(map.number ?? ''));
    if (!m) throw new Error(`${what}: a pin such as GPIO4 is required.`);
    const gpio = Number(m[1]);
    const slot = board.gpio.indexOf(gpio);
    if (slot < 0) throw new Error(`${what}: this board has no GPIO${gpio}.`);
    if (needs === 'adc' && !board.adc.includes(gpio))
      throw new Error(`${what}: GPIO${gpio} cannot measure a voltage. ADC pins: ${board.adc.map((n) => `GPIO${n}`).join(', ')}.`);
    const mode = isMap(map.mode) ? map.mode : { [String(map.mode ?? '').toLowerCase()]: true };
    const pull: 'up' | 'down' | null =
      flag(mode.pullup) || mode.input_pullup ? 'up' : flag(mode.pulldown) || mode.input_pulldown ? 'down' : null;
    return { slot, inverted: flag(map.inverted), pull };
  }

  function add(entity: Entity) {
    if (entities.some((e) => e.id === entity.id)) throw new Error(`Two entities are called "${entity.name}". Names must differ.`);
    entities.push(entity);
  }
  function named(item: any, what: string) {
    const label = String(item.name ?? '');
    const id = slug(label);
    if (!id) throw new Error(`${what}: a name is required.`);
    return { id, name: label };
  }
  const skip = (section: string, item: any) =>
    warnings.push(`${section}: platform "${item?.platform ?? '?'}" is not simulated${item?.name ? ` ("${item.name}")` : ''}.`);

  for (const item of list(root.switch)) {
    if (item?.platform !== 'gpio') {
      skip('switch', item);
      continue;
    }
    const what = `switch "${item.name ?? ''}"`;
    const { slot, inverted } = pin(item.pin, what);
    add({ type: 'switch', ...named(item, what), slot, inverted });
  }

  for (const item of list(root.binary_sensor)) {
    if (item?.platform !== 'gpio') {
      skip('binary_sensor', item);
      continue;
    }
    const what = `binary_sensor "${item.name ?? ''}"`;
    if (item.filters) warnings.push(`${what}: filters are not simulated; the pin is reported as it is.`);
    add({ type: 'binary_sensor', ...named(item, what), ...pin(item.pin, what), deviceClass: String(item.device_class ?? '') });
  }

  for (const item of list(root.sensor)) {
    if (item?.platform !== 'adc') {
      skip('sensor', item);
      continue;
    }
    const what = `sensor "${item.name ?? ''}"`;
    let multiply = 1;
    let offset = 0;
    for (const filter of list(item.filters)) {
      const [kind, value] = isMap(filter) ? Object.entries(filter)[0] : [String(filter), undefined];
      // Applied in the order written, as ESPHome does.
      if (kind === 'multiply' && Number.isFinite(Number(value))) (multiply *= Number(value)), (offset *= Number(value));
      else if (kind === 'offset' && Number.isFinite(Number(value))) offset += Number(value);
      else warnings.push(`${what}: filter "${kind}" is not simulated.`);
    }
    const { slot } = pin(item.pin, what, 'adc');
    add({
      type: 'sensor',
      ...named(item, what),
      slot,
      inverted: false,
      interval: seconds(item.update_interval ?? '60s', what),
      multiply,
      offset,
      unit: String(item.unit_of_measurement ?? 'V'),
      decimals: Number.isInteger(item.accuracy_decimals) ? item.accuracy_decimals : 2,
      deviceClass: String(item.device_class ?? 'voltage'),
    });
  }

  // Outputs have no entity of their own; a light refers to one by id.
  const outputs = new Map<string, { slot: number; inverted: boolean; pwm: boolean; frequency: number }>();
  for (const item of list(root.output)) {
    if (item?.platform !== 'gpio' && item?.platform !== 'ledc') {
      skip('output', item);
      continue;
    }
    const what = `output "${item.id ?? ''}"`;
    if (!item.id) throw new Error('output: an id is required, for a light to refer to.');
    const p = pin(item.pin, what);
    const hz = /^\s*([\d.]+)\s*(k?)hz\s*$/i.exec(String(item.frequency ?? '1000Hz'));
    const frequency = hz ? Number(hz[1]) * (hz[2] ? 1000 : 1) : NaN;
    if (!(frequency >= 1 && frequency <= 40_000)) throw new Error(`${what}: the frequency must be between 1Hz and 40kHz.`);
    // An output can be inverted on its own as well as on its pin.
    outputs.set(String(item.id), { slot: p.slot, inverted: p.inverted !== flag(item.inverted), pwm: item.platform === 'ledc', frequency });
  }

  for (const item of list(root.light)) {
    if (item?.platform !== 'binary' && item?.platform !== 'monochromatic') {
      skip('light', item);
      continue;
    }
    const what = `light "${item.name ?? ''}"`;
    const output = outputs.get(String(item.output ?? ''));
    if (!output) throw new Error(`${what}: output "${item.output ?? ''}" is not defined (gpio and ledc outputs are simulated).`);
    const dimmable = item.platform === 'monochromatic';
    if (dimmable && !output.pwm) throw new Error(`${what}: a monochromatic light needs a ledc output; a gpio output can only switch.`);
    const gamma = Number(item.gamma_correct ?? 2.8);
    add({
      type: 'light',
      ...named(item, what),
      slot: output.slot,
      inverted: output.inverted,
      dimmable,
      frequency: output.frequency,
      gamma: gamma > 0 ? gamma : 1,
    });
  }

  for (const key of Object.keys(root)) {
    if (IGNORED.has(key) || ['switch', 'binary_sensor', 'sensor', 'output', 'light'].includes(key)) continue;
    warnings.push(`"${key}:" is not simulated.`);
  }
  if (root.api?.encryption || root.api?.password)
    warnings.push('The API key is not used: the simulated device is unencrypted. Add it in Home Assistant without a key.');
  for (const w of doc.warnings) if (!/Unresolved tag/.test(w.message)) warnings.push(`YAML: ${w.message.split('\n')[0]}`);
  if (entities.length === 0) warnings.push(`Nothing to show in Home Assistant yet. Simulated: ${SUPPORTED}.`);

  return { name, friendlyName: String(root.esphome?.friendly_name ?? ''), entities, warnings };
}
