import { normalizeDesign } from './core/design';
import { getComponent } from './core/registry';
import type { Design, Part, Wire } from './core/types';
import firmware from './examples-firmware.json';

export interface Example {
  id: string;
  name: string;
  description: string;
  sketch: string;
  /** Chip the sketch is compiled for. Defaults to the ATmega328P. */
  chip?: string;
  build(hex: string, sketch: string): Design;
}

let wireCount = 0;
const part = (id: string, type: string, x: number, y: number, params: Record<string, any> = {}, rot = 0): Part => ({
  id,
  type,
  x,
  y,
  rot: rot as Part['rot'],
  params,
});
const wire = (a: string, b: string, pts: [number, number][] = []): Wire => {
  const [ap, an] = a.split('.');
  const [bp, bn] = b.split('.');
  return { id: `w${++wireCount}`, a: { part: ap, pin: an }, b: { part: bp, pin: bn }, pts: pts.map(([x, y]) => ({ x, y })) };
};

/** MCU at (400, 300) with its supply and ground symbols; left pins at x=320, right pins at x=480. */
const mcuBase = (hex: string, code: string) => ({
  parts: [
    part('U1', 'atmega328p', 400, 300, { code, hex }),
    part('V1', 'vcc', 280, 150),
    part('G1', 'gnd', 280, 450),
  ],
  wires: [wire('V1.p', 'U1.VCC', [[280, 170]]), wire('U1.GND', 'G1.p', [[280, 430]])],
});

const BLINK = `// Blink: the classic first program.
void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(500);
  digitalWrite(13, LOW);
  delay(500);
}
`;

const FADE = `// The potentiometer sets the brightness of the LED.
// A0 reads the wiper voltage; pin 6 outputs PWM.
// A probe on the RC filter shows the PWM smoothed into a voltage.
void setup() {
  pinMode(6, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int reading = analogRead(A0);
  analogWrite(6, reading / 4);
  Serial.print("A0 = ");
  Serial.println(reading);
  delay(100);
}
`;

const BUTTON = `// Press the button to toggle the LED.
// The input uses the chip's internal pull-up, so pressed reads LOW.
const int BUTTON = 2;
const int LED = 9;
bool on = false;
bool wasPressed = false;

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(LED, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  bool pressed = digitalRead(BUTTON) == LOW;
  if (pressed && !wasPressed) {
    on = !on;
    digitalWrite(LED, on);
    Serial.println(on ? "LED on" : "LED off");
  }
  wasPressed = pressed;
  delay(10);
}
`;

const SHIFT = `// Drives eight LEDs from three pins through a 74HC595 shift register.
const int DATA = 2;   // SER
const int CLOCK = 3;  // SRCLK
const int LATCH = 4;  // RCLK

void show(byte pattern) {
  digitalWrite(LATCH, LOW);
  shiftOut(DATA, CLOCK, MSBFIRST, pattern);
  digitalWrite(LATCH, HIGH);
}

void setup() {
  pinMode(DATA, OUTPUT);
  pinMode(CLOCK, OUTPUT);
  pinMode(LATCH, OUTPUT);
}

void loop() {
  for (int i = 0; i < 8; i++) { show(1 << i); delay(80); }
  for (int i = 6; i > 0; i--) { show(1 << i); delay(80); }
}
`;

export const EXAMPLES: Example[] = [
  {
    id: 'blink',
    name: 'Blink',
    description: 'An LED on pin 13.',
    sketch: BLINK,
    build(hex, code) {
      const base = mcuBase(hex, code);
      return {
        parts: [
          ...base.parts,
          part('R1', 'resistor', 560, 430, { r: 220 }),
          part('D1', 'led', 640, 430, { color: 'red' }),
          part('G2', 'gnd', 700, 450),
          part('TP1', 'probe', 510, 430, { label: 'D13', color: 0 }),
        ],
        wires: [
          ...base.wires,
          wire('U1.PB5', 'R1.a'),
          wire('R1.b', 'D1.a'),
          wire('D1.k', 'G2.p', [[700, 430]]),
          wire('TP1.p', 'R1.a'),
        ],
      };
    },
  },
  {
    id: 'button',
    name: 'Button toggle',
    description: 'A push button toggles an LED; uses the internal pull-up.',
    sketch: BUTTON,
    build(hex, code) {
      const base = mcuBase(hex, code);
      return {
        parts: [
          ...base.parts,
          part('SW1', 'button', 580, 210),
          part('G2', 'gnd', 640, 230),
          part('R1', 'resistor', 560, 350, { r: 330 }),
          part('D1', 'led', 640, 350, { color: 'green' }),
          part('G3', 'gnd', 700, 370),
        ],
        wires: [
          ...base.wires,
          wire('U1.PD2', 'SW1.a'),
          wire('SW1.b', 'G2.p', [[640, 210]]),
          wire('U1.PB1', 'R1.a'),
          wire('R1.b', 'D1.a'),
          wire('D1.k', 'G3.p', [[700, 350]]),
        ],
      };
    },
  },
  {
    id: 'fade',
    name: 'Analog: pot, PWM and RC filter',
    description: 'ADC input sets a PWM duty cycle; an RC filter turns it back into a voltage.',
    sketch: FADE,
    build(hex, code) {
      const base = mcuBase(hex, code);
      return {
        parts: [
          ...base.parts,
          part('RV1', 'pot', 180, 270, { r: 10000, pos: 0.35 }, 1),
          part('V2', 'vcc', 180, 220),
          part('G2', 'gnd', 180, 320),
          part('R1', 'resistor', 560, 290, { r: 220 }),
          part('D1', 'led', 640, 290, { color: 'blue' }),
          part('G3', 'gnd', 700, 310),
          part('J1', 'junction', 510, 290),
          part('R2', 'resistor', 560, 190, { r: 10000 }),
          part('C1', 'capacitor', 670, 220, { c: 1e-6 }, 1),
          part('G4', 'gnd', 670, 250),
          part('TP1', 'probe', 510, 190, { label: 'PWM', color: 0 }),
          part('TP2', 'probe', 670, 190, { label: 'filtered', color: 1 }),
        ],
        wires: [
          ...base.wires,
          wire('V2.p', 'RV1.a'),
          wire('RV1.b', 'G2.p'),
          wire('RV1.w', 'U1.PC0'),
          wire('U1.PD6', 'J1.p'),
          wire('J1.p', 'R1.a'),
          wire('R1.b', 'D1.a'),
          wire('D1.k', 'G3.p', [[700, 290]]),
          wire('J1.p', 'TP1.p'),
          wire('TP1.p', 'R2.a'),
          wire('R2.b', 'TP2.p'),
          wire('TP2.p', 'C1.a'),
          wire('C1.b', 'G4.p'),
        ],
      };
    },
  },
  {
    id: 'shift',
    name: 'Shift register chaser',
    description: 'Eight LEDs driven through a 74HC595.',
    sketch: SHIFT,
    build(hex, code) {
      const base = mcuBase(hex, code);
      const outs = ['QA', 'QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH'];
      const parts: Part[] = [
        ...base.parts,
        part('U2', 'hc595', 660, 280),
        part('V2', 'vcc', 560, 150),
        part('J1', 'junction', 560, 210),
        part('G2', 'gnd', 580, 390),
        part('J2', 'junction', 580, 370),
        part('G3', 'gnd', 960, 440),
      ];
      const wires: Wire[] = [
        ...base.wires,
        wire('V2.p', 'J1.p'),
        wire('J1.p', 'U2.VCC'),
        wire('J1.p', 'U2.SRCLR', [[560, 310]]),
        wire('U1.PD2', 'U2.SER', [[540, 210], [540, 230]]),
        wire('U1.PD3', 'U2.SRCLK', [[520, 230], [520, 250]]),
        wire('U1.PD4', 'U2.RCLK', [[500, 250], [500, 270]]),
        wire('U2.OE', 'J2.p', [[580, 290]]),
        wire('U2.GND', 'J2.p'),
        wire('J2.p', 'G2.p'),
      ];
      outs.forEach((q, i) => {
        // Fan the tightly spaced chip outputs out to rows 40 px apart, each in its own channel.
        const y = 140 + i * 40;
        const channel = 740 + 10 * (i < 4 ? i : 7 - i);
        parts.push(part(`R${i + 1}`, 'resistor', 830, y, { r: 330 }));
        parts.push(part(`D${i + 1}`, 'led', 900, y, { color: ['red', 'yellow', 'green', 'blue'][i % 4] }));
        wires.push(wire(`U2.${q}`, `R${i + 1}.a`, [[channel, y]]));
        wires.push(wire(`R${i + 1}.b`, `D${i + 1}.a`));
        wires.push(wire(`D${i + 1}.k`, 'G3.p', [[960, y]]));
      });
      return { parts, wires };
    },
  },
];

