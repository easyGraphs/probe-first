/**
 * ESP32 emulator: an RV32IMC processor with the peripherals a sketch needs.
 *
 * It was written as an ESP32-C3 and also stands in for the C6, H2 and S3: a sketch is compiled
 * against the bundled runtime, so it never sees which processor runs it, and the chips differ
 * here only in clock speed and in which GPIO numbers exist (see server/esp32c3/chips.json).
 * The emulator knows pins as slots 0..31; the runtime maps a chip's GPIO numbers onto them.
 *
 * GPIO, IO_MUX, UART0 and SYSTIMER sit at the ESP32-C3's real register addresses.
 * The ADC, PWM and pulse-train blocks are simplified stand-ins for SAR ADC, LEDC and RMT, and
 * the mask ROM, Wi-Fi/Bluetooth and interrupts are not emulated, so this runs
 * firmware built with the bundled runtime (server/esp32c3), not ESP-IDF images.
 */
import { PinState, type McuCore } from '../mcu/core';

export const FLASH_BASE = 0x42000000;
export const FLASH_SIZE = 0x100000;
const RAM_BASE = 0x3fc80000;
const RAM_SIZE = 0x60000;

const UART0 = 0x60000000;
const GPIO = 0x60004000;
const IO_MUX = 0x60009000;
const PULSE = 0x60016000;
const PWM = 0x60019000;
const SYSTIMER = 0x60023000;
const ADC = 0x60040000;

/** SYSTIMER counts at 16 MHz. */
const TIMER_HZ = 16_000_000;
/** Pin slots: one bit each in the GPIO registers. */
const PIN_COUNT = 32;
const PWM_CHANNELS = 6;
const WFI = 0x10500073;
/** WS2812 bit timing in seconds: 1.25 µs per bit, high for 0.4 µs (0) or 0.8 µs (1). */
const BIT_SECONDS = 1.25e-6;
const BIT_HIGH_SECONDS = [0.4e-6, 0.8e-6];

// ---- RV32C: each 16-bit instruction is expanded to its 32-bit equivalent ----

