/**
 * The ESP32 family: C3, C6, H2 and S3.
 *
 * All four run on the same emulated processor (see core.ts). A sketch is compiled against this
 * project's own runtime, so it cannot tell which processor is underneath; what makes a chip here
 * is its GPIO numbers, ADC pins, clock speed and supply current, listed in
 * server/esp32c3/chips.json. The compile server reads the same file, so the symbol and the
 * firmware always agree on the pins.
 */
import chips from '../../../server/esp32c3/chips.json';
import type { ComponentDefinition, PinDef } from '../../core/component';
import type { Part } from '../../core/types';
import { esphomeFirmware } from '../esphome';
import { ChipSymbol, Label } from '../kit';
import { prepareFirmware } from '../mcu/compile';
import { McuDevice, mcuLimits, type McuConfig, type McuView } from '../mcu/device';
import { createFirmwarePanel } from '../mcu/FirmwarePanel';
import { parseHex } from '../mcu/hex';
import { Esp32Core, FLASH_BASE, FLASH_SIZE } from './core';

type ChipId = keyof typeof chips;

const loadFirmware = (text: string) => parseHex(text, FLASH_SIZE, FLASH_BASE);

const blink = (name: string, led: number) => `// GPIO ${led} is the on-board LED pin on most ${name} boards.
void setup() {
  pinMode(${led}, OUTPUT);
  Serial.begin(115200);
}

void loop() {
  digitalWrite(${led}, HIGH);
  delay(500);
  digitalWrite(${led}, LOW);
  delay(500);
  Serial.println(millis());
}
`;

/** What the real chip is known for, and what of that is simulated. */
const ABOUT: Record<ChipId, string> = {
  esp32c3: '32-bit RISC-V at 160 MHz, 3.3 V. Emulated CPU with GPIO, ADC, PWM and serial; no Wi-Fi or Bluetooth.',
  esp32c6:
    '32-bit RISC-V at 160 MHz, 3.3 V. Simulated with its own pinout and seven ADC pins: GPIO, ADC, PWM and serial; no Wi-Fi 6, Bluetooth, Thread or Zigbee.',
  esp32h2:
    '32-bit RISC-V at 96 MHz, 3.3 V. Simulated with its own pinout and five ADC pins: GPIO, ADC, PWM and serial; no Bluetooth, Thread or Zigbee.',
  esp32s3:
    '240 MHz, 3.3 V. Simulated with its own pinout and ADC pins: GPIO, ADC, PWM and serial. Sketches run on the same emulated processor as the other ESP32 chips, as one core; no Wi-Fi, Bluetooth or USB.',
};

const PITCH = 20;

/**
 * Chips that can be configured with ESPHome instead of a sketch, with the pins of the starting
 * configuration: LED, button, ADC, PWM. The H2 has no Wi-Fi, so ESPHome's Home Assistant API does
 * not run on it.
 */
const ESPHOME: Partial<Record<ChipId, [number, number, number, number]>> = {
  esp32c3: [8, 10, 0, 5],
  esp32c6: [8, 10, 0, 5],
  esp32s3: [48, 0, 4, 5],
};
const ARDUINO = 'Arduino';
const ESPHOME_NAME = 'ESPHome';