const ESP32 = `// ESP32-C3 at 3.3 V.
// The pot on GPIO 2 sets the brightness of the LED on GPIO 5 (PWM).
// The LED on GPIO 8 lights while the button on GPIO 9 is held.
const int POT = 2;
const int FADE_LED = 5;
const int LED = 8;
const int BUTTON = 9;

void setup() {
  pinMode(LED, OUTPUT);
  pinMode(BUTTON, INPUT_PULLUP);
  Serial.begin(115200);
  Serial.println("ESP32-C3 ready");
}

void loop() {
  int reading = analogRead(POT);          // 0..4095
  analogWrite(FADE_LED, reading / 16);    // 0..255
  digitalWrite(LED, digitalRead(BUTTON) == LOW);
  report(reading);
  delay(50);
}

void report(int reading) {
  static unsigned long last = 0;
  if (millis() - last < 500) return;
  last = millis();
  Serial.print("pot = ");
  Serial.print(reading * 3.3 / 4095);
  Serial.println(" V");
}
`;

EXAMPLES.push({
  id: 'esp32c3',
  name: 'ESP32-C3: pot, PWM and button',
  description: 'A 3.3 V RISC-V chip reading a pot and a button, driving two LEDs.',
  sketch: ESP32,
  chip: 'esp32c3',
  build(hex, code) {
    // Chip at (400, 300): left pins at x=320, right pins at x=480.
    return {
      parts: [
        part('U1', 'esp32c3', 400, 300, { code, hex }),
        part('V1', 'vcc', 280, 170, { v: 3.3 }),
        part('G1', 'gnd', 280, 430),
        part('RV1', 'pot', 180, 330, { r: 10000, pos: 0.6 }, 1),
        part('V2', 'vcc', 180, 280, { v: 3.3 }),
        part('G2', 'gnd', 180, 380),
        part('TP1', 'probe', 530, 210, { label: 'PWM', color: 0 }),
        part('R1', 'resistor', 600, 210, { r: 100 }),
        part('D1', 'led', 670, 210, { color: 'blue' }),
        part('R2', 'resistor', 600, 270, { r: 150 }),
        part('D2', 'led', 670, 270, { color: 'green' }),
        part('J1', 'junction', 730, 270),
        part('G3', 'gnd', 730, 290),
        part('SW1', 'button', 600, 340),
        part('G4', 'gnd', 660, 360),
      ],
      wires: [
        wire('V1.p', 'U1.3V3', [[280, 210]]),
        wire('U1.GND', 'G1.p', [[280, 410]]),
        wire('V2.p', 'RV1.a'),
        wire('RV1.b', 'G2.p'),
        wire('RV1.w', 'U1.IO2'),
        wire('U1.IO5', 'TP1.p'),
        wire('TP1.p', 'R1.a'),
        wire('R1.b', 'D1.a'),
        wire('D1.k', 'J1.p', [[730, 210]]),
        wire('U1.IO8', 'R2.a'),
        wire('R2.b', 'D2.a'),
        wire('D2.k', 'J1.p'),
        wire('J1.p', 'G3.p'),
        wire('U1.IO9', 'SW1.a', [[540, 290], [540, 340]]),
        wire('SW1.b', 'G4.p', [[660, 340]]),
      ],
    };
  },
});

/**
 * The same circuit on each of the other ESP32 chips, on pins of that chip: a pot on an ADC pin,
 * a PWM-dimmed LED, and an LED that follows a button.
 */
