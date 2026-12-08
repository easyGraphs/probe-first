import { describe, expect, it } from 'vitest';
import { parseConfig } from './config';

const board = { gpio: [0, 1, 2, 3, 4, 5, 8, 9, 18], adc: [0, 1, 2, 3, 4] };
const read = (yaml: string) => parseConfig(yaml, board);

describe('ESPHome configuration', () => {
  it('reads the simulated components and skips the rest with a warning', () => {
    const config = read(`
substitutions:
  led_pin: GPIO8
esphome:
  name: porch
  friendly_name: Porch
wifi:
  ssid: !secret wifi_ssid
api:
  encryption:
    key: abc
i2c:
  sda: 4
switch:
  - platform: gpio
    name: "Porch LED"
    pin: \${led_pin}
  - platform: template
    name: Virtual
binary_sensor:
  - platform: gpio
    name: Door
    device_class: door
    pin: { number: 9, mode: { input: true, pullup: true }, inverted: true }
sensor:
  - platform: adc
    name: Battery
    pin: GPIO3
    update_interval: 500ms
    unit_of_measurement: "%"
    accuracy_decimals: 0
    filters:
      - multiply: 2
      - offset: 1
      - median
output:
  - platform: ledc
    id: pwm
    pin: GPIO5
    frequency: 2kHz
    inverted: true
light:
  - platform: monochromatic
    name: Lamp
    output: pwm
`);
    expect(config.name).toBe('porch');
    expect(config.friendlyName).toBe('Porch');
    expect(config.entities).toEqual([
      { type: 'switch', id: 'porch_led', name: 'Porch LED', slot: 6, inverted: false },
      { type: 'binary_sensor', id: 'door', name: 'Door', slot: 7, inverted: true, pull: 'up', deviceClass: 'door' },
      { type: 'sensor', id: 'battery', name: 'Battery', slot: 3, inverted: false, interval: 0.5, multiply: 2, offset: 1, unit: '%', decimals: 0, deviceClass: 'voltage' },
      { type: 'light', id: 'lamp', name: 'Lamp', slot: 5, inverted: true, dimmable: true, frequency: 2000, gamma: 2.8 },
    ]);
    expect(config.warnings.join('\n')).toMatch(/switch: platform "template".*Virtual/);
    expect(config.warnings.join('\n')).toMatch(/filter "median"/);
    expect(config.warnings.join('\n')).toMatch(/"i2c:" is not simulated/);
    expect(config.warnings.join('\n')).toMatch(/without a key/);
    expect(config.warnings).toHaveLength(4);
  });

  it.each([
    ['switch:\n  - platform: gpio\n    name: A\n    pin: GPIO7', /no GPIO7/],
    ['sensor:\n  - platform: adc\n    name: A\n    pin: GPIO8', /cannot measure/],
    ['switch:\n  - platform: gpio\n    pin: GPIO8', /name is required/],
    ['switch:\n  - platform: gpio\n    name: A b\n    pin: 8\n  - platform: gpio\n    name: a-b\n    pin: 9', /Names must differ/],
    ['light:\n  - platform: monochromatic\n    name: L\n    output: nope', /not defined/],
    ['output:\n  - platform: gpio\n    id: o\n    pin: 5\nlight:\n  - platform: monochromatic\n    name: L\n    output: o', /needs a ledc output/],
    ['sensor:\n  - platform: adc\n    name: A\n    pin: 0\n    update_interval: soon', /not a time/],
  ])('refuses a mistake in a simulated component: %#', (yaml, message) => {
    expect(() => read(`esphome:\n  name: x\n${yaml}`)).toThrow(message);
  });

  it('needs valid YAML and a device name', () => {
    expect(() => read('esphome:\n  name: [')).toThrow(/YAML, line/);
    expect(() => read('switch: []')).toThrow(/name/);
    expect(() => read('esphome:\n  name: Has Space')).toThrow(/name/);
    expect(() => read('')).toThrow(/empty/);
  });
});
