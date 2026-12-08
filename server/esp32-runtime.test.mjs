import { describe, expect, it } from 'vitest';
import { compileSketch } from './compile.mjs';
import { setCompiler, Workspace } from '../src/agent/index.ts';

// These build real firmware, so they run only where the ESP32 RISC-V compiler is installed.
const compiler = await compileSketch('void setup() {}\nvoid loop() {}\n', 'esp32c6').then(() => true, () => false);

/** What a sketch prints in its first 50 ms on an ESP32-C6. */
async function printed(source) {
  setCompiler(compileSketch);
  const board = new Workspace();
  await board.call('edit', {
    operations: [
      { op: 'add', type: 'esp32c6', id: 'U1' },
      { op: 'add', type: 'vcc', id: 'V1', params: { v: 3.3 } },
      { op: 'connect', a: 'V1.p', b: 'U1.3V3' },
      { op: 'add', type: 'gnd', id: 'G1' },
      { op: 'connect', a: 'G1.p', b: 'U1.GND' },
    ],
  });
  expect(await board.call('set_firmware', { part: 'U1', source })).toMatchObject({ built: true });
  await board.call('run', { seconds: 0.05 });
  const { parts } = await board.call('measure', { parts: ['U1'] });
  return parts.U1.serial.trim().split(/\s+/);
}

describe.skipIf(!compiler)('ESP32 runtime', () => {
  it('min() and max() of two values of one type', async () => {
    const lines = await printed(`
      const int LIMIT = 240;
      volatile int speed = 200;
      volatile long big = 1000;
      void setup() {
        Serial.begin(115200);
        int s = speed;
        Serial.println(min(s, LIMIT));
        Serial.println(max(s, LIMIT));
        Serial.println(min(abs(s), 100));
        Serial.println(min(s, big));
        Serial.println(max(2.5, 1.5));
      }
      void loop() {}
    `);
    expect(lines).toEqual(['200', '240', '100', '200', '2.50']);
  }, 30_000);
});