function esp32Example(type: string, name: string, pins: { pot: number; fade: number; led: number; button: number }): Example {
  const sketch = `// ${name} at 3.3 V.
// The pot on GPIO ${pins.pot} sets the brightness of the LED on GPIO ${pins.fade} (PWM).
// The LED on GPIO ${pins.led} lights while the button on GPIO ${pins.button} is held.
const int POT = ${pins.pot};
const int FADE_LED = ${pins.fade};
const int LED = ${pins.led};
const int BUTTON = ${pins.button};

void setup() {
  pinMode(LED, OUTPUT);
  pinMode(BUTTON, INPUT_PULLUP);
  Serial.begin(115200);
  Serial.println("${name} ready");
}

void loop() {
  int reading = analogRead(POT);          // 0..4095
  analogWrite(FADE_LED, reading / 16);    // 0..255
  digitalWrite(LED, digitalRead(BUTTON) == LOW);
  report(reading);
  delay(50);
}

void report(int reading) {
  static unsigned long last = 0;
  if (millis() - last < 500) return;
  last = millis();
  Serial.print("pot = ");
  Serial.print(reading * 3.3 / 4095);
  Serial.println(" V");
}
`;
  return {
    id: type,
    name: `${name}: pot, PWM and button`,
    description: `The ${name} pinout: a pot on an ADC pin, a dimmed LED, and an LED that follows a button.`,
    sketch,
    chip: type,
    build(hex, code) {
      // Chip at (400, 300): left pins at x=320, right pins at x=480, rows as the chip defines them.
      const y = (pin: string) => 300 + getComponent(type)!.pins.find((p) => p.id === pin)!.y;
      const pot = y(`IO${pins.pot}`);
      const fade = y(`IO${pins.fade}`);
      const led = y(`IO${pins.led}`);
      const button = y(`IO${pins.button}`);
      return {
        parts: [
          part('U1', type, 400, 300, { code, hex }),
          part('V1', 'vcc', 280, y('3V3') - 40, { v: 3.3 }),
          part('G1', 'gnd', 280, y('GND') + 20),
          part('RV1', 'pot', 180, pot, { r: 10000, pos: 0.6 }, 1),
          part('V2', 'vcc', 180, pot - 50, { v: 3.3 }),
          part('G2', 'gnd', 180, pot + 50),
          part('TP1', 'probe', 530, fade, { label: 'PWM', color: 0 }),
          part('R1', 'resistor', 600, fade, { r: 100 }),
          part('D1', 'led', 670, fade, { color: 'blue' }),
          part('G3', 'gnd', 730, fade + 20),
          part('R2', 'resistor', 600, led, { r: 150 }),
          part('D2', 'led', 670, led, { color: 'green' }),
          part('G4', 'gnd', 730, led + 20),
          part('SW1', 'button', 600, button),
          part('G5', 'gnd', 660, button + 20),
        ],
        wires: [
          wire('V1.p', 'U1.3V3', [[280, y('3V3')]]),
          wire('U1.GND', 'G1.p', [[280, y('GND')]]),
          wire('V2.p', 'RV1.a'),
          wire('RV1.b', 'G2.p'),
          wire('RV1.w', `U1.IO${pins.pot}`),
          wire(`U1.IO${pins.fade}`, 'TP1.p'),
          wire('TP1.p', 'R1.a'),
          wire('R1.b', 'D1.a'),
          wire('D1.k', 'G3.p', [[730, fade]]),
          wire(`U1.IO${pins.led}`, 'R2.a'),
          wire('R2.b', 'D2.a'),
          wire('D2.k', 'G4.p', [[730, led]]),
          wire(`U1.IO${pins.button}`, 'SW1.a'),
          wire('SW1.b', 'G5.p', [[660, button]]),
        ],
      };
    },
  };
}

EXAMPLES.push(
  esp32Example('esp32c6', 'ESP32-C6', { pot: 6, fade: 15, led: 23, button: 20 }),
  esp32Example('esp32h2', 'ESP32-H2', { pot: 5, fade: 12, led: 27, button: 22 }),
  esp32Example('esp32s3', 'ESP32-S3', { pot: 4, fade: 38, led: 48, button: 45 }),
);

// The same circuit again, on a board configured with ESPHome YAML: nothing to compile, so no sketch.
{
  const type = 'esp32c3';
  const circuit = esp32Example(type, 'ESPHome', { pot: 0, fade: 5, led: 8, button: 10 });
  EXAMPLES.push({
    id: 'esphome',
    name: 'ESPHome device for Home Assistant',
    description:
      'An ESP32-C3 configured with ESPHome YAML: a switch, a dimmable light, a button and a voltage sensor. Run the editor on your own machine and Home Assistant finds it as a real ESPHome device.',
    sketch: '',
    build() {
      const { code, yaml } = getComponent(type)!.defaults;
      const design = circuit.build('', code);
      Object.assign(design.parts.find((p) => p.id === 'U1')!.params, { framework: 'ESPHome', yaml, yamlLive: yaml });
      return design;
    },
  });
}

EXAMPLES.push({
  id: 'relay',
  name: 'Relay with a flyback diode',
  description: 'Pin 13 switches a relay through a transistor; the relay switches two lamps on a separate 12 V supply.',
  sketch: `// Pin 13 cannot power a relay coil (70 mA), so Q1 switches it.
// D1 across the coil absorbs the voltage spike when the coil turns off.
// Delete D1 and put a probe on Q1's collector to see why it is there.
void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(1000);
  digitalWrite(13, LOW);
  delay(1000);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('R1', 'resistor', 560, 430, { r: 1000 }),
        part('Q1', 'npn', 650, 430),
        part('G2', 'gnd', 660, 480),
        part('K1', 'relay', 720, 330, { v: 5, r: 70 }),
        part('D1', 'diode', 630, 330, { kind: 'rectifier', vz: 5.1 }, 3),
        part('A1', 'ammeter', 680, 280, {}, 1),
        part('V2', 'vcc', 680, 250),
        part('V3', 'vcc', 860, 310, { v: 12 }),
        part('R2', 'resistor', 830, 230, { r: 1000 }),
        part('D2', 'led', 900, 230, { color: 'green' }),
        part('G3', 'gnd', 940, 250),
        part('R3', 'resistor', 830, 410, { r: 1000 }),
        part('D3', 'led', 900, 410, { color: 'red' }),
        part('G4', 'gnd', 940, 430),
      ],
      wires: [
        ...base.wires,
        wire('U1.PB5', 'R1.a'),
        wire('R1.b', 'Q1.B'),
        wire('Q1.E', 'G2.p'),
        wire('Q1.C', 'K1.A2', [[660, 350]]),
        wire('D1.a', 'K1.A2'),
        wire('D1.k', 'K1.A1'),
        wire('V2.p', 'A1.a'),
        wire('A1.b', 'K1.A1'),
        wire('V3.p', 'K1.COM', [[860, 330]]),
        wire('K1.NO', 'R2.a', [[780, 310], [780, 230]]),
        wire('R2.b', 'D2.a'),
        wire('D2.k', 'G3.p', [[940, 230]]),
        wire('K1.NC', 'R3.a', [[780, 350], [780, 410]]),
        wire('R3.b', 'D3.a'),
        wire('D3.k', 'G4.p', [[940, 410]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'servo',
  name: 'Servo sweep with beeps',
  description: 'A servo stepping through its range and a buzzer beeping at each stop. The servo gets its 5 V through a net label.',
  sketch: `// The servo steps from 0 to 180 degrees; the buzzer plays a higher note
// at each stop. Turn your sound on.
#include <Servo.h>

Servo arm;

void setup() {
  arm.attach(9);
}

void loop() {
  for (int angle = 0; angle <= 180; angle += 45) {
    arm.write(angle);
    tone(11, 440 + angle * 4, 80);
    delay(700);
  }
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('N1', 'netlabel', 240, 150, { name: '5V' }, 2),
        part('SV1', 'servo', 640, 330),
        part('N2', 'netlabel', 570, 330, { name: '5V' }, 2),
        part('G2', 'gnd', 520, 310),
        part('BZ1', 'buzzer', 560, 390, { kind: 'passive', sound: 'on' }),
        part('G3', 'gnd', 600, 410),
      ],
      wires: [
        ...base.wires,
        wire('V1.p', 'N1.p'),
        wire('SV1.GND', 'G2.p'),
        wire('N2.p', 'SV1.V+'),
        wire('U1.PB1', 'SV1.SIG'),
        wire('U1.PB3', 'BZ1.a'),
        wire('BZ1.b', 'G3.p', [[600, 390]]),
      ],
    };
  },
});

