/** How a processor is currently treating one of its I/O pins. */
export enum PinState {
  Low,
  High,
  Input,
  InputPullUp,
  InputPullDown,
}

/**
 * What the electrical model needs from a processor emulator. Implement this
 * to add a chip family; pins are addressed by the index given in McuConfig.
 */
export interface McuCore {
  readonly clockHz: number;
  /** Runs for up to `cycles` clock cycles, returning early if an output pin changed. Returns cycles consumed. */
  run(cycles: number): number;
  pinState(pin: number): PinState;
  setInput(pin: number, high: boolean): void;
  setAnalog(channel: number, volts: number, reference: number): void;
  serialWrite(byte: number): void;
  /** Set if the firmware crashed and the processor stopped. */
  readonly fault?: string | null;
}
