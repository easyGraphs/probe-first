// Compiles sketches to Intel HEX using toolchains installed on this machine.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Limits on what one compile may use. The sketch is untrusted input.
const TIMEOUT_MS = Number(process.env.COMPILE_TIMEOUT_MS) || 20_000;
/** Largest file a compiler process may write, in 512-byte blocks (64 MB). */
const MAX_FILE_BLOCKS = 131072;
const MAX_HEX_BYTES = 1024 * 1024;
const MAX_ERROR_CHARS = 8000;

/**
 * Runs a compiler in its own process group, so that on a timeout the whole
 * tree (arduino-cli starts gcc, which starts cc1plus, ...) is killed and not
 * just the first process.
 */
function run(cmd, args, tmp, timeout = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32';
    // Compiler temp files go into the build's own folder, which is deleted afterwards even if the
    // build is killed. The Arduino core cache must stay put, or every build would start cold.
    const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, ARDUINO_BUILD_CACHE_PATH: join(tmpdir(), 'arduino') };
    // `ulimit -f` stops a sketch from filling the disk with a huge object file.
    const child = windows
      ? spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], env })
      : spawn('/bin/sh', ['-c', `ulimit -f ${MAX_FILE_BLOCKS}; exec "$0" "$@"`, cmd, ...args], {
          stdio: ['ignore', 'ignore', 'pipe'],
          detached: true,
          env,
        });
    let stderr = '';
    let timedOut = false;
    const kill = () => {
      try {
        if (windows) child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeout);
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_ERROR_CHARS) stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err.code === 'ENOENT' ? Object.assign(new Error(`${cmd} was not found`), { missing: true }) : err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      kill(); // anything the compiler left running
      if (timedOut) return reject(new Error(`The build took longer than ${Math.round(timeout / 1000)} seconds and was stopped.`));
      if (code === 0) return resolve(null);
      // The shell reports 127 when the program does not exist.
      if (code === 127) return reject(Object.assign(new Error(`${cmd} was not found`), { missing: true }));
      reject(new Error(stderr.slice(0, MAX_ERROR_CHARS) || `The compiler stopped with code ${code}.`));
    });
  });
}

/** Reads the finished firmware, refusing anything far larger than a real program. */
async function readFirmware(file) {
  if ((await stat(file)).size > MAX_HEX_BYTES) throw new Error('The compiled program is too large.');
  return readFile(file, 'utf8');
}

/**
 * Refuses sketches that try to pull files from the machine into the build.
 * The compilers will read any file they are pointed at, and its contents come
 * back in the firmware or in error messages. This is a filter in front of
 * tools that were not built for hostile input, not a sandbox: the limits
 * above and the container's own isolation are what contain a determined
 * attacker.
 */