const ledOn = (pin: string, y: number, color: string, r = 220) => ({
  parts: [part('R1', 'resistor', 560, y, { r }), part('D1', 'led', 640, y, { color }), part('G9', 'gnd', 700, y + 20)],
  wires: [wire(`U1.${pin}`, 'R1.a'), wire('R1.b', 'D1.a'), wire('D1.k', 'G9.p', [[700, y]])],
});

EXAMPLES.push({
  id: 'distance',
  name: 'Parking sensor',
  description: 'An HC-SR04 ultrasonic ranger: the closer the obstacle, the faster the beeps. Select the sensor and drag its distance slider.',
  sketch: `// Measures the distance with an HC-SR04 and beeps faster as it shrinks.
// Select the sensor and move its "Distance" slider. Turn your sound on.
const int TRIG = 2, ECHO = 3, BUZZER = 11;

void setup() {
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  unsigned long echo = pulseIn(ECHO, HIGH, 30000); // 0 when nothing comes back
  int cm = echo / 58;

  if (echo == 0) Serial.println("out of range");
  else {
    Serial.print(cm);
    Serial.println(" cm");
  }

  if (echo != 0 && cm < 100) {
    tone(BUZZER, 1500, 40);
    delay(60 + cm * 4);
  } else {
    delay(250);
  }
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('US1', 'hcsr04', 640, 220, { distance: 50 }),
        part('V2', 'vcc', 570, 160),
        part('G2', 'gnd', 570, 280),
        part('BZ1', 'buzzer', 560, 390, { kind: 'passive', sound: 'on' }),
        part('G3', 'gnd', 600, 410),
      ],
      wires: [
        ...base.wires,
        wire('US1.VCC', 'V2.p', [[570, 190]]),
        wire('US1.GND', 'G2.p', [[570, 250]]),
        wire('U1.PD2', 'US1.TRIG'),
        wire('U1.PD3', 'US1.ECHO'),
        wire('U1.PB3', 'BZ1.a'),
        wire('BZ1.b', 'G3.p', [[600, 390]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'dht',
  name: 'DHT22 temperature and humidity',
  description: 'Reads a DHT22 with the DHT library every two seconds and prints to the serial monitor; the LED warns above 60 % humidity. Select the sensor to change its sliders.',
  sketch: `// Reads temperature and humidity from a DHT22 every two seconds.
// Select the sensor to change what it measures; the LED lights above 60 %.
#include <DHT.h>

DHT dht(2, DHT22);

void setup() {
  Serial.begin(9600);
  pinMode(13, OUTPUT);
  dht.begin();
}

void loop() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (isnan(t) || isnan(h)) {
    Serial.println("no answer from the sensor");
  } else {
    Serial.print(t, 1);
    Serial.print(" C  ");
    Serial.print(h, 0);
    Serial.println(" %");
    digitalWrite(13, h > 60);
  }
  delay(2000);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    const light = ledOn('PB5', 430, 'blue');
    return {
      parts: [...base.parts, part('TH1', 'dht22', 600, 210, { temp: 23.5, humidity: 45 }), part('V2', 'vcc', 530, 150), part('G2', 'gnd', 530, 250), ...light.parts],
      wires: [...base.wires, wire('TH1.VCC', 'V2.p', [[530, 190]]), wire('TH1.GND', 'G2.p', [[530, 230]]), wire('U1.PD2', 'TH1.DATA'), ...light.wires],
    };
  },
});

EXAMPLES.push({
  id: 'keypad',
  name: 'Keypad',
  description: 'A 4×4 matrix keypad scanned row by row. Hold a key with the mouse: it is printed to the serial monitor and the LED lights while it is down.',
  sketch: `// Scans a 4x4 keypad: one row at a time is pulled low, and a pressed key
// passes that low level on to its column. Hold a key with the mouse.
const char KEYS[4][5] = {"123A", "456B", "789C", "*0#D"};
const int ROW = 2; // rows on pins 2-5
const int COL = 6; // columns on pins 6-9
char last = 0;

char scan() {
  char found = 0;
  for (int r = 0; r < 4; r++) {
    pinMode(ROW + r, OUTPUT);
    digitalWrite(ROW + r, LOW);
    for (int c = 0; c < 4; c++) {
      if (digitalRead(COL + c) == LOW) found = KEYS[r][c];
    }
    pinMode(ROW + r, INPUT);
  }
  return found;
}

void setup() {
  Serial.begin(9600);
  pinMode(13, OUTPUT);
  for (int c = 0; c < 4; c++) pinMode(COL + c, INPUT_PULLUP);
}

void loop() {
  char key = scan();
  if (key != 0 && key != last) {
    Serial.print("Key ");
    Serial.println(key);
  }
  digitalWrite(13, key != 0);
  last = key;
  delay(10);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    const light = ledOn('PB5', 430, 'green');
    const pins = ['PD2', 'PD3', 'PD4', 'PD5', 'PD6', 'PD7', 'PB0', 'PB1'];
    const lines = ['R1', 'R2', 'R3', 'R4', 'C1', 'C2', 'C3', 'C4'];
    return {
      parts: [...base.parts, part('KP1', 'keypad', 600, 280), ...light.parts],
      wires: [...base.wires, ...pins.map((pin, i) => wire(`U1.${pin}`, `KP1.${lines[i]}`)), ...light.wires],
    };
  },
});

EXAMPLES.push({
  id: 'encoder',
  name: 'Encoder dimmer',
  description: 'A rotary encoder sets the brightness of an LED in ten steps. Click the right or left side of the knob to turn it.',
  sketch: `// A rotary encoder as a dimmer. Click the right side of the knob to turn
// it clockwise (brighter), the left side for anticlockwise.
const int A = 2, B = 3, LED = 9;
int level = 3;
bool lastA = HIGH;

void setup() {
  pinMode(A, INPUT_PULLUP);
  pinMode(B, INPUT_PULLUP);
  Serial.begin(9600);
  analogWrite(LED, level * 25);
}

void loop() {
  bool a = digitalRead(A);
  if (lastA == HIGH && a == LOW) {
    // A closes first when turning clockwise, so B is still open (HIGH).
    if (digitalRead(B) == HIGH) level++;
    else level--;
    level = constrain(level, 0, 10);
    analogWrite(LED, level * 25);
    Serial.println(level);
  }
  lastA = a;
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    const light = ledOn('PB1', 350, 'yellow');
    return {
      parts: [...base.parts, part('ENC1', 'encoder', 560, 230), part('G2', 'gnd', 520, 280), ...light.parts],
      wires: [...base.wires, wire('U1.PD2', 'ENC1.A'), wire('U1.PD3', 'ENC1.B'), wire('ENC1.C', 'G2.p'), ...light.wires],
    };
  },
});