const sext = (value: number, bits: number) => (value << (32 - bits)) >> (32 - bits);
const encI = (imm: number, rs1: number, f3: number, rd: number, op: number) =>
  ((imm & 0xfff) << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op;
const encS = (imm: number, rs2: number, rs1: number, f3: number) =>
  (((imm >> 5) & 0x7f) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | ((imm & 31) << 7) | 0x23;
const encR = (f7: number, rs2: number, rs1: number, f3: number, rd: number) =>
  (f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | 0x33;
const encB = (imm: number, rs2: number, rs1: number, f3: number) =>
  (((imm >> 12) & 1) << 31) |
  (((imm >> 5) & 0x3f) << 25) |
  (rs2 << 20) |
  (rs1 << 15) |
  (f3 << 12) |
  (((imm >> 1) & 0xf) << 8) |
  (((imm >> 11) & 1) << 7) |
  0x63;
const encJ = (imm: number, rd: number) =>
  (((imm >> 20) & 1) << 31) |
  (((imm >> 1) & 0x3ff) << 21) |
  (((imm >> 11) & 1) << 20) |
  (((imm >> 12) & 0xff) << 12) |
  (rd << 7) |
  0x6f;

/** Returns 0 (an illegal instruction) for encodings RV32C does not define. */
function expandCompressed(c: number): number {
  const bit = (n: number) => (c >> n) & 1;
  const bits = (hi: number, lo: number) => (c >> lo) & ((1 << (hi - lo + 1)) - 1);
  const f3 = bits(15, 13);
  const rd = bits(11, 7);
  const rs2 = bits(6, 2);
  const rdP = 8 + bits(4, 2);
  const rs1P = 8 + bits(9, 7);
  const imm6 = sext((bit(12) << 5) | bits(6, 2), 6);

  switch (c & 3) {
    case 0:
      if (f3 === 0) {
        const imm = (bits(10, 7) << 6) | (bits(12, 11) << 4) | (bit(5) << 3) | (bit(6) << 2);
        return imm ? encI(imm, 2, 0, rdP, 0x13) : 0;
      }
      if (f3 === 2 || f3 === 6) {
        const imm = (bit(5) << 6) | (bits(12, 10) << 3) | (bit(6) << 2);
        return f3 === 2 ? encI(imm, rs1P, 2, rdP, 0x03) : encS(imm, rdP, rs1P, 2);
      }
      return 0;
    case 1:
      switch (f3) {
        case 0:
          return encI(imm6, rd, 0, rd, 0x13);
        case 1:
        case 5: {
          const imm = sext(
            (bit(12) << 11) |
              (bit(8) << 10) |
              (bits(10, 9) << 8) |
              (bit(6) << 7) |
              (bit(7) << 6) |
              (bit(2) << 5) |
              (bit(11) << 4) |
              (bits(5, 3) << 1),
            12,
          );
          return encJ(imm, f3 === 1 ? 1 : 0);
        }
        case 2:
          return encI(imm6, 0, 0, rd, 0x13);
        case 3:
          if (rd === 2) {
            const imm = sext((bit(12) << 9) | (bits(4, 3) << 7) | (bit(5) << 6) | (bit(2) << 5) | (bit(6) << 4), 10);
            return imm ? encI(imm, 2, 0, 2, 0x13) : 0;
          }
          return imm6 ? ((imm6 & 0xfffff) << 12) | (rd << 7) | 0x37 : 0;
        case 4: {
          const shamt = bits(6, 2);
          switch (bits(11, 10)) {
            case 0:
              return encI(shamt, rs1P, 5, rs1P, 0x13);
            case 1:
              return encI(shamt | 0x400, rs1P, 5, rs1P, 0x13);
            case 2:
              return encI(imm6, rs1P, 7, rs1P, 0x13);
            default:
              if (bit(12)) return 0;
              return [
                encR(0x20, rdP, rs1P, 0, rs1P),
                encR(0, rdP, rs1P, 4, rs1P),
                encR(0, rdP, rs1P, 6, rs1P),
                encR(0, rdP, rs1P, 7, rs1P),
              ][bits(6, 5)];
          }
        }
        default: {
          const imm = sext(
            (bit(12) << 8) | (bits(6, 5) << 6) | (bit(2) << 5) | (bits(11, 10) << 3) | (bits(4, 3) << 1),
            9,
          );
          return encB(imm, 0, rs1P, f3 === 6 ? 0 : 1);
        }
      }
    case 2:
      switch (f3) {
        case 0:
          return encI(bits(6, 2), rd, 1, rd, 0x13);
        case 2:
          return rd ? encI((bits(3, 2) << 6) | (bit(12) << 5) | (bits(6, 4) << 2), 2, 2, rd, 0x03) : 0;
        case 4:
          if (!bit(12)) return rs2 ? encR(0, rs2, 0, 0, rd) : rd ? encI(0, rd, 0, 0, 0x67) : 0;
          if (rs2) return encR(0, rs2, rd, 0, rd);
          return rd ? encI(0, rd, 0, 1, 0x67) : 0x00100073;
        case 6:
          return encS((bits(8, 7) << 6) | (bits(12, 9) << 2), rs2, 2, 2);
        default:
          return 0;
      }
  }
  return 0;
}

interface PwmChannel {
  pin: number;
  period: number;
  high: number;
  /** Cycle at which the current period began. */
  start: number;
  /** Cycle of the next edge. */
  next: number;
}

export class Esp32Core implements McuCore {
  private readonly cyclesPerTick: number;
  private readonly bitCycles: number;
  private readonly bitHigh: number[];
  fault: string | null = null;

  private readonly x = new Int32Array(32);
  private pc = FLASH_BASE;
  private cycles = 0;
  /** While this is in the future the processor is asleep in WFI. */
  private wake = 0;
  private changed = false;

  private readonly flash: Uint8Array;
  private readonly flash16: Uint16Array;
  private readonly decoded: Int32Array;
  private readonly length: Uint8Array;
  private readonly ram = new Uint8Array(RAM_SIZE);
  private readonly ram32 = new Int32Array(this.ram.buffer);

  private gpioOut = 0;
  private gpioEnable = 0;
  private gpioIn = 0;
  private readonly iomux = new Int32Array(PIN_COUNT);
  private target = 0;
  private timerLatch = 0;
  private readonly analog = new Float64Array(PIN_COUNT);
  private analogRef = 3.3;
  private adcResult = 0;
  private readonly rx: number[] = [];
  private readonly pwm: PwmChannel[] = Array.from({ length: PWM_CHANNELS }, () => ({
    pin: -1,
    period: 0,
    high: 0,
    start: 0,
    next: Infinity,
  }));
  private pwmMask = 0;
  private pwmLevel = 0;
  private nextEvent = Infinity;
  /** Pulse-train transmitter: sends queued bytes as WS2812-timed pulses on one pin. */
  private txQueue: number[] = [];
  private txData: number[] = [];
  private txPin = -1;
  private txBit = 0;
  private txStart = 0;
  private txNext = Infinity;
  private txMask = 0;
  private txLevel = 0;

  constructor(program: Uint8Array, private serialOut: (byte: number) => void, readonly clockHz = 160_000_000) {
    this.cyclesPerTick = clockHz / TIMER_HZ;
    this.bitCycles = Math.round(BIT_SECONDS * clockHz);
    this.bitHigh = BIT_HIGH_SECONDS.map((s) => Math.round(s * clockHz));
    this.flash = new Uint8Array(FLASH_SIZE);
    this.flash.set(program.subarray(0, FLASH_SIZE));
    this.flash16 = new Uint16Array(this.flash.buffer);
    this.decoded = new Int32Array(FLASH_SIZE >> 1);
    this.length = new Uint8Array(FLASH_SIZE >> 1);
  }

  // ------------------------------------------------------------- McuCore

  run(budget: number): number {
    const start = this.cycles;
    const end = start + budget;
    this.changed = false;
    while (this.cycles < end && !this.changed) {
      if (this.fault) {
        this.cycles = end;
        break;
      }
      const limit = Math.min(end, this.nextEvent);
      if (this.wake > this.cycles) this.cycles = Math.min(this.wake, limit);
      else this.execute(limit);
      if (this.cycles >= this.nextEvent) this.timedEdges();
    }
    return this.cycles - start;
  }

  pinState(pin: number): PinState {
    const mask = 1 << pin;
    if (this.gpioEnable & mask) {
      const level = this.pwmMask & mask ? this.pwmLevel : this.txMask & mask ? this.txLevel : this.gpioOut;
      return level & mask ? PinState.High : PinState.Low;
    }
    const mux = this.iomux[pin];
    return mux & 0x100 ? PinState.InputPullUp : mux & 0x80 ? PinState.InputPullDown : PinState.Input;
  }

  setInput(pin: number, high: boolean) {
    if (high) this.gpioIn |= 1 << pin;
    else this.gpioIn &= ~(1 << pin);
  }

  setAnalog(channel: number, volts: number, reference: number) {
    this.analog[channel] = volts;
    this.analogRef = reference;
  }

  serialWrite(byte: number) {
    if (this.rx.length < 128) this.rx.push(byte);
  }

  // ----------------------------------------------------------------- CPU

  private crash(message: string) {
    this.fault = `${message} at 0x${this.pc.toString(16)}`;
  }

  private execute(limit: number) {
    const x = this.x;
    while (this.cycles < limit) {
      const pc = this.pc;
      const offset = (pc - FLASH_BASE) >>> 0;
      if (offset >= FLASH_SIZE - 4 || pc & 1) return this.crash('jumped outside the program');
      const slot = offset >>> 1;
      let inst = this.decoded[slot];
      let len = this.length[slot];
      if (len === 0) {
        const low = this.flash16[slot];
        if ((low & 3) === 3) {
          inst = low | (this.flash16[slot + 1] << 16);
          len = 4;
        } else {
          inst = expandCompressed(low);
          len = 2;
        }
        this.decoded[slot] = inst;
        this.length[slot] = len;
      }

      this.cycles++;
      let next = pc + len;
      const rd = (inst >>> 7) & 31;
      const rs1 = (inst >>> 15) & 31;
      const rs2 = (inst >>> 20) & 31;
      const f3 = (inst >>> 12) & 7;

      switch (inst & 0x7f) {
        case 0x37:
          x[rd] = inst & 0xfffff000;
          break;
        case 0x17:
          x[rd] = pc + (inst & 0xfffff000);
          break;
        case 0x6f: {
          const imm = ((inst >> 31) << 20) | (inst & 0xff000) | ((inst >>> 9) & 0x800) | ((inst >>> 20) & 0x7fe);
          x[rd] = next;
          next = pc + imm;
          break;
        }
        case 0x67: {
          const to = (x[rs1] + (inst >> 20)) & ~1;
          x[rd] = next;
          next = to >>> 0;
          break;
        }
        case 0x63: {
          const a = x[rs1];
          const b = x[rs2];
          let take: boolean;
          switch (f3) {
            case 0:
              take = a === b;
              break;
            case 1:
              take = a !== b;
              break;
            case 4:
              take = a < b;
              break;
            case 5:
              take = a >= b;
              break;
            case 6:
              take = a >>> 0 < b >>> 0;
              break;
            case 7:
              take = a >>> 0 >= b >>> 0;
              break;
            default:
              return this.crash('illegal instruction');
          }
          if (take) {
            next =
              pc +
              (((inst >> 31) << 12) | ((inst << 4) & 0x800) | ((inst >>> 20) & 0x7e0) | ((inst >>> 7) & 0x1e));
          }
          break;
        }
        case 0x03: {
          const addr = (x[rs1] + (inst >> 20)) >>> 0;
          switch (f3) {
            case 0:
              x[rd] = (this.read8(addr) << 24) >> 24;
              break;
            case 1:
              x[rd] = ((this.read8(addr) | (this.read8(addr + 1) << 8)) << 16) >> 16;
              break;
            case 2:
              x[rd] = this.read32(addr);
              break;
            case 4:
              x[rd] = this.read8(addr);
              break;
            case 5:
              x[rd] = this.read8(addr) | (this.read8(addr + 1) << 8);
              break;
            default:
              return this.crash('illegal instruction');
          }
          break;
        }
        case 0x23: {
          const addr = (x[rs1] + (((inst >> 25) << 5) | ((inst >>> 7) & 31))) >>> 0;
          const value = x[rs2];
          if (f3 === 2) this.write32(addr, value);
          else if (f3 === 0) this.write8(addr, value);
          else if (f3 === 1) {
            this.write8(addr, value);
            this.write8(addr + 1, value >> 8);
          } else return this.crash('illegal instruction');
          break;
        }
        case 0x13: {
          const a = x[rs1];
          const imm = inst >> 20;
          switch (f3) {
            case 0:
              x[rd] = a + imm;
              break;
            case 1:
              x[rd] = a << rs2;
              break;
            case 2:
              x[rd] = a < imm ? 1 : 0;
              break;
            case 3:
              x[rd] = a >>> 0 < imm >>> 0 ? 1 : 0;
              break;
            case 4:
              x[rd] = a ^ imm;
              break;
            case 5:
              x[rd] = inst & 0x40000000 ? a >> rs2 : a >>> rs2;
              break;
            case 6:
              x[rd] = a | imm;
              break;
            default:
              x[rd] = a & imm;
          }
          break;
        }
        case 0x33: {
          const a = x[rs1];
          const b = x[rs2];
          const f7 = inst >>> 25;
          if (f7 === 1) {
            switch (f3) {
              case 0:
                x[rd] = Math.imul(a, b);
                break;
              case 1:
                x[rd] = Number((BigInt(a) * BigInt(b)) >> 32n);
                break;
              case 2:
                x[rd] = Number((BigInt(a) * BigInt(b >>> 0)) >> 32n);
                break;
              case 3:
                x[rd] = Number((BigInt(a >>> 0) * BigInt(b >>> 0)) >> 32n);
                break;
              case 4:
                x[rd] = b === 0 ? -1 : a === -0x80000000 && b === -1 ? a : (a / b) | 0;
                break;
              case 5:
                x[rd] = b === 0 ? -1 : ((a >>> 0) / (b >>> 0)) | 0;
                break;
              case 6:
                x[rd] = b === 0 ? a : a === -0x80000000 && b === -1 ? 0 : a % b;
                break;
              default:
                x[rd] = b === 0 ? a : (a >>> 0) % (b >>> 0) | 0;
            }
          } else {
            switch (f3) {
              case 0:
                x[rd] = f7 ? a - b : a + b;
                break;
              case 1:
                x[rd] = a << (b & 31);
                break;
              case 2:
                x[rd] = a < b ? 1 : 0;
                break;
              case 3:
                x[rd] = a >>> 0 < b >>> 0 ? 1 : 0;
                break;
              case 4:
                x[rd] = a ^ b;
                break;
              case 5:
                x[rd] = f7 ? a >> (b & 31) : a >>> (b & 31);
                break;
              case 6:
                x[rd] = a | b;
                break;
              default:
                x[rd] = a & b;
            }
          }
          break;
        }
        case 0x0f:
          break;
        case 0x73:
          if (inst === WFI) {
            // Sleep until the SYSTIMER alarm, as the idle task does on real hardware.
            const at = this.target * this.cyclesPerTick;
            if (at > this.cycles) this.wake = at;
          } else if (f3 === 0) {
            return this.crash('the program stopped');
          } else {
            x[rd] = 0; // CSRs are not modelled
          }
          break;
        default:
          return this.crash('illegal instruction');
      }

      x[0] = 0;
      this.pc = next >>> 0;
      if (this.changed || this.fault || this.wake > this.cycles) return;
    }
  }

  // -------------------------------------------------------------- memory

  private read8(addr: number): number {
    const r = (addr - RAM_BASE) >>> 0;
    if (r < RAM_SIZE) return this.ram[r];
    const f = (addr - FLASH_BASE) >>> 0;
    if (f < FLASH_SIZE) return this.flash[f];
    return (this.read32(addr & ~3) >>> ((addr & 3) * 8)) & 0xff;
  }

  private read32(addr: number): number {
    const r = (addr - RAM_BASE) >>> 0;
    if (r < RAM_SIZE - 3) {
      if ((r & 3) === 0) return this.ram32[r >> 2];
      const m = this.ram;
      return m[r] | (m[r + 1] << 8) | (m[r + 2] << 16) | (m[r + 3] << 24);
    }
    const f = (addr - FLASH_BASE) >>> 0;
    if (f < FLASH_SIZE - 3) {
      const m = this.flash;
      return m[f] | (m[f + 1] << 8) | (m[f + 2] << 16) | (m[f + 3] << 24);
    }
    if (addr >= 0x60000000 && addr < 0x60100000) return this.readRegister(addr);
    this.crash(`read from invalid address 0x${addr.toString(16)}`);
    return 0;
  }

  private write8(addr: number, value: number) {
    const r = (addr - RAM_BASE) >>> 0;
    if (r < RAM_SIZE) this.ram[r] = value;
    else this.write32(addr, value & 0xff);
  }

  private write32(addr: number, value: number) {
    const r = (addr - RAM_BASE) >>> 0;
    if (r < RAM_SIZE - 3) {
      if ((r & 3) === 0) {
        this.ram32[r >> 2] = value;
      } else {
        const m = this.ram;
        m[r] = value;
        m[r + 1] = value >> 8;
        m[r + 2] = value >> 16;
        m[r + 3] = value >> 24;
      }
    } else if (addr >= 0x60000000 && addr < 0x60100000) {
      this.writeRegister(addr, value);
    } else {
      this.crash(`write to invalid address 0x${addr.toString(16)}`);
    }
  }

  // --------------------------------------------------------- peripherals

  private ticks(): number {
    return Math.floor(this.cycles / this.cyclesPerTick);
  }

  private readRegister(addr: number): number {
    switch (addr) {
      case UART0: // FIFO
        return this.rx.shift() ?? 0;
      case UART0 + 0x1c: // STATUS: receive FIFO count; the transmit FIFO is always empty
        return this.rx.length;
      case GPIO + 0x04:
        return this.gpioOut;
      case GPIO + 0x20:
        return this.gpioEnable;
      case GPIO + 0x3c: {
        // Output pins read back the level they drive.
        const driven =
          (this.gpioOut & ~this.pwmMask & ~this.txMask) | (this.pwmLevel & this.pwmMask) | (this.txLevel & this.txMask);
        return (this.gpioIn & ~this.gpioEnable) | (driven & this.gpioEnable);
      }
      case SYSTIMER + 0x04: // UNIT0_OP: value valid
        return 1 << 29;
      case SYSTIMER + 0x40: // UNIT0_VALUE_HI
        return Math.floor(this.timerLatch / 0x100000000);
      case SYSTIMER + 0x44: // UNIT0_VALUE_LO
        return this.timerLatch % 0x100000000 | 0;
      case ADC + 0x2c:
        return this.adcResult;
      case PULSE + 0x0c: // BUSY
        return this.txMask ? 1 : 0;
    }
    if (addr >= IO_MUX + 4 && addr < IO_MUX + 4 + PIN_COUNT * 4) return this.iomux[(addr - IO_MUX - 4) >> 2];
    return 0;
  }

  private writeRegister(addr: number, value: number) {
    switch (addr) {
      case UART0:
        this.serialOut(value & 0xff);
        return;
      case GPIO + 0x04:
        return this.setGpio(value, this.gpioEnable);
      case GPIO + 0x08:
        return this.setGpio(this.gpioOut | value, this.gpioEnable);
      case GPIO + 0x0c:
        return this.setGpio(this.gpioOut & ~value, this.gpioEnable);
      case GPIO + 0x20:
        return this.setGpio(this.gpioOut, value);
      case GPIO + 0x24:
        return this.setGpio(this.gpioOut, this.gpioEnable | value);
      case GPIO + 0x28:
        return this.setGpio(this.gpioOut, this.gpioEnable & ~value);
      case SYSTIMER + 0x04: // UNIT0_OP: latch the counter
        if (value & (1 << 30)) this.timerLatch = this.ticks();
        return;
      case SYSTIMER + 0x1c: // TARGET0_HI
        this.target = (value >>> 0) * 0x100000000 + (this.target % 0x100000000);
        return;
      case SYSTIMER + 0x20: // TARGET0_LO
        this.target = Math.floor(this.target / 0x100000000) * 0x100000000 + (value >>> 0);
        return;
      case PULSE: // PIN
        this.txPin = value < PIN_COUNT ? value : -1;
        return;
      case PULSE + 0x04: // DATA: queue one byte
        if (this.txQueue.length < 4096) this.txQueue.push(value & 0xff);
        return;
      case PULSE + 0x08: // START
        if (this.txPin >= 0 && this.txQueue.length && !this.txMask) {
          this.txData = this.txQueue;
          this.txQueue = [];
          this.txBit = 0;
          this.txStart = this.cycles;
          this.txMask = 1 << this.txPin;
          this.txLevel = this.txMask;
          this.txNext = this.cycles + this.bitHigh[(this.txData[0] >> 7) & 1];
          this.schedule();
          this.changed = true;
        }
        return;
      case ADC + 0x20: {
        // One-shot conversion, 12 bits across the supply range. The channel is the pin slot.
        const channel = (value >>> 24) & 31;
        const ratio = this.analogRef > 0 ? this.analog[channel] / this.analogRef : 0;
        this.adcResult = Math.max(0, Math.min(4095, Math.round(ratio * 4095)));
        return;
      }
    }
    if (addr >= IO_MUX + 4 && addr < IO_MUX + 4 + PIN_COUNT * 4) {
      const pin = (addr - IO_MUX - 4) >> 2;
      if (this.iomux[pin] !== value) {
        this.iomux[pin] = value;
        this.changed = true;
      }
    } else if (addr >= PWM && addr < PWM + PWM_CHANNELS * 16) {
      this.writePwm((addr - PWM) >> 4, (addr - PWM) & 15, value);
    }
  }

  private setGpio(out: number, enable: number) {
    if (out === this.gpioOut && enable === this.gpioEnable) return;
    this.gpioOut = out;
    this.gpioEnable = enable;
    this.changed = true;
  }

  /** PWM channel registers: +0 pin (0xFF = off), +4 period, +8 high time, both in clock cycles. */
  private writePwm(index: number, reg: number, value: number) {
    const ch = this.pwm[index];
    const was = { pin: ch.pin, period: ch.period, high: ch.high };
    if (reg === 0) ch.pin = value < PIN_COUNT ? value : -1;
    else if (reg === 4) ch.period = value >>> 0;
    else if (reg === 8) ch.high = value >>> 0;
    else return;
    if (ch.pin === was.pin && ch.period === was.period && ch.high === was.high) return;

    // A new duty on a running channel takes effect within the period under way, as on a real timer.
    // Restarting it instead would hold the pin high for as long as a sketch keeps calling analogWrite().
    const running = was.pin >= 0 && was.period > 0 && was.high > 0 && was.high < was.period;
    if (reg === 8 && running && ch.high > 0 && ch.high < ch.period) {
      const mask = 1 << ch.pin;
      if (this.pwmLevel & mask) {
        if (this.cycles - ch.start < ch.high) {
          ch.next = ch.start + ch.high;
        } else {
          this.pwmLevel &= ~mask;
          ch.next = ch.start + ch.period;
          this.changed = true;
        }
      }
      this.schedule();
      return;
    }

    this.pwmMask = 0;
    for (const c of this.pwm) if (c.pin >= 0 && c.period > 0) this.pwmMask |= 1 << c.pin;
    if (ch.pin >= 0 && ch.period > 0) {
      const mask = 1 << ch.pin;
      ch.start = this.cycles;
      if (ch.high > 0) this.pwmLevel |= mask;
      else this.pwmLevel &= ~mask;
      ch.next = ch.high > 0 && ch.high < ch.period ? this.cycles + ch.high : Infinity;
    } else {
      ch.next = Infinity;
    }
    this.schedule();
    this.changed = true;
  }

  private schedule() {
    this.nextEvent = Math.min(this.txNext, ...this.pwm.map((c) => c.next));
  }

  private timedEdges() {
    if (this.txNext <= this.cycles) {
      if (this.txLevel) {
        this.txLevel = 0;
        this.txNext = this.txStart + this.bitCycles;
        this.changed = true;
      } else if (++this.txBit >= this.txData.length * 8) {
        this.txMask = 0;
        this.txNext = Infinity;
        this.changed = true;
      } else {
        const bit = (this.txData[this.txBit >> 3] >> (7 - (this.txBit & 7))) & 1;
        this.txStart += this.bitCycles;
        this.txLevel = this.txMask;
        this.txNext = this.txStart + this.bitHigh[bit];
        this.changed = true;
      }
    }

    for (const ch of this.pwm) {
      if (ch.next > this.cycles) continue;
      const mask = 1 << ch.pin;
      if (this.pwmLevel & mask) {
        this.pwmLevel &= ~mask;
        ch.next = ch.start + ch.period;
      } else {
        this.pwmLevel |= mask;
        ch.start += ch.period;
        ch.next = ch.start + ch.high;
      }
      this.changed = true;
    }
    this.schedule();
  }
}