export function checkSketch(code) {
  // Join continued lines and expand the alternative spellings of '#' first, as the preprocessor would.
  const text = code.replace(/\\\r?\n/g, '').replace(/\?\?=|%:/g, '#');
  const refuse = (what) => {
    throw new Error(`This sketch cannot be built here: ${what}.`);
  };
  for (const line of text.split('\n')) {
    const directive = line.match(/^\s*#\s*(include_next|include|import|embed)\b(.*)$/);
    if (directive) {
      const target = directive[2].trim().match(/^(?:<([\w.+\-/]+)>|"([\w.+\-/]+)")/);
      const name = target?.[1] ?? target?.[2];
      if (!name) refuse('#include needs a plain file name, like <Arduino.h>');
      if (name.startsWith('/') || name.split('/').includes('..')) refuse(`"${name}" is outside the sketch and its libraries`);
    }
    if (/^\s*#\s*pragma\b.*\b(pch_preprocess|GCC\s+plugin)\b/.test(line)) refuse('that #pragma is not allowed');
  }
  if (/\b(__asm__|__asm|asm)\b/.test(text)) refuse('inline assembly is not allowed');
  if (/\.inc(bin|lude)\b/.test(text)) refuse('assembler file directives are not allowed');
  if (/##/.test(text)) refuse('the ## preprocessor operator is not allowed');
  if (/__has_(include|embed)/.test(text)) refuse('__has_include is not allowed');
}

/** ATmega328P: a normal Arduino Uno build through arduino-cli. */
async function compileAvr(code, dir) {
  const sketchDir = join(dir, 'sketch');
  const outDir = join(dir, 'out');
  await mkdir(sketchDir);
  await writeFile(join(sketchDir, 'sketch.ino'), code);
  try {
    await run('arduino-cli', [
      'compile', '--fqbn', 'arduino:avr:uno',
      '--libraries', join(here, 'arduino-libraries'), // libraries bundled with this project
      // build inside this request's folder, or the shared cache would grow with every sketch
      '--build-path', join(dir, 'build'),
      '--output-dir', outDir, sketchDir,
    ], dir);
  } catch (e) {
    if (e.missing) throw new Error('arduino-cli was not found on this machine. Install it, or load a .hex file instead.');
    throw new Error(e.message.replaceAll(sketchDir + '/', ''));
  }
  return readFirmware(join(outDir, 'sketch.ino.hex'));
}

/** Finds Espressif's RISC-V GCC, as installed by the Arduino "esp32" core. */
async function findRiscvToolchain() {
  if (process.env.ESP_RISCV_TOOLCHAIN) return process.env.ESP_RISCV_TOOLCHAIN;
  const roots = [
    join(homedir(), 'Library/Arduino15'),
    join(homedir(), '.arduino15'),
    join(process.env.LOCALAPPDATA ?? '', 'Arduino15'),
  ];
  for (const root of roots) {
    const base = join(root, 'packages/esp32/tools/esp-rv32');
    const versions = await readdir(base).catch(() => []);
    for (const version of versions.sort().reverse()) return join(base, version, 'bin');
  }
  throw new Error(
    'The ESP32 RISC-V compiler was not found. Install it with "arduino-cli core install esp32:esp32", ' +
      'or set ESP_RISCV_TOOLCHAIN to the folder containing riscv32-esp-elf-g++.',
  );
}

/**
 * Arduino lets a sketch call functions defined further down the file. Declare
 * every top-level function up front to allow the same here.
 */
function prototypes(code) {
  const stripped = code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const pattern = /^((?:[A-Za-z_][\w:<>]*[\s*&]+)+)([A-Za-z_]\w*)\s*\(([^()={};]*)\)\s*\{/gm;
  const out = [];
  for (const [, type, name, args] of stripped.matchAll(pattern)) {
    if (name === 'setup' || name === 'loop' || /\b(else|return|new|struct|class|typedef)\b/.test(type)) continue;
    out.push(`${type.trim()} ${name}(${args.trim()});`);
  }
  return out.join(' ');
}

/** The ESP32 chips: what differs between them. The editor reads the same file for the symbols. */
const ESP32_CHIPS = JSON.parse(readFileSync(join(here, 'esp32c3', 'chips.json'), 'utf8'));

/**
 * Compiler defines that turn the shared runtime into one chip: its clock, the emulator pin slot of
 * each GPIO number (a pin's position in the chip's list, -1 if the chip has no such pin), which
 * slots have an ADC, and the Arduino pin names.
 */
export function chipDefines(chip) {
  const slots = Array.from({ length: Math.max(...chip.gpio) + 1 }, (_, gpio) => chip.gpio.indexOf(gpio));
  const adcSlots = chip.adc.reduce((mask, gpio) => mask | (1 << chip.gpio.indexOf(gpio)), 0) >>> 0;
  return [
    `-DCPU_HZ=${chip.clockHz}UL`,
    `-DPIN_SLOTS={${slots.join(',')}}`,
    `-DADC_SLOTS=${adcSlots}UL`,
    `-DLED_BUILTIN=${chip.led}`,
    `-DRX=${chip.rx}`,
    `-DTX=${chip.tx}`,
    ...chip.adc.map((gpio, i) => `-DA${i}=${gpio}`),
  ];
}

/**
 * An ESP32: bare-metal RV32IMC build against the bundled runtime in server/esp32c3. Every chip of
 * the family is built this way, whatever processor the real one has, because the firmware only ever
 * runs on this project's emulator.
 */
const compileEsp32 = (chip) => async function (code, dir) {
  const bin = await findRiscvToolchain();
  const runtime = join(here, 'esp32c3');
  const sketch = join(dir, 'sketch.cpp');
  const elf = join(dir, 'sketch.elf');
  const hex = join(dir, 'sketch.hex');
  // #line keeps error messages pointing at the user's own line numbers.
  await writeFile(sketch, `#include <Arduino.h>\n${prototypes(code)}\n#line 1 "sketch.ino"\n${code}\n`);
  try {
    await run(join(bin, 'riscv32-esp-elf-g++'), [
      '-march=rv32imc_zicsr_zifencei', '-mabi=ilp32', '-Os', '-std=gnu++17',
      '-ffreestanding', '-fno-exceptions', '-fno-rtti', '-fno-threadsafe-statics', '-fno-use-cxa-atexit',
      '-ffunction-sections', '-fdata-sections', '-nostdlib', '-nostartfiles',
      '-Wl,--gc-sections', '-Wl,--no-relax', '-Wl,--no-warn-rwx-segments',
      ...chipDefines(chip),
      '-I', runtime,
      '-T', join(runtime, 'link.ld'),
      join(runtime, 'start.S'), join(runtime, 'runtime.cpp'), sketch,
      '-lgcc', '-o', elf,
    ], dir);
    await run(join(bin, 'riscv32-esp-elf-objcopy'), ['-O', 'ihex', elf, hex], dir);
  } catch (e) {
    if (e.missing) throw new Error('The ESP32 RISC-V compiler could not be started.');
    throw new Error(e.message.replaceAll(dir + '/', '').replaceAll(runtime + '/', ''));
  }
  return readFirmware(hex);
};

const COMPILERS = {
  atmega328p: compileAvr,
  ...Object.fromEntries(Object.entries(ESP32_CHIPS).map(([id, chip]) => [id, compileEsp32(chip)])),
};

/**
 * Builds an empty sketch once so the Arduino core is compiled and cached.
 * A cold first build can take longer than the per-request time limit allows.
 */
export async function warmUp() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'probe-first-warmup-')));
  const sketchDir = join(dir, 'sketch');
  try {
    await mkdir(sketchDir);
    await writeFile(join(sketchDir, 'sketch.ino'), 'void setup() {}\nvoid loop() {}\n');
    await run('arduino-cli', ['compile', '--fqbn', 'arduino:avr:uno', '--libraries', join(here, 'arduino-libraries'), '--build-path', join(dir, 'build'), '--output-dir', join(dir, 'out'), sketchDir], dir, 180_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function compileSketch(code, chip = 'atmega328p') {
  const compiler = Object.hasOwn(COMPILERS, chip) ? COMPILERS[chip] : null;
  if (!compiler) throw new Error('No compiler configured for that chip.');
  checkSketch(code);
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'probe-first-sketch-')));
  try {
    return await compiler(code, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * True if the request was sent by this app's own page. Another web site open in
 * the same browser could otherwise post a sketch to a compiler running on
 * localhost: a JSON content type cannot be sent across origins without asking
 * first, and a browser always names the page's origin on a POST.
 */
export function fromOwnPage(headers) {
  if (!/^application\/json\b/i.test(headers['content-type'] ?? '')) return false;
  const origin = headers.origin;
  if (origin === undefined) return true; // not a browser: curl, a script
  try {
    return new URL(origin).host === headers.host;
  } catch {
    return false;
  }
}

/** Connect-style middleware: POST /api/compile { code, chip } -> { hex } | { error } */
export function compileMiddleware(req, res, next) {
  if (req.url !== '/api/compile' || req.method !== 'POST') return next();
  if (!fromOwnPage(req.headers)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Compile requests must be JSON sent by the editor itself.' }));
    return;
  }
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 1_000_000) req.destroy();
  });
  req.on('end', async () => {
    res.setHeader('Content-Type', 'application/json');
    try {
      const { code, chip } = JSON.parse(body);
      const hex = await compileSketch(String(code), chip);
      res.end(JSON.stringify({ hex }));
    } catch (e) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: String(e?.message ?? e).slice(0, MAX_ERROR_CHARS) }));
    }
  });
}
