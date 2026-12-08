import type { ComponentDefinition } from '../../core/component';
import { ChipSymbol, Label } from '../kit';
import { prepareFirmware } from '../mcu/compile';
import { McuDevice, mcuLimits, type McuConfig, type McuView } from '../mcu/device';
import { createFirmwarePanel } from '../mcu/FirmwarePanel';
import { parseHex } from '../mcu/hex';
import { AvrCore } from './avr';

const PORTS = ['B', 'C', 'D'];

/** I/O pins in Arduino Uno numbering: D0-D7 = PD0-7, D8-D13 = PB0-5, A0-A5 = PC0-5. */
const IO = [
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
    id: `PD${i}`,
    port: 'D',
    bit: i,
    label: `D${i}${i === 0 ? ' RX' : i === 1 ? ' TX' : [3, 5, 6].includes(i) ? ' ~' : ''}`,
  })),
  ...[0, 1, 2, 3, 4, 5].map((i) => ({
    id: `PB${i}`,
    port: 'B',
    bit: i,
    label: `D${i + 8}${[1, 2, 3].includes(i) ? ' ~' : ''}`,
  })),
  ...[0, 1, 2, 3, 4, 5].map((i) => ({ id: `PC${i}`, port: 'C', bit: i, label: `A${i}` })),
];

const loadFirmware = (text: string) => parseHex(text, 0x8000);

const config: McuConfig = {
  io: IO.map((p) => ({
    id: p.id,
    index: PORTS.indexOf(p.port) * 8 + p.bit,
    adc: p.port === 'C' ? p.bit : undefined,
  })),
  vcc: 'VCC',
  gnd: 'GND',
  reset: 'RESET',
  minVcc: 2.7,
  maxVcc: 5.6,
  maxPinAmps: 0.04, // ATmega328P datasheet, absolute maximum DC current per I/O pin
  rOut: 25,
  rPull: 35_000,
  supply: { amps: 0.012, volts: 5 }, // active at 16 MHz
  loadFirmware,
  createCore: (program, serialOut) => new AvrCore(program, serialOut),
};

const LEFT_ROWS: [string, string, number][] = [
  ['VCC', 'VCC', 0],
  ['RESET', 'RESET̅', 2],
  ...IO.filter((p) => p.port === 'C').map((p, i) => [p.id, p.label, 5 + i] as [string, string, number]),
  ['GND', 'GND', 13],
];

export const DEFAULT_SKETCH = `void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(500);
  digitalWrite(13, LOW);
  delay(500);
}
`;

export const atmega328p: ComponentDefinition = {
  type: 'atmega328p',
  name: 'ATmega328P',
  category: 'Microcontrollers',
  hint: '8-bit AVR at 16 MHz, 5 V (the Arduino Uno chip). Runs real compiled firmware.',
  prefix: 'U',
  pins: [
    ...LEFT_ROWS.map(([id, label, row]) => ({ id, label, x: -80, y: -130 + row * 20 })),
    ...IO.filter((p) => p.port !== 'C').map((p, i) => ({ id: p.id, label: p.label, x: 80, y: -130 + i * 20 })),
  ],
  box: { x: -60, y: -170, w: 120, h: 340 },
  defaults: { code: DEFAULT_SKETCH, hex: '' },
  params: [],
  Symbol: ({ part, live }) => {
    const status = live ? (live as McuView).status : part.params.hex ? null : 'No firmware';
    return (
      <ChipSymbol def={atmega328p} part={part}>
        {(live || status) && (
          <Label x={0} y={156} rot={part.rot} fill={status ? 'var(--warn)' : 'var(--ok)'} weight={600}>
            {status ?? 'Running'}
          </Label>
        )}
      </ChipSymbol>
    );
  },
  createDevice: (ctx) => new McuDevice(ctx, config),
  prepare: prepareFirmware('atmega328p'),
  source: () => 'code',
  limits: mcuLimits(config),
  Panel: createFirmwarePanel({ chip: 'atmega328p', flashBytes: 32256, loadFirmware }),
};
