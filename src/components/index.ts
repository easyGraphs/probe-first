/**
 * Built-in component library. Third-party parts are added the same way:
 * import their ComponentDefinition and pass it to registerComponent().
 */
import type { ComponentType } from 'react';
import type { ComponentDefinition } from '../core/component';
import { registerComponent } from '../core/registry';
import {
  DhtIcon,
  EncoderIcon,
  LcdIcon,
  Opto4Icon,
  PirIcon,
  PixelIcon,
  RangerIcon,
  RegulatorIcon,
  RelayDpdtIcon,
  RelaySpdtIcon,
  RgbLedIcon,
  ServoIcon,
  SevenSeg4Icon,
  SevenSegIcon,
  StripIcon,
} from './icons';
import { atmega328p } from './atmega328p';
import { esp32c3, esp32c6, esp32h2, esp32s3 } from './esp32c3';
import { buzzer } from './buzzer';
import { diode, schottky } from './diode';
import { hc595 } from './hc595';
import { ir2104 } from './gatedriver';
import { l298 } from './motordriver';
import { button, toggle } from './inputs';
import { lcd1602 } from './lcd1602';
import { led, rgbLed } from './led';
import { motor } from './motor';
import { pir } from './pir';
import { dip4, encoder, joystick, keypad, spdt } from './controls';
import { dht22, hcsr04, ldr, ntc } from './sensors';
import { capacitor, inductor, potentiometer, resistor } from './passive';
import { ground, supply } from './power';
import { battery, solarPanel } from './sources';
import { tp4056 } from './charger';
import { regulator } from './regulator';
import { opto, tlp291x4 } from './optocoupler';
import { probe } from './probe';
import { relayDpdt, relaySpdt } from './relay';
import { servo } from './servo';
import { sevenSegment, sevenSegment4 } from './sevenseg';
import { ammeter, junction, netLabel } from './tools';
import { nmos, npn, pmos, pnp } from './transistors';
import { ws2812Pixel, ws2812Strip } from './ws2812';

export const builtins = [
  atmega328p,
  esp32c3,
  esp32c6,
  esp32h2,
  esp32s3,
  hc595,
  ir2104,
  l298,
  resistor,
  capacitor,
  inductor,
  potentiometer,
  button,
  toggle,
  spdt,
  dip4,
  encoder,
  keypad,
  joystick,
  ldr,
  ntc,
  pir,
  hcsr04,
  dht22,
  led,
  rgbLed,
  ws2812Pixel,
  ws2812Strip,
  opto,
  tlp291x4,
  sevenSegment,
  sevenSegment4,
  lcd1602,
  buzzer,
  motor,
  servo,
  relaySpdt,
  relayDpdt,
  diode,
  schottky,
  npn,
  pnp,
  nmos,
  pmos,
  supply,
  ground,
  battery,
  solarPanel,
  tp4056,
  regulator,
  probe,
  ammeter,
  netLabel,
  junction,
];

// Palette pictures for the parts that do not read well as a scaled-down symbol.
const icons: [ComponentDefinition, ComponentType][] = [
  [hcsr04, RangerIcon],
  [dht22, DhtIcon],
  [pir, PirIcon],
  [encoder, EncoderIcon],
  [rgbLed, RgbLedIcon],
  [ws2812Pixel, PixelIcon],
  [ws2812Strip, StripIcon],
  [sevenSegment, SevenSegIcon],
  [sevenSegment4, SevenSeg4Icon],
  [lcd1602, LcdIcon],
  [servo, ServoIcon],
  [relaySpdt, RelaySpdtIcon],
  [relayDpdt, RelayDpdtIcon],
  [tlp291x4, Opto4Icon],
  [regulator, RegulatorIcon],
];
for (const [def, Icon] of icons) def.Icon ??= Icon;

builtins.forEach(registerComponent);
