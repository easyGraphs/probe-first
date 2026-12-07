import {
  AVRADC,
  AVRIOPort,
  AVRSPI,
  AVRTWI,
  AVRTimer,
  AVRUSART,
  CPU,
  PinState as AvrPinState,
  adcConfig,
  avrInstruction,
  portBConfig,
  portCConfig,
  portDConfig,
  spiConfig,
  timer0Config,
  timer1Config,
  timer2Config,
  twiConfig,
  usart0Config,
} from 'avr8js';
import { PinState, type McuCore } from '../mcu/core';

const STATE: Record<number, PinState> = {
  [AvrPinState.Low]: PinState.Low,
  [AvrPinState.High]: PinState.High,
  [AvrPinState.Input]: PinState.Input,
  [AvrPinState.InputPullUp]: PinState.InputPullUp,
};

/**
 * ATmega328P at 16 MHz, emulated instruction by instruction with avr8js.
 * Pin index = port * 8 + bit, with ports B, C, D numbered 0, 1, 2.
 */
export class AvrCore implements McuCore {
  readonly clockHz = 16_000_000;
  private readonly cpu: CPU;
  private readonly ports: AVRIOPort[];
  private readonly usart: AVRUSART;
  private readonly adc: AVRADC;
  private pinsChanged = false;
  private rxQueue: number[] = [];

  constructor(program: Uint8Array, onSerial: (byte: number) => void) {
    const cpu = new CPU(new Uint16Array(0x4000));
    new Uint8Array(cpu.progMem.buffer).set(program.subarray(0, 0x8000));
    this.cpu = cpu;
    this.ports = [new AVRIOPort(cpu, portBConfig), new AVRIOPort(cpu, portCConfig), new AVRIOPort(cpu, portDConfig)];
    for (const port of this.ports) port.addListener(() => (this.pinsChanged = true));
    new AVRTimer(cpu, timer0Config);
    new AVRTimer(cpu, timer1Config);
    new AVRTimer(cpu, timer2Config);
    new AVRSPI(cpu, spiConfig, this.clockHz);
    new AVRTWI(cpu, twiConfig, this.clockHz);
    this.adc = new AVRADC(cpu, adcConfig);
    this.usart = new AVRUSART(cpu, usart0Config, this.clockHz);
    this.usart.onByteTransmit = onSerial;
    this.usart.onRxComplete = () => this.pumpRx();
  }

  run(cycles: number): number {
    const { cpu } = this;
    const start = cpu.cycles;
    const end = start + cycles;
    this.pinsChanged = false;
    while (cpu.cycles < end && !this.pinsChanged) {
      avrInstruction(cpu);
      cpu.tick();
    }
    return cpu.cycles - start;
  }

  pinState(pin: number): PinState {
    return STATE[this.ports[pin >> 3].pinState(pin & 7)];
  }

  setInput(pin: number, high: boolean) {
    this.ports[pin >> 3].setPin(pin & 7, high);
  }

  setAnalog(channel: number, volts: number, reference: number) {
    this.adc.channelValues[channel] = volts;
    this.adc.avcc = reference;
  }

  serialWrite(byte: number) {
    this.rxQueue.push(byte);
    this.pumpRx();
  }

  private pumpRx() {
    if (this.rxQueue.length && !this.usart.rxBusy) this.usart.writeByte(this.rxQueue.shift()!);
  }
}