EXAMPLES.push({
  id: 'joystick',
  name: 'Joystick and servo',
  description: 'Drag inside the joystick: left/right turns the servo, up/down dims the LED, and the SW dot (push) lights it fully.',
  sketch: `// The joystick's X axis turns the servo, its Y axis sets the LED brightness
// and pushing the stick (hold the SW dot) lights the LED fully.
#include <Servo.h>

Servo arm;

void setup() {
  arm.attach(9);
  pinMode(A2, INPUT_PULLUP);
}

void loop() {
  arm.write(map(analogRead(A0), 0, 1023, 0, 180));
  if (digitalRead(A2) == LOW) analogWrite(5, 255);
  else analogWrite(5, analogRead(A1) / 4);
  delay(20);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    const light = ledOn('PD5', 270, 'red');
    return {
      parts: [
        ...base.parts,
        part('JOY1', 'joystick', 200, 290),
        part('V2', 'vcc', 250, 220),
        part('G2', 'gnd', 250, 360),
        part('N1', 'netlabel', 240, 150, { name: '5V' }, 2),
        part('SV1', 'servo', 640, 330),
        part('N2', 'netlabel', 570, 330, { name: '5V' }, 2),
        part('G3', 'gnd', 520, 310),
        ...light.parts,
      ],
      wires: [
        ...base.wires,
        wire('JOY1.VCC', 'V2.p'),
        wire('JOY1.GND', 'G2.p'),
        wire('JOY1.VRx', 'U1.PC0'),
        wire('JOY1.VRy', 'U1.PC1'),
        wire('JOY1.SW', 'U1.PC2'),
        wire('V1.p', 'N1.p'),
        wire('SV1.GND', 'G3.p'),
        wire('N2.p', 'SV1.V+'),
        wire('U1.PB1', 'SV1.SIG'),
        ...light.wires,
      ],
    };
  },
});

EXAMPLES.push({
  id: 'light',
  name: 'Night light and thermometer',
  description: 'A photoresistor dims an LED as the room gets brighter, and a thermistor reports the temperature to the serial monitor. Select either sensor to move its slider.',
  sketch: `// Night light: the darker it is, the brighter the LED. A thermistor on A5
// measures the temperature. Select a sensor to change its slider.
#include <math.h>

void setup() {
  Serial.begin(9600);
}

void loop() {
  // Photoresistor to 5 V, 10 k to ground: more light gives a higher reading.
  int light = analogRead(A0);
  analogWrite(9, constrain(map(light, 300, 800, 255, 0), 0, 255));

  // Thermistor to 5 V, 10 k to ground; then the Beta equation.
  float share = analogRead(A5) / 1023.0;
  float ohms = 10000.0 * (1.0 - share) / share;
  float celsius = 1.0 / (log(ohms / 10000.0) / 3950.0 + 1.0 / 298.15) - 273.15;
  Serial.print(celsius, 1);
  Serial.println(" C");
  delay(500);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    const light = ledOn('PB1', 350, 'yellow');
    return {
      parts: [
        ...base.parts,
        part('V2', 'vcc', 240, 200),
        part('LDR1', 'ldr', 240, 230, { light: 0.6 }, 1),
        part('J1', 'junction', 240, 270),
        part('R2', 'resistor', 240, 300, { r: 10000 }, 1),
        part('G2', 'gnd', 240, 330),
        part('V3', 'vcc', 160, 300),
        part('RT1', 'ntc', 160, 330, { r: 10000, beta: 3950, temp: 25 }, 1),
        part('J2', 'junction', 160, 370),
        part('R3', 'resistor', 160, 400, { r: 10000 }, 1),
        part('G3', 'gnd', 160, 430),
        ...light.parts,
      ],
      wires: [
        ...base.wires,
        wire('V2.p', 'LDR1.a'),
        wire('LDR1.b', 'J1.p'),
        wire('J1.p', 'R2.a'),
        wire('R2.b', 'G2.p'),
        wire('J1.p', 'U1.PC0'),
        wire('V3.p', 'RT1.a'),
        wire('RT1.b', 'J2.p'),
        wire('J2.p', 'R3.a'),
        wire('R3.b', 'G3.p'),
        wire('J2.p', 'U1.PC5'),
        ...light.wires,
      ],
    };
  },
});

EXAMPLES.push({
  id: 'solar',
  name: 'Solar-charged battery',
  description: 'A solar panel charges a Li-ion cell through a TP4056 while the cell runs the microcontroller. The battery fills as you watch (one second is ten minutes of charging) until the charger reports it full. Move the panel\'s sunlight slider to slow it down.',
  sketch: BLINK,
  build(hex, code) {
    const light = ledOn('PB5', 430, 'red');
    return {
      parts: [
        part('U1', 'atmega328p', 400, 300, { code, hex }),
        part('PV1', 'solar', 20, 300, { voc: 6, isc: 1, light: 0.8 }, 1),
        part('CH1', 'tp4056', 110, 180, { current: 0.5 }),
        part('A1', 'ammeter', 190, 170),
        part('J1', 'junction', 270, 170),
        part('BT1', 'battery', 270, 300, { kind: 'Li-ion', v: 3.7, r: 0.05, capacity: 2600, charge: 0.6, speed: '1 s = 10 min' }, 1),
        part('J3', 'junction', 60, 430),
        part('J4', 'junction', 160, 430),
        part('J2', 'junction', 270, 430),
        part('G1', 'gnd', 270, 450),
        ...light.parts,
      ],
      wires: [
        wire('PV1.+', 'CH1.IN+', [[20, 170]]),
        wire('PV1.-', 'J3.p', [[20, 430]]),
        wire('CH1.IN-', 'J3.p'),
        wire('CH1.B+', 'A1.a'),
        wire('A1.b', 'J1.p'),
        wire('CH1.B-', 'J4.p'),
        wire('J3.p', 'J4.p'),
        wire('J4.p', 'J2.p'),
        wire('J1.p', 'BT1.+'),
        wire('J1.p', 'U1.VCC'),
        wire('BT1.-', 'J2.p'),
        wire('J2.p', 'U1.GND'),
        wire('J2.p', 'G1.p'),
        ...light.wires,
      ],
    };
  },
});

