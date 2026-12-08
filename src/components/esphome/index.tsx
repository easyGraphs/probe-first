/**
 * ESPHome as the firmware of a board: configured with YAML instead of programmed with a sketch.
 * A board offers it beside its Arduino toolchain (see ../esp32c3).
 *
 * Nothing is compiled: core.ts does what the configured ESPHome components would do with the pins.
 * When the app is served by its own Node server (npm run dev), the device is also reachable from a
 * real Home Assistant as an ESPHome device, through the bridge in server/esphome.mjs.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ComponentType } from 'react';
import type { PanelProps } from '../../core/component';
import type { Part } from '../../core/types';
import type { McuConfig } from '../mcu/device';
import { parseConfig, type BoardPins, type DeviceConfig } from './config';
import { EsphomeCore } from './core';
import { linkFor, linkStatus, subscribeLinkStatus, type LinkStatus } from './link';

const example = (name: string, led: number, button: number, adc: number, pwm: number) => `esphome:
  name: ${name}
  friendly_name: Probe First ${name}

# wifi:, api:, ota: and logger: are accepted and ignored.

switch:
  - platform: gpio
    name: "LED"
    pin: GPIO${led}

binary_sensor:
  - platform: gpio
    name: "Button"
    pin:
      number: GPIO${button}
      mode: INPUT_PULLUP
      inverted: true

sensor:
  - platform: adc
    name: "Level"
    pin: GPIO${adc}
    update_interval: 2s

output:
  - platform: ledc
    id: lamp_pwm
    pin: GPIO${pwm}

light:
  - platform: monochromatic
    name: "Lamp"
    output: lamp_pwm
`;

/** Parsing is repeated on every circuit rebuild and render; the text rarely changes. */
function cached(board: BoardPins) {
  const results = new Map<string, DeviceConfig | Error>();
  return (text: string): DeviceConfig | Error => {
    let result = results.get(text);
    if (!result) {
      if (results.size > 8) results.clear();
      try {
        result = parseConfig(text, board);
      } catch (e) {
        result = e instanceof Error ? e : new Error(String(e));
      }
      results.set(text, result);
    }
    return result;
  };
}

function bridgeText(status: LinkStatus, name: string): string {
  if (status.kind === 'unavailable') return status.reason;
  if (status.kind === 'off') return 'Offline. The board is not running: it needs 3.3 V on 3V3 and GND.';
  const at = `${status.addresses[0] ?? 'this machine'}, port ${status.port}`;
  if (status.clients > 0) return `Home Assistant is connected to "${name}" (${at}).`;
  return (
    `"${name}" is waiting for Home Assistant on ${at}.\n` +
    (status.discoverable ? 'It should appear under Settings → Devices & services by itself. If not: ' : '') +
    `Add integration → ESPHome, host ${status.addresses[0] ?? 'the address of this machine'}, port ${status.port}. No encryption key.`
  );
}

function createPanel(read: (text: string) => DeviceConfig | Error) {
  return function EsphomePanel({ part, update, serial, running }: PanelProps) {
    const logRef = useRef<HTMLPreElement>(null);
    useEffect(() => {
      const el = logRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, [serial.text]);

    const code: string = part.params.yaml ?? '';
    const parsed = useMemo(() => read(code), [code]);
    // The device that is running is the configuration it was started with.
    const live = useMemo(() => (running && part.params.yamlLive ? read(part.params.yamlLive) : null), [running, part.params.yamlLive]);
    const name = live && !(live instanceof Error) ? live.name : '';
    const status = useSyncExternalStore(subscribeLinkStatus, () => linkStatus(name));

    return (
      <div className="firmware">
        <div className="section-title">Configuration (ESPHome YAML)</div>
        <p className="muted">
          Simulated: gpio switches and binary sensors, adc sensors, gpio and ledc outputs with binary and monochromatic
          lights. Everything else in the file is skipped. No lambdas or automations.
        </p>
        <textarea
          className="code"
          spellCheck={false}
          value={code}
          onChange={(e) => update({ yaml: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              const el = e.currentTarget;
              const { selectionStart: s, selectionEnd: end, value } = el;
              update({ yaml: value.slice(0, s) + '  ' + value.slice(end) });
              requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
            }
          }}
        />
        {parsed instanceof Error ? (
          <pre className="status error">{parsed.message}</pre>
        ) : (
          <pre className="status">
            {[
              `${parsed.entities.length} entities: ${parsed.entities.map((e) => e.name).join(', ') || 'none'}.`,
              ...parsed.warnings.map((w) => `Skipped: ${w}`),
              ...(running && code !== part.params.yamlLive ? ['Edited. Stop and press Simulate again to restart the device with it.'] : []),
            ].join('\n')}
          </pre>
        )}

        <div className="section-title">Home Assistant</div>
        <pre className="status">
          {running ? bridgeText(status, name) : 'Press Simulate to boot the device and bring it online.'}
        </pre>

        <div className="section-title">Log</div>
        <pre className="serial" ref={logRef}>
          {serial.text || (running ? '' : 'The device log appears here while the simulation runs.')}
        </pre>
      </div>
    );
  };
}

export interface EsphomeFirmware {
  /** The processor side of the board when it runs ESPHome. */
  config: McuConfig;
  /** `yaml` is the configuration being edited, `yamlLive` the one the device was last started with. */
  defaults: { yaml: string; yamlLive: string };
  prepare(part: Part): Promise<Record<string, any> | null>;
  Panel: ComponentType<PanelProps>;
}

/**
 * ESPHome for one board. `sample` gives the pins of the configuration a new board starts with:
 * a switch, a button, an ADC sensor and a PWM light.
 */
export function esphomeFirmware(
  id: string,
  chip: { name: string } & BoardPins,
  electrical: Omit<McuConfig, 'loadFirmware' | 'createCore'>,
  sample: [led: number, button: number, adc: number, pwm: number],
): EsphomeFirmware {
  const read = cached({ gpio: chip.gpio, adc: chip.adc });
  const text = new TextDecoder();
  return {
    config: {
      ...electrical,
      firmwareParam: 'yamlLive',
      // The "firmware" is the YAML itself; it loads if it is a valid configuration for this board.
      loadFirmware(yaml) {
        const result = read(yaml);
        if (result instanceof Error) throw result;
        return new TextEncoder().encode(yaml);
      },
      createCore(program, serialOut) {
        const device = read(text.decode(program)) as DeviceConfig;
        const log = (line: string) => {
          for (const byte of new TextEncoder().encode(line + '\n')) serialOut(byte);
        };
        return new EsphomeCore(device, chip.name, log, linkFor(device.name));
      },
    },
    defaults: { yaml: example(`sim-${id}`, ...sample), yamlLive: '' },
    // Simulating always starts the device with the configuration as it is now; a mistake in it is shown.
    async prepare(part) {
      const yaml: string = part.params.yaml ?? '';
      const result = read(yaml);
      if (result instanceof Error) throw result;
      return yaml === part.params.yamlLive ? null : { yamlLive: yaml };
    },
    Panel: createPanel(read),
  };
}