/** The board as a part: its pins, outline and electrical data, whatever firmware runs on it. */
function esp32Board(id: ChipId) {
  const chip = chips[id];
  // A pin's slot in the emulator is its position in the chip's GPIO list; the runtime uses the same table.
  const slot = (gpio: number) => chip.gpio.indexOf(gpio);
  const adcIndex = (gpio: number) => chip.adc.indexOf(gpio);
  const label = (n: number) =>
    `IO${n}${adcIndex(n) >= 0 ? ` A${adcIndex(n)}` : n === chip.rx ? ' RX' : n === chip.tx ? ' TX' : ''}`;

  const left = chip.gpio.slice(0, chip.left);
  const right = chip.gpio.slice(chip.left);
  // Left column: 3V3, a gap, EN, a gap, the pins, then GND on the last row. Right column: pins from the top.
  const gndRow = Math.max(left.length + 4, right.length - 1) + 1;
  const top = 10 - (gndRow * PITCH) / 2;
  const bottom = top + gndRow * PITCH;

  const electrical: Omit<McuConfig, 'loadFirmware' | 'createCore'> = {
    io: chip.gpio.map((n) => ({ id: `IO${n}`, index: slot(n), adc: adcIndex(n) >= 0 ? slot(n) : undefined })),
    vcc: '3V3',
    gnd: 'GND',
    reset: 'EN',
    minVcc: 2.7,
    maxVcc: 3.6,
    maxPinAmps: 0.04, // ESP32-C3 datasheet: source current of a pin at the strongest drive setting
    rOut: 30,
    rPull: 45_000,
    supply: { amps: chip.amps, volts: 3.3 }, // CPU running, radio off
  };
  const pins: PinDef[] = [
    { id: '3V3', label: '3V3', x: -80, y: top },
    { id: 'EN', label: 'EN', x: -80, y: top + 2 * PITCH },
    ...left.map((n, i) => ({ id: `IO${n}`, label: label(n), x: -80, y: top + (4 + i) * PITCH })),
    { id: 'GND', label: 'GND', x: -80, y: bottom },
    ...right.map((n, i) => ({ id: `IO${n}`, label: label(n), x: 80, y: top + i * PITCH })),
  ];
  return { chip, electrical, pins, box: { x: -60, y: top - 40, w: 120, h: bottom - top + 80 }, bottom };
}

function esp32(id: ChipId): ComponentDefinition {
  const { chip, electrical, pins, box, bottom } = esp32Board(id);
  const config: McuConfig = {
    ...electrical,
    loadFirmware,
    createCore: (program, serialOut) => new Esp32Core(program, serialOut, chip.clockHz),
  };

  const sample = ESPHOME[id];
  const esphome = sample ? esphomeFirmware(id, chip, electrical, sample) : null;
  const runsEsphome = (part: Part) => !!esphome && part.params.framework === ESPHOME_NAME;
  const ArduinoPanel = createFirmwarePanel({
    chip: id,
    flashBytes: FLASH_SIZE,
    loadFirmware,
    note: 'Runs on 3.3 V. Supports the core Arduino functions and Serial; no Wi-Fi, Bluetooth, interrupts, String or libraries.',
  });
  const arduinoPrepare = prepareFirmware(id);
  const EsphomePanel = esphome?.Panel ?? ArduinoPanel;

  const def: ComponentDefinition = {
    type: id,
    name: chip.name,
    category: 'Microcontrollers',
    hint: ABOUT[id] + (esphome ? ' Firmware is an Arduino sketch or an ESPHome configuration.' : ''),
    prefix: 'U',
    pins,
    box,
    defaults: { ...(esphome && { framework: ARDUINO, ...esphome.defaults }), code: blink(chip.name, chip.led), hex: '' },
    params: esphome ? [{ key: 'framework', label: 'Firmware', kind: 'select', options: [ARDUINO, ESPHOME_NAME] }] : [],
    valueLabel: (part) => (runsEsphome(part) ? ESPHOME_NAME : ''),
    Symbol: ({ part, live }) => {
      const status = runsEsphome(part)
        ? live && ((live as McuView).status === 'No firmware' ? 'Configuration not valid' : (live as McuView).status)
        : live
          ? (live as McuView).status
          : part.params.hex
            ? null
            : 'No firmware';
      return (
        <ChipSymbol def={def} part={part}>
          {(live || status) && (
            <Label x={0} y={bottom + 26} rot={part.rot} fill={status ? 'var(--warn)' : 'var(--ok)'} weight={600}>
              {status ?? 'Running'}
            </Label>
          )}
        </ChipSymbol>
      );
    },
    createDevice: (ctx) => new McuDevice(ctx, runsEsphome(ctx.part) ? esphome!.config : config),
    prepare: (part) => (runsEsphome(part) ? esphome!.prepare(part) : arduinoPrepare(part)),
    source: (part) => (runsEsphome(part) ? 'yaml' : 'code'),
    limits: mcuLimits(electrical),
    Panel: (props) => (runsEsphome(props.part) ? <EsphomePanel {...props} /> : <ArduinoPanel {...props} />),
  };
  return def;
}

export const esp32c3 = esp32('esp32c3');
export const esp32c6 = esp32('esp32c6');
export const esp32h2 = esp32('esp32h2');
export const esp32s3 = esp32('esp32s3');