EXAMPLES.push({
  id: 'pir',
  name: 'PIR motion light',
  description: 'An analog PIR sensor on A0. Hold the mouse on the sensor to step in front of it; the LED stays on for a second after each movement.',
  sketch: `// The sensor output rests at half the supply (about 512) and swings up or
// down when something warm moves. Hold the mouse on the sensor to try it.
const int THRESHOLD = 120;
unsigned long lightUntil = 0;
unsigned long nextReport = 0;

void setup() {
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int level = analogRead(A0);
  if (abs(level - 512) > THRESHOLD) lightUntil = millis() + 1000;
  digitalWrite(13, millis() < lightUntil);
  if (millis() >= nextReport) {
    nextReport = millis() + 100;
    Serial.println(level);
  }
  delay(5);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('PIR1', 'pir', 180, 270),
        part('V2', 'vcc', 240, 220),
        part('G2', 'gnd', 240, 320),
        part('TP1', 'probe', 260, 270, { label: 'PIR', color: 1 }),
        part('R1', 'resistor', 560, 430, { r: 220 }),
        part('D1', 'led', 640, 430, { color: 'yellow' }),
        part('G3', 'gnd', 700, 450),
      ],
      wires: [
        ...base.wires,
        wire('PIR1.VCC', 'V2.p', [[240, 250]]),
        wire('PIR1.GND', 'G2.p', [[240, 290]]),
        wire('PIR1.OUT', 'U1.PC0'),
        wire('TP1.p', 'PIR1.OUT'),
        wire('U1.PB5', 'R1.a'),
        wire('R1.b', 'D1.a'),
        wire('D1.k', 'G3.p', [[700, 430]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'motor',
  name: 'Motor speed control',
  description: 'A potentiometer sets the speed of a DC motor, switched by a MOSFET with PWM. The ammeter shows what the motor draws.',
  sketch: `// The potentiometer sets the motor speed.
// Pin 9 switches the MOSFET with PWM; the motor has its own 6 V supply.
void setup() {
  pinMode(9, OUTPUT);
}

void loop() {
  analogWrite(9, analogRead(A0) / 4);
  delay(20);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('RV1', 'pot', 180, 270, { r: 10000, pos: 0.3 }, 1),
        part('V2', 'vcc', 180, 220),
        part('G2', 'gnd', 180, 320),
        part('Q1', 'nmos', 600, 350),
        part('G3', 'gnd', 610, 400),
        part('M1', 'motor', 610, 270, { v: 6, rpm: 6000, stall: 0.8 }, 1),
        part('D1', 'diode', 690, 270, { kind: 'schottky', vz: 5.1 }, 3),
        part('A1', 'ammeter', 610, 200, {}, 1),
        part('V3', 'vcc', 610, 170, { v: 6 }),
      ],
      wires: [
        ...base.wires,
        wire('V2.p', 'RV1.a'),
        wire('RV1.b', 'G2.p'),
        wire('RV1.w', 'U1.PC0'),
        wire('U1.PB1', 'Q1.G'),
        wire('Q1.S', 'G3.p'),
        wire('Q1.D', 'M1.b'),
        wire('M1.a', 'A1.b'),
        wire('A1.a', 'V3.p'),
        wire('D1.k', 'M1.a', [[690, 240]]),
        wire('D1.a', 'M1.b', [[690, 300]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'rgb',
  name: 'RGB LED colour fade',
  description: 'Three PWM pins mix red, green and blue in one LED.',
  sketch: `// Fades through the colour wheel by mixing red, green and blue with PWM.
const byte RED = 9, GREEN = 10, BLUE = 11;

void show(int r, int g, int b) {
  analogWrite(RED, r);
  analogWrite(GREEN, g);
  analogWrite(BLUE, b);
}

void setup() {
  pinMode(RED, OUTPUT);
  pinMode(GREEN, OUTPUT);
  pinMode(BLUE, OUTPUT);
}

void loop() {
  for (int i = 0; i < 255; i += 5) { show(255 - i, i, 0); delay(20); }
  for (int i = 0; i < 255; i += 5) { show(0, 255 - i, i); delay(20); }
  for (int i = 0; i < 255; i += 5) { show(i, 0, 255 - i); delay(20); }
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('R1', 'resistor', 560, 310, { r: 220 }),
        part('R2', 'resistor', 560, 370, { r: 220 }),
        part('R3', 'resistor', 560, 430, { r: 220 }),
        part('D1', 'rgbled', 650, 370, { common: 'cathode' }),
        part('G2', 'gnd', 700, 390),
      ],
      wires: [
        ...base.wires,
        wire('U1.PB1', 'R1.a', [[500, 350], [500, 310]]),
        wire('R1.b', 'D1.R', [[600, 310], [600, 350]]),
        wire('U1.PB2', 'R2.a'),
        wire('R2.b', 'D1.G'),
        wire('U1.PB3', 'R3.a', [[500, 390], [500, 430]]),
        wire('R3.b', 'D1.B', [[600, 430], [600, 390]]),
        wire('D1.COM', 'G2.p', [[700, 370]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'sevenseg4',
  name: '4-digit display: stopwatch',
  description: 'Four digits on twelve pins: the sketch lights one digit at a time, fast enough to look steady.',
  sketch: `// A stopwatch in tenths of a second on a 4-digit display.
// All digits share the segment pins, so only one is lit at a time:
// its common pin is pulled LOW while the other three stay HIGH.
// (A real board would switch each digit with a transistor.)
const byte SEGMENTS[8] = {9, 8, 7, 6, 5, 4, 3, 2};  // a b c d e f g dp
const byte DIGITS[4] = {10, 11, 12, 13};
const byte FONT[10] = {
  //gfedcba
  0b0111111, 0b0000110, 0b1011011, 0b1001111, 0b1100110,
  0b1101101, 0b1111101, 0b0000111, 0b1111111, 0b1101111,
};

void show(byte digit, byte value, bool dot) {
  for (byte s = 0; s < 7; s++) digitalWrite(SEGMENTS[s], bitRead(FONT[value], s));
  digitalWrite(SEGMENTS[7], dot);
  digitalWrite(DIGITS[digit], LOW);
  delayMicroseconds(2000);
  digitalWrite(DIGITS[digit], HIGH);
}

void setup() {
  for (byte i = 0; i < 8; i++) pinMode(SEGMENTS[i], OUTPUT);
  for (byte i = 0; i < 4; i++) {
    pinMode(DIGITS[i], OUTPUT);
    digitalWrite(DIGITS[i], HIGH);
  }
}

void loop() {
  unsigned long tenths = millis() / 100;
  show(0, (tenths / 1000) % 10, false);
  show(1, (tenths / 100) % 10, false);
  show(2, (tenths / 10) % 10, true);
  show(3, tenths % 10, false);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    // Display at (760, 450): segment pins along y=380 at x = 690 + 20i, digit pins along y=520 at x = 700 + 40i.
    const segmentPins = ['PB1', 'PB0', 'PD7', 'PD6', 'PD5', 'PD4', 'PD3', 'PD2'];
    const segmentY = [350, 330, 310, 290, 270, 250, 230, 210];
    const digitPins = ['PB2', 'PB3', 'PB4', 'PB5'];
    return {
      parts: [
        ...base.parts,
        part('DS1', 'sevenseg4', 760, 450, { color: 'red', common: 'cathode' }),
        ...digitPins.map((_, k) => part(`R${k + 1}`, 'resistor', 640, 620 + k * 40, { r: 150 })),
      ],
      wires: [
        ...base.wires,
        ...segmentPins.map((pin, i) => wire(`U1.${pin}`, `DS1.${'abcdefg'[i] ?? 'dp'}`, [[690 + i * 20, segmentY[i]]])),
        // Nested so they never cross: the top pin turns down last and comes back first.
        ...digitPins.flatMap((pin, k) => [
          wire(`U1.${pin}`, `R${k + 1}.a`, [[580 - k * 20, 370 + k * 20], [580 - k * 20, 620 + k * 40]]),
          wire(`R${k + 1}.b`, `DS1.D${k + 1}`, [[700 + k * 40, 620 + k * 40]]),
        ]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'regulator',
  name: 'ESP32-C3 on 5 V through a regulator',
  description: 'A 5 V supply regulated down to the 3.3 V the chip needs by an AMS1117-3.3. Select the regulator to try a switching one.',
  sketch: `// The chip runs from 3.3 V made by the regulator out of the 5 V supply.
// As an AMS1117 (linear) it burns (5 - 3.3) V times the load current as
// heat. Select it and pick a DC-DC preset to compare in the power panel.
void setup() {
  pinMode(8, OUTPUT);
}

void loop() {
  digitalWrite(8, HIGH);
  delay(500);
  digitalWrite(8, LOW);
  delay(500);
}
`,
  chip: 'esp32c3',
  build(hex, code) {
    return {
      parts: [
        part('U1', 'esp32c3', 400, 300, { code, hex }),
        part('V1', 'vcc', 120, 170, { v: 5 }),
        part('U2', 'regulator', 190, 210, { kind: 'linear', vout: 3.3, dropout: 1.1, limit: 1, efficiency: 90 }),
        part('G2', 'gnd', 190, 270),
        part('TP1', 'probe', 270, 210, { label: '3V3', color: 1 }),
        part('G1', 'gnd', 280, 430),
        part('R1', 'resistor', 560, 270, { r: 150 }),
        part('D1', 'led', 630, 270, { color: 'green' }),
        part('G3', 'gnd', 690, 290),
      ],
      wires: [
        wire('V1.p', 'U2.VIN', [[120, 210]]),
        wire('U2.GND', 'G2.p'),
        wire('U2.VOUT', 'TP1.p'),
        wire('TP1.p', 'U1.3V3'),
        wire('U1.GND', 'G1.p', [[280, 410]]),
        wire('U1.IO8', 'R1.a'),
        wire('R1.b', 'D1.a'),
        wire('D1.k', 'G3.p', [[690, 270]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'transistors',
  name: 'Transistor switches',
  description: 'One pin switches two loads: through an NPN transistor and through an N-channel MOSFET.',
  sketch: `// Pin 13 switches two LEDs it does not power itself.
// Q1 (NPN) needs base current, set by R1. M1 (MOSFET) needs only a gate voltage.
void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(500);
  digitalWrite(13, LOW);
  delay(500);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('J1', 'junction', 520, 430),
        part('R1', 'resistor', 570, 430, { r: 1000 }),
        part('Q1', 'npn', 650, 430),
        part('G2', 'gnd', 660, 480),
        part('V2', 'vcc', 660, 250),
        part('R2', 'resistor', 660, 300, { r: 100 }, 1),
        part('D1', 'led', 660, 360, { color: 'white' }, 1),
        part('M1', 'nmos', 790, 430),
        part('G3', 'gnd', 800, 480),
        part('V3', 'vcc', 800, 250),
        part('R3', 'resistor', 800, 300, { r: 100 }, 1),
        part('D2', 'led', 800, 360, { color: 'blue' }, 1),
      ],
      wires: [
        ...base.wires,
        wire('U1.PB5', 'J1.p'),
        wire('J1.p', 'R1.a'),
        wire('R1.b', 'Q1.B'),
        wire('Q1.E', 'G2.p'),
        wire('V2.p', 'R2.a'),
        wire('R2.b', 'D1.a'),
        wire('D1.k', 'Q1.C'),
        wire('J1.p', 'M1.G', [[520, 520], [740, 520], [740, 430]]),
        wire('M1.S', 'G3.p'),
        wire('V3.p', 'R3.a'),
        wire('R3.b', 'D2.a'),
        wire('D2.k', 'M1.D'),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'optocoupler',
  name: 'Optocoupler: isolated 12 V load',
  description: 'Pin 13 switches a lamp on a separate 12 V supply through an optocoupler; only light crosses between them.',
  sketch: `// Pin 13 lights the LED inside the optocoupler. Its phototransistor then
// switches D1, which runs from a separate 12 V supply.
void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(500);
  digitalWrite(13, LOW);
  delay(500);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('R1', 'resistor', 560, 430, { r: 330 }),
        part('U2', 'optocoupler', 660, 440),
        part('G2', 'gnd', 600, 480),
        part('V2', 'vcc', 740, 250, { v: 12 }),
        part('R2', 'resistor', 740, 300, { r: 1000 }, 1),
        part('D1', 'led', 740, 370, { color: 'green' }, 1),
        part('G3', 'gnd', 740, 480),
      ],
      wires: [
        ...base.wires,
        wire('U1.PB5', 'R1.a'),
        wire('R1.b', 'U2.A'),
        wire('U2.K', 'G2.p', [[600, 450]]),
        wire('V2.p', 'R2.a'),
        wire('R2.b', 'D1.a'),
        wire('D1.k', 'U2.C', [[740, 430]]),
        wire('U2.E', 'G3.p', [[740, 450]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'sevenseg',
  name: '7-segment counter',
  description: 'Counts 0 to 9 on a single-digit display, one pin per segment.',
  sketch: `// Counts 0-9. Pins 2-8 drive segments a-g.
// One resistor on the common pin keeps the wiring simple; a resistor per
// segment would keep the brightness even from digit to digit.
const byte DIGITS[10] = {
  //gfedcba
  0b0111111, 0b0000110, 0b1011011, 0b1001111, 0b1100110,
  0b1101101, 0b1111101, 0b0000111, 0b1111111, 0b1101111,
};

void setup() {
  for (int pin = 2; pin <= 8; pin++) pinMode(pin, OUTPUT);
}

void loop() {
  for (int digit = 0; digit < 10; digit++) {
    for (int segment = 0; segment < 7; segment++) {
      digitalWrite(2 + segment, bitRead(DIGITS[digit], segment));
    }
    delay(500);
  }
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    const from = ['PD2', 'PD3', 'PD4', 'PD5', 'PD6', 'PD7', 'PB0'];
    return {
      parts: [
        ...base.parts,
        part('DS1', 'sevenseg', 600, 280, { color: 'red', common: 'cathode' }),
        part('R1', 'resistor', 600, 430, { r: 150 }, 1),
        part('G2', 'gnd', 600, 480),
      ],
      wires: [
        ...base.wires,
        ...from.map((pin, i) => wire(`U1.${pin}`, `DS1.${'abcdefg'[i]}`)),
        wire('DS1.COM', 'R1.a'),
        wire('R1.b', 'G2.p'),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'lcd',
  name: 'LCD 16×2: hello',
  description: 'An HD44780 character display in 4-bit mode with the LiquidCrystal library.',
  sketch: `// A 16x2 character LCD in 4-bit mode.
#include <LiquidCrystal.h>

// RS, E, D4, D5, D6, D7
LiquidCrystal lcd(7, 6, 5, 4, 3, 2);

byte heart[8] = {0b00000, 0b01010, 0b11111, 0b11111, 0b01110, 0b00100, 0b00000, 0b00000};

void setup() {
  lcd.begin(16, 2);
  lcd.createChar(0, heart);
  lcd.setCursor(0, 0);
  lcd.print("Hello, world! ");
  lcd.write(byte(0));
}

void loop() {
  lcd.setCursor(0, 1);
  lcd.print("Uptime: ");
  lcd.print(millis() / 1000);
  lcd.print(" s");
  delay(200);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    // LCD pins sit along y=470 at x = 610 + 20 * index.
    const signals: [string, string, number][] = [
      ['PD2', 'D7', 870],
      ['PD3', 'D6', 850],
      ['PD4', 'D5', 830],
      ['PD5', 'D4', 810],
      ['PD6', 'E', 710],
      ['PD7', 'RS', 670],
    ];
    const pinY = (pin: string) => 210 + Number(pin[2]) * 20 - 40;
    return {
      parts: [
        ...base.parts,
        part('LCD1', 'lcd1602', 760, 530),
        part('V2', 'vcc', 630, 430),
        part('G2', 'gnd', 580, 460),
        part('V3', 'vcc', 890, 350),
        part('R1', 'resistor', 890, 400, { r: 220 }, 1),
        part('G3', 'gnd', 940, 460),
      ],
      wires: [
        ...base.wires,
        ...signals.map(([from, to, x]) => wire(`U1.${from}`, `LCD1.${to}`, [[x, pinY(from)]])),
        wire('V2.p', 'LCD1.VDD'),
        wire('LCD1.VSS', 'G2.p', [[610, 450], [580, 450]]),
        wire('LCD1.RW', 'LCD1.VSS', [[690, 450], [610, 450]]),
        wire('V3.p', 'R1.a'),
        wire('R1.b', 'LCD1.A'),
        wire('LCD1.K', 'G3.p', [[910, 450], [940, 450]]),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'neopixel',
  name: 'WS2812 strip: rainbow',
  description: 'Eight addressable RGB LEDs driven from one pin with the NeoPixel library.',
  sketch: `// A rainbow moving along eight WS2812 LEDs, all driven from pin 6.
#include <Adafruit_NeoPixel.h>

const int PIN = 6;
const int COUNT = 8;
Adafruit_NeoPixel strip(COUNT, PIN, NEO_GRB + NEO_KHZ800);

void setup() {
  strip.begin();
  strip.setBrightness(120);
}

void loop() {
  static uint16_t hue = 0;
  for (int i = 0; i < COUNT; i++) {
    strip.setPixelColor(i, strip.ColorHSV(hue + i * 8192));
  }
  strip.show();
  hue += 1024;
  delay(30);
}
`,
  build(hex, code) {
    const base = mcuBase(hex, code);
    return {
      parts: [
        ...base.parts,
        part('R1', 'resistor', 560, 290, { r: 330 }),
        part('LED1', 'ws2812x8', 760, 290),
        part('V2', 'vcc', 760, 220),
        part('G2', 'gnd', 760, 350),
      ],
      wires: [
        ...base.wires,
        wire('U1.PD6', 'R1.a'),
        wire('R1.b', 'LED1.DIN'),
        wire('V2.p', 'LED1.VDD'),
        wire('LED1.GND', 'G2.p'),
      ],
    };
  },
});

EXAMPLES.push({
  id: 'esp32c3-neopixel',
  name: 'ESP32-C3: three chained WS2812',
  description: 'Individual pixels chained DOUT to DIN, driven by 3.3 V logic from a 5 V rail.',
  chip: 'esp32c3',
  sketch: `// Three separate WS2812 LEDs chained together: each one passes the data on.
// Red, green and blue chase around every 300 ms.
#include <Adafruit_NeoPixel.h>

Adafruit_NeoPixel pixels(3, 8, NEO_GRB + NEO_KHZ800);
const uint32_t COLORS[3] = {0xFF0000, 0x00FF00, 0x0000FF};

void setup() {
  pixels.begin();
}

void loop() {
  static int step = 0;
  for (int i = 0; i < 3; i++) {
    pixels.setPixelColor(i, COLORS[(i + step) % 3]);
  }
  pixels.show();
  step++;
  delay(300);
}
`,
  build(hex, code) {
    return {
      parts: [
        part('U1', 'esp32c3', 400, 300, { code, hex }),
        part('V1', 'vcc', 280, 170, { v: 3.3 }),
        part('G1', 'gnd', 280, 430),
        part('V2', 'vcc', 600, 180, { v: 5 }),
        part('J1', 'junction', 600, 210),
        part('J2', 'junction', 720, 210),
        part('LED1', 'ws2812', 600, 270),
        part('LED2', 'ws2812', 720, 270),
        part('LED3', 'ws2812', 840, 270),
        part('G2', 'gnd', 600, 330),
        part('G3', 'gnd', 720, 330),
        part('G4', 'gnd', 840, 330),
      ],
      wires: [
        wire('V1.p', 'U1.3V3', [[280, 210]]),
        wire('U1.GND', 'G1.p', [[280, 410]]),
        wire('U1.IO8', 'LED1.DIN'),
        wire('LED1.DOUT', 'LED2.DIN'),
        wire('LED2.DOUT', 'LED3.DIN'),
        wire('V2.p', 'J1.p'),
        wire('J1.p', 'LED1.VDD'),
        wire('J1.p', 'J2.p'),
        wire('J2.p', 'LED2.VDD'),
        wire('J2.p', 'LED3.VDD', [[840, 210]]),
        wire('LED1.GND', 'G2.p'),
        wire('LED2.GND', 'G3.p'),
        wire('LED3.GND', 'G4.p'),
      ],
    };
  },
});

export function loadExample(id: string): Design {
  const ex = EXAMPLES.find((e) => e.id === id) ?? EXAMPLES[0];
  const design = normalizeDesign(ex.build((firmware as Record<string, string>)[ex.id] ?? '', ex.sketch));
  // Record which source the bundled firmware was built from, so edits trigger a rebuild.
  for (const p of design.parts) if (p.params.hex) p.params.builtCode = p.params.code;
  return design;
}
