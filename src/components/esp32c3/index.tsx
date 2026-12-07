import type { ComponentDefinition } from '../../core/component';
import { ChipSymbol, Label } from '../kit';
import { prepareFirmware } from '../mcu/compile';
import { McuDevice, type McuConfig, type McuView } from '../mcu/device';
import { createFirmwarePanel } from '../mcu/FirmwarePanel';
import { parseHex } from '../mcu/hex';
import { Esp32C3Core, FLASH_BASE, FLASH_SIZE } from './core';

const loadFirmware = (text: string) => parseHex(text, FLASH_SIZE, FLASH_BASE);

/** GPIO numbers broken out on the chip symbol. 0-4 are also ADC channels 0-4. */
const LEFT = [0, 1, 2, 3, 4];
const RIGHT = [5, 6, 7, 8, 9, 10, 18, 19, 20, 21];
const gpioLabel = (n: number) => `IO${n}${n <= 4 ? ` A${n}` : n === 20 ? ' RX' : n === 21 ? ' TX' : ''}`;

const config: McuConfig = {
  io: [...LEFT, ...RIGHT].map((n) => ({ id: `IO${n}`, index: n, adc: n <= 4 ? n : undefined })),
  vcc: '3V3',
  gnd: 'GND',
  reset: 'EN',
  minVcc: 2.7,
  maxVcc: 3.6,
  rOut: 30,
  rPull: 45_000,
  supply: { amps: 0.028, volts: 3.3 }, // CPU at 160 MHz, radio off
  loadFirmware,
  createCore: (program, serialOut) => new Esp32C3Core(program, serialOut),
};

export const ESP32C3_SKETCH = `// GPIO 8 is the on-board LED pin on most ESP32-C3 boards.
void setup() {
  pinMode(8, OUTPUT);
  Serial.begin(115200);
}

void loop() {
  digitalWrite(8, HIGH);
  delay(500);
  digitalWrite(8, LOW);
  delay(500);
  Serial.println(millis());
}
`;

export const esp32c3: ComponentDefinition = {
  type: 'esp32c3',
  name: 'ESP32-C3',
  category: 'Microcontrollers',
  hint: '32-bit RISC-V at 160 MHz, 3.3 V. Emulated CPU with GPIO, ADC, PWM and serial; no Wi-Fi or Bluetooth.',
  prefix: 'U',
  pins: [
    { id: '3V3', label: '3V3', x: -80, y: -90 },
    { id: 'EN', label: 'EN', x: -80, y: -50 },
    ...LEFT.map((n, i) => ({ id: `IO${n}`, label: gpioLabel(n), x: -80, y: -10 + i * 20 })),
    { id: 'GND', label: 'GND', x: -80, y: 110 },
    ...RIGHT.map((n, i) => ({ id: `IO${n}`, label: gpioLabel(n), x: 80, y: -90 + i * 20 })),
  ],
  box: { x: -60, y: -130, w: 120, h: 280 },
  defaults: { code: ESP32C3_SKETCH, hex: '' },
  params: [],
  Symbol: ({ part, live }) => {
    const status = live ? (live as McuView).status : part.params.hex ? null : 'No firmware';
    return (
      <ChipSymbol def={esp32c3} part={part}>
        {(live || status) && (
          <Label x={0} y={136} rot={part.rot} fill={status ? 'var(--warn)' : 'var(--ok)'} weight={600}>
            {status ?? 'Running'}
          </Label>
        )}
      </ChipSymbol>
    );
  },
  createDevice: (ctx) => new McuDevice(ctx, config),
  prepare: prepareFirmware('esp32c3'),
  Panel: createFirmwarePanel({
    chip: 'esp32c3',
    flashBytes: FLASH_SIZE,
    loadFirmware,
    note: 'Runs on 3.3 V. Supports the core Arduino functions and Serial; no Wi-Fi, Bluetooth, interrupts, String or libraries.',
  }),
};
