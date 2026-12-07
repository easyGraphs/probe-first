/**
 * Parses Intel HEX text into a flat program image of `size` bytes whose first
 * byte corresponds to address `base`.
 */
export function parseHex(text: string, size = 0x8000, base = 0): Uint8Array {
  const out = new Uint8Array(size);
  let upper = 0;
  let sawData = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] !== ':' || line.length < 11) throw new Error('Not an Intel HEX file');
    const count = parseInt(line.substr(1, 2), 16);
    const addr = parseInt(line.substr(3, 4), 16);
    const type = parseInt(line.substr(7, 2), 16);
    if (type === 0) {
      for (let i = 0; i < count; i++) {
        const byte = parseInt(line.substr(9 + i * 2, 2), 16);
        const at = upper + addr + i - base;
        if (Number.isNaN(byte)) throw new Error('Corrupt Intel HEX file');
        if (at < 0 || at >= size) throw new Error('This firmware was not built for this chip');
        out[at] = byte;
      }
      sawData = true;
    } else if (type === 2) {
      upper = parseInt(line.substr(9, 4), 16) * 16;
    } else if (type === 4) {
      upper = parseInt(line.substr(9, 4), 16) * 65536;
    } else if (type === 1) {
      break;
    }
  }
  if (!sawData) throw new Error('The HEX file contains no program data');
  return out;
}

/** Bytes of the image actually occupied by the program. */
export const programSize = (image: Uint8Array) => image.findLastIndex((b) => b !== 0) + 1;
