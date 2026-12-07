export type Rot = 0 | 1 | 2 | 3;

export interface Pt {
  x: number;
  y: number;
}

export interface Part {
  id: string;
  /** Component type id, as registered with registerComponent(). */
  type: string;
  x: number;
  y: number;
  rot: Rot;
  params: Record<string, any>;
}

export interface PinRef {
  part: string;
  pin: string;
}

export interface Wire {
  id: string;
  a: PinRef;
  b: PinRef;
  /** Optional bend points between the two pins. */
  pts: Pt[];
}

export interface Design {
  parts: Part[];
  wires: Wire[];
}
