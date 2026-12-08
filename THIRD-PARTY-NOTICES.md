# Third-party notices

Probe First itself is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). It includes
or depends on the following work by others, each under its own licence.

## Bundled in this repository

These Arduino libraries are kept in `server/arduino-libraries/` so that sketches for the ATmega328P can use
them (examples and other files a build does not need were left out). Each folder contains the library's own
licence file.

| Library | Version | Licence | Source |
| --- | --- | --- | --- |
| Adafruit NeoPixel | 1.15.6 | LGPL-3.0 | https://github.com/adafruit/Adafruit_NeoPixel |
| DHT sensor library (Adafruit) | 1.4.6 | MIT | https://github.com/adafruit/DHT-sensor-library |
| LiquidCrystal (Arduino) | 1.0.7 | LGPL-2.1 | https://github.com/arduino-libraries/LiquidCrystal |
| Servo (Arduino) | 1.2.2 | LGPL-2.1 | https://github.com/arduino-libraries/Servo |

The headers of the same names in `server/esp32c3/` (`Adafruit_NeoPixel.h`, `DHT.h`, `LiquidCrystal.h`,
`Servo.h`) are independent implementations written for this project. They offer the same programming
interface so one sketch runs on both chips, and contain no code from the libraries above.

## Precompiled example firmware

`src/examples-firmware.json` holds the example sketches compiled to machine code. The ATmega328P examples
are linked with the Arduino AVR core (LGPL-2.1, https://github.com/arduino/ArduinoCore-avr), avr-libc
(BSD-style licence) and, where a sketch uses them, the libraries listed above. The sketches themselves are
in `src/examples.ts`, and `npm run build:examples` rebuilds the file from source, so the firmware can be
relinked against modified versions of those libraries.

## npm dependencies

Installed by `npm install`, not stored in this repository. The ones shipped in the built app:

| Package | Licence | Source |
| --- | --- | --- |
| avr8js | MIT | https://github.com/wokwi/avr8js |
| yaml | ISC | https://github.com/eemeli/yaml |
| react, react-dom | MIT | https://github.com/facebook/react |
| zustand | MIT | https://github.com/pmndrs/zustand |

## Tools inside the Docker image

The image built by the `Dockerfile` downloads and contains these separate programs, which compile sketches
on the server. They are not part of this repository.

| Tool | Licence | Source |
| --- | --- | --- |
| arduino-cli | GPL-3.0 | https://github.com/arduino/arduino-cli |
| Arduino AVR core, with avr-gcc and avr-libc | LGPL-2.1, GPL-3.0, BSD-style | https://github.com/arduino/ArduinoCore-avr |
| Espressif RISC-V GCC (`riscv32-esp-elf`) | GPL-3.0 | https://github.com/espressif/crosstool-NG |
| Node.js | MIT | https://nodejs.org |
