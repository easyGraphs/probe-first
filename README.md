# Probe First

[![CI](https://github.com/easyGraphs/probe-first/actions/workflows/ci.yml/badge.svg)](https://github.com/easyGraphs/probe-first/actions/workflows/ci.yml)

A browser schematic editor with live mixed-signal simulation. Place a microcontroller, wire its pins to
other parts, write firmware, and watch the circuit run.

**[Try it in the browser](https://schematic.biibs.stream)**: nothing to install.

![A solar panel charging a Li-ion cell through a TP4056 while the circuit is simulated](docs/solar-charger.png)

Free for personal, educational and other non-commercial use; see [Licence](#licence).

> **This whole project is vibecoded.** The code, the tests and these docs were written by an AI coding
> agent (Claude Code), directed and reviewed by a human. It is tested, but treat a simulated result as a
> good hint and not as a datasheet: check anything that matters on real hardware, and please
> [report](CONTRIBUTING.md#reporting-bugs) what does not match.

## What it does

- **Runs real firmware.** Sketches are written in Arduino C++, compiled to the chip's own machine code and
  executed instruction by instruction, on an ATmega328P (Arduino Uno) or an ESP32 (C3, C6, H2, S3).
- **Simulates the analog side too.** Node voltages and currents are solved continuously, so ADC readings,
  RC filters, LED currents and a sagging battery are real numbers, not just HIGH and LOW.
- **Shows what is going on.** Probes and a scope, an ammeter, moving dashes on wires that carry a signal,
  and the power each part draws.
- **Works with AI agents.** Run locally, it has an MCP endpoint: an agent builds, runs and measures a
  circuit in your tab while you watch. See [Agents (MCP)](#agents-mcp).
- **Is built from plugins.** Every part, including the microcontrollers, is one self-contained component.

## Parts

More than 40 parts come built in, grouped as in the palette:

| Section | Examples |
| --- | --- |
| Microcontrollers | ATmega328P, ESP32-C3, ESP32-C6, ESP32-H2, ESP32-S3 |
| Chips | 74HC595 shift register, IR2104 MOSFET driver, L298 motor driver |
| Passive | resistor, capacitor, inductor |
| Input | buttons and switches, potentiometer, rotary encoder, keypad, joystick |
| Sensor | light, temperature, distance, motion, humidity |
| Output | LEDs, addressable LEDs, displays, buzzer, motor, servo, relay |
| Semiconductors | diodes, transistors, MOSFETs, optocouplers |
| Power | supply and ground, battery, solar panel, regulator, Li-ion charger |
| Tools | voltage probe, ammeter, net label, junction |

Open the editor to see them all; each part describes itself in the side panel, and the Examples menu has a
working circuit for most of them. If the part you need is missing, you can
[add your own](#adding-a-component): a component is a single file.

## Running

The quickest way is the ready-built [Docker image](#docker), which brings its own compilers. From the
source:

```sh
npm install
npm run dev        # editor + compile service on http://localhost:5173
npm test           # headless simulation tests
```

"Compile & upload" needs `arduino-cli` with the `arduino:avr` core for the ATmega328P
(`arduino-cli core install arduino:avr`) and the `esp32:esp32` core for the ESP32-C3 (only its RISC-V
compiler is used). Without them you can still load a prebuilt `.hex`, and the bundled examples run as they
ship precompiled (`npm run build:examples` rebuilds them).

### What the ESP32 chips do and do not emulate

The CPU is a complete RV32IMC core, and GPIO, IO_MUX, UART0 and SYSTIMER sit at the ESP32-C3's real
register addresses. Sketches are built against a small bare-metal runtime in `server/esp32c3/` rather than
ESP-IDF, so:

- **Works**: `pinMode` (incl. pull-up / pull-down), `digitalRead/Write`, `analogRead` (12-bit, on the pins marked A0, A1... on the symbol),
  `analogWrite` (1 kHz PWM, six pins), `tone` / `noTone`, `delay`, `millis`, `micros`, `Serial`, `shiftOut/In`,
  `pulseIn`, `map`, `random`, and built-in `Adafruit_NeoPixel`, `LiquidCrystal`, `Servo` and `DHT` drivers.
- **Not available**: Wi-Fi, Bluetooth, FreeRTOS, interrupts, `String`, and other Arduino libraries. Firmware built
  with the regular ESP-IDF / Arduino-ESP32 toolchain will not run, because the mask ROM and most peripherals
  are not modelled. The ADC and PWM use a simplified register interface in place of SAR ADC and LEDC.
- **The C6, H2 and S3 are the same engine with another pinout.** A sketch is compiled for the emulator, not
  for the real chip, so it never sees which processor runs it. Each chip has its own GPIO numbers, ADC pins,
  on-board LED pin, clock (160, 96 and 240 MHz) and supply current, all listed in
  `server/esp32c3/chips.json`. The real S3 has two Xtensa cores; here its sketches run on one RISC-V core.
  What sets these chips apart in real life (Wi-Fi 6, Thread, Zigbee, USB) is not simulated.
- On the S3 symbol, GPIO 19 and 20 (USB) and 35 to 37 (used by the memory on most modules) are left out.
- Adding another ESP32 is one entry in `chips.json`, a line in `src/components/esp32c3/index.tsx` and a
  line in `src/components/index.ts`.

### ESPHome and Home Assistant

The ESP32-C3, C6 and S3 have a **Firmware** setting: an Arduino sketch, or an ESPHome YAML configuration.
With ESPHome nothing is compiled. The board does what the configured components would do with its pins:

- **Simulated**: `switch` (gpio), `binary_sensor` (gpio, with pull-ups and `inverted`), `sensor` (adc, with
  `update_interval` and the `multiply` and `offset` filters), `output` (gpio, ledc) and `light` (binary,
  monochromatic, with gamma correction).
- **Skipped**, and listed under the editor: every other component and platform. `wifi`, `api`, `ota` and
  `logger` are accepted and ignored. There are no lambdas or automations.

Run the editor on your own machine (`npm run dev`) and a simulated board is also a real device to a
**Home Assistant on the same network**: press Simulate, and it listens on port 6053 with ESPHome's native
API. A switch flipped in Home Assistant lights the LED on the canvas; a button pressed on the canvas shows
up in Home Assistant.

- On macOS the device announces itself, and Home Assistant offers it under *Settings → Devices & services*.
  Elsewhere add it by hand: *Add integration → ESPHome*, the address of your machine, port 6053.
- The connection is not encrypted and needs no key. Anyone on the network can connect; all they reach is
  the simulation.
- A second board with another `esphome: name:` takes port 6054, and so on. One browser tab at a time can
  simulate a given name.
- The device is online while the simulation runs. Stopping it unplugs the device.
- The hosted demo has no bridge: there the board only simulates. The Docker image has it switched off;
  `ESPHOME_BRIDGE=1` and publishing port 6053 turn it on, for a server that only you use.

The bridge is `server/esphome.mjs`; the board's behaviour is in `src/components/esphome/`.

### Agents (MCP)

An editor running on your own machine also serves a [Model Context Protocol](https://modelcontextprotocol.io)
endpoint, where an AI agent can build a circuit, write its firmware, run it and measure it: in the editor
tab you have open, while you watch and edit beside it, or on its own with no browser.

The endpoint is the editor's own address with `/mcp` added, on the same port. Which port depends on how
you started the editor, and there is no second port to open or publish:

| Started with | Editor | Endpoint for the agent |
| --- | --- | --- |
| [Docker](#docker) | http://localhost:8080 | `http://localhost:8080/mcp` |
| `npm run dev` | http://localhost:5173 | `http://localhost:5173/mcp` |
| `npm run build`, then `npm start` | http://localhost:8080 | `http://localhost:8080/mcp` |

1. Add the endpoint to your agent, with the address from the table. For Claude Code and Docker:

   ```sh
   claude mcp add --transport http probe-first http://localhost:8080/mcp
   ```

2. Open the editor and press **Connect an agent** in its toolbar, so the agent works on the circuit in
   that tab.
3. Ask for something: "add an LED with a resistor to pin D7, blink it and tell me the LED current".

The endpoint answers only the machine it runs on and needs no key. The hosted demo does not have it. Other
clients, the tools, what the agent can and cannot check, and what to do when it does not connect are in
[docs/agents.md](docs/agents.md).

## Layout

| Path | What lives there |
| --- | --- |
| `src/core/` | Plugin contract (`component.ts`), registry, design model, netlist |
| `src/sim/` | Circuit solver and the co-simulation engine. No part-specific code. |
| `src/components/` | The built-in parts, one plugin each |
| `src/ui/` | Editor: canvas, palette, inspector, scope. No part-specific code. |
| `server/compile.mjs` | `POST /api/compile`, wraps `arduino-cli` |

## Adding a component

A component is one `ComponentDefinition` object passed to `registerComponent()`. It then shows up in the
palette, can be placed, wired, saved, and simulated, and is included in the power figures and the signal
animation. The built-in parts are registered in `src/components/index.ts`, in palette order: add yours to
that list (or call `registerComponent()` from a module of your own that the app imports). No other file
needs editing.

```tsx
import type { ComponentDefinition } from '../core/component';
import { registerComponent } from '../core/registry';
import { line } from './kit';

export const diode: ComponentDefinition = {
  type: 'acme/diode',            // unique id stored in saved designs
  name: 'Diode',
  category: 'Passive',           // palette group; new names create new groups
  hint: 'Rectifier diode.',
  prefix: 'D',
  pins: [                        // part-local coordinates on the 10 px grid
    { id: 'a', x: -20, y: 0 },
    { id: 'k', x: 20, y: 0 },
  ],
  box: { x: -10, y: -10, w: 20, h: 20 },
  defaults: {},
  params: [],                    // editable fields shown in the inspector
  Symbol: () => <path d="M-20 0H-7M7 0H20M7 -8V8M-7 -8V8L7 0Z" {...line} />,
  createDevice: ({ node }) => new DiodeDevice(node('a'), node('k')),
};

registerComponent(diode);
```

### The simulation model

`createDevice(ctx)` returns a `SimDevice`. The engine injects what the device needs through `ctx`
(`node(pin)` for node indices, `part` for params, `serialOut(byte)`), and drives it through these hooks:

| Hook | Purpose |
| --- | --- |
| `stamp(c, dt)` | **Required.** Describe the device as conductances `c.G(a, b, g)` and current sources `c.I(a, b, i)`. |
| `update(c)` | Nonlinear parts: move the linearisation point; return `true` when settled (see `led.tsx`). |
| `accept(c, dt)` | A time step was accepted: update state such as a capacitor's voltage (see `passive.tsx`). |
| `digital(c)` | Logic chips: read input voltages with `c.v(node)`, update outputs, return `true` if they changed (see `hc595.tsx`). |
| `run(seconds)` | Processors: execute firmware, returning early when an output pin changes. |
| `due()` | Parts that act on their own schedule (a sensor answering, an encoder turning): the time of their next event. The step ends there and `digital` is called (see `sensors.tsx`). |
| `view(c)` | Publish live data to the `Symbol` and `Panel` (brightness, status). Called once per frame. |
| `adopt(prev)` | Carry state over when the circuit is rebuilt mid-simulation. |
| `reset()`, `serialIn(byte)` | Processors: return to power-on state; a byte typed into the serial console. |

Outputs are modelled as a resistance to the chip's own VCC or GND node, so chips work at whatever supply
voltage they are wired to. Besides `c.G` and `c.I`, `c.transfer(row, col, g)` and `c.out(node, i)` describe
currents that depend on voltages elsewhere (see `regulator.tsx`).

Rules every model has to follow (they are spelled out on the interfaces in `src/sim/circuit.ts` and
`src/core/component.ts`):

- **`stamp` must not change the device.** It runs several times per step, and once more to measure power.
- **The circuit is rebuilt on every edit while simulating**, including each slider step and button press.
  State survives only if `adopt` copies it, so keep it in few fields and copy all of them.
- **`digital` must come to rest.** It is repeated until no device reports a change, so a threshold needs
  hysteresis, and levels remembered for edge detection must be adopted.
- **`accept` also runs for instant re-solves** with a tiny `dt`: scale whatever you integrate by `dt`.
- **`node('X')` throws for a pin id that is not in `pins`.** A model that throws pauses the simulation
  with a message naming the part; a `Symbol` or `Panel` that throws is replaced by a placeholder.

Optional extras on the definition: `interaction` (press / drag / release / click on the canvas, with the
pointer position in the part's own coordinates), `transient` (params that only describe a held button or a
deflected stick, reset on paste), `Icon` (palette picture for a large part), `Panel` (custom inspector UI,
such as the firmware editor), `prepare` (work to do before a run, such as compiling), `valueLabel`,
`hideLabel`, `labelBeside`, `ground`, `probe`, `net` (a net label's name).

### Adding another microcontroller

`src/components/mcu/` holds what every microcontroller shares: `McuDevice` models the electrical side (pin
drivers, pull resistors, input thresholds, ADC, power, reset) and `createFirmwarePanel` provides the editor
and serial monitor. A chip adds three things, as `atmega328p/` and `esp32c3/` do:

1. a `McuCore` (see `mcu/core.ts`): the processor emulator, exposing pin states, inputs, ADC and serial;
2. a `McuConfig`: pin list, supply range, drive strength, and how to decode its firmware;
3. a compiler entry in `server/compile.mjs` that turns a sketch into Intel HEX.

## Docker

Each [release](https://github.com/easyGraphs/probe-first/releases) is published as a ready-built image,
for Intel/AMD and ARM (Apple silicon, Raspberry Pi) machines:

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/easygraphs/probe-first      # http://localhost:8080
```

`127.0.0.1:` keeps the port to your own machine. Leave it in unless you mean to share the editor with
others, and then read [Hosting it for other people](#hosting-it-for-other-people) first.

The editor, the compile service and the [agent endpoint](#agents-mcp) (`http://localhost:8080/mcp`) are all
on that one port.

`ghcr.io/easygraphs/probe-first:0.1.1` pins a version; without a tag you get the latest release. Docker
keeps the image it downloaded first, so run `docker pull ghcr.io/easygraphs/probe-first` to move to a
newer release. To build it from the source instead:

```bash
docker build -t probe-first .
docker run --rm -p 127.0.0.1:8080:8080 probe-first
```

The image contains the built app, the production server (`server/serve.mjs`, also `npm start` after
`npm run build`) and both sketch compilers. It runs as an unprivileged user and writes only to `/tmp`, so
the root filesystem can be read-only. The server keeps no state and is configured by environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port for the app, `POST /api/compile`, `/mcp`, `/healthz` and `/readyz` |
| `MAX_COMPILES` | `2` | Sketches compiled at once; up to 20 more wait, then the answer is 503 |
| `COMPILE_TIMEOUT_MS` | `20000` | Longest one build may run before it is killed |
| `AGENT_ENDPOINT` | `container` in the image, `local` for `npm start` | The [MCP endpoint](#agents-mcp) at `/mcp` and the editor's "Connect an agent". `local`: callers on this machine, told by their address. `container`: callers that name the server `localhost`, because inside a container the address tells nothing. `off`: no endpoint |

`/readyz` answers 503 until the compiler cache is warm (10 to 40 seconds after start).

### Hosting it for other people

The compile service runs GCC on whatever sketch it is sent. The server refuses sketches that try to read
files from the machine, and limits the time, output size and number of builds, but that is a filter and
not a sandbox. If strangers can reach your instance, also give the container no network access, no
credentials and a read-only filesystem, and put a rate limit on `/api/compile`. See [SECURITY.md](SECURITY.md).

Set `AGENT_ENDPOINT=off` as well. The agent endpoint has no key: in the image it trusts any caller that
names the server `localhost`, and a caller on the network can claim that name. It also runs simulations on
the server, and every agent works in the one editor tab that is connected.

## Contributing

New components, fixes and examples are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Probe First is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE): you may
use, change and share it for any non-commercial purpose, including personal projects, teaching and research.
Using it in or as a commercial product needs a separate licence from the author.

The AVR processor is emulated by [avr8js](https://github.com/wokwi/avr8js). The Arduino libraries bundled
for sketches keep their own licences; they and the other third-party work are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
