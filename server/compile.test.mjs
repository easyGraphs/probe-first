import { describe, expect, it } from 'vitest';
import { checkSketch, chipDefines, fromOwnPage } from './compile.mjs';

describe('ESP32 chip settings', () => {
  it('gives each GPIO number its slot, and -1 to numbers the chip lacks', () => {
    const defines = chipDefines({ clockHz: 96000000, gpio: [0, 1, 4, 9], adc: [1, 4], led: 9, rx: 0, tx: 1 });
    expect(defines).toContain('-DCPU_HZ=96000000UL');
    expect(defines).toContain('-DPIN_SLOTS={0,1,-1,-1,2,-1,-1,-1,-1,3}');
    expect(defines).toContain('-DADC_SLOTS=6UL'); // slots 1 and 2
    expect(defines).toContain('-DA0=1');
    expect(defines).toContain('-DA1=4');
    expect(defines).toContain('-DLED_BUILTIN=9');
  });
});

describe('compile requests', () => {
  const json = { 'content-type': 'application/json', host: 'localhost:5173' };

  it('accepts the editor and command-line clients', () => {
    expect(fromOwnPage({ ...json, origin: 'http://localhost:5173' })).toBe(true);
    expect(fromOwnPage({ ...json, 'content-type': 'application/json; charset=utf-8' })).toBe(true);
    expect(fromOwnPage({ 'content-type': 'application/json', host: 'editor.example', origin: 'https://editor.example' })).toBe(true);
  });

  it('refuses other web pages', () => {
    expect(fromOwnPage({ ...json, origin: 'https://elsewhere.example' })).toBe(false);
    expect(fromOwnPage({ ...json, origin: 'http://localhost:8000' })).toBe(false);
    expect(fromOwnPage({ ...json, origin: 'null' })).toBe(false);
  });

  it('refuses bodies a plain form could send', () => {
    expect(fromOwnPage({ host: 'localhost:5173' })).toBe(false);
    expect(fromOwnPage({ 'content-type': 'text/plain', host: 'localhost:5173' })).toBe(false);
  });
});

const ok = (code) => expect(() => checkSketch(code)).not.toThrow();
const refused = (code) => expect(() => checkSketch(code)).toThrow(/cannot be built here/);

describe('sketch filter', () => {
  it('accepts ordinary sketches', () => {
    ok('#include <LiquidCrystal.h>\n#include "pins.h"\n# include <avr/pgmspace.h>\nvoid setup() {}\nvoid loop() {}');
    ok('#define LED 13\nint plasma = 1; // plasma is not assembly\nvoid setup() { pinMode(LED, OUTPUT); }\nvoid loop() {}');
    ok('#include <util/delay.h> // trailing comment\nvoid setup() {}\nvoid loop() {}');
  });

  it('refuses includes that leave the sketch and its libraries', () => {
    refused('#include "/etc/passwd"');
    refused('#include </proc/self/environ>');
    refused('#include "../../../etc/hostname"');
    refused('  #  include "/etc/passwd"');
    refused('#include_next </etc/passwd>');
    refused('#import "/etc/passwd"');
    refused('#embed "/etc/passwd"');
  });

  it('refuses includes whose target is built by the preprocessor or disguised', () => {
    refused('#define F "/etc/passwd"\n#include F');
    refused('#inc\\\nlude "/etc/passwd"');
    refused('%:include "/etc/passwd"');
    refused('??=include "/etc/passwd"');
  });

  it('refuses the ways of reaching the assembler', () => {
    refused('__asm__(".incbin \\"/etc/passwd\\"");');
    refused('asm volatile("nop");');
    refused('const char *s = ".incbin";');
    refused('#define GLUE(a, b) a##b\nGLUE(__as, m__)("nop");');
    refused('#if __has_include("/etc/shadow")\n#endif');
  });
});
