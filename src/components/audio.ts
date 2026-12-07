import { useEffect, useRef } from 'react';

let context: AudioContext | null = null;

/**
 * Plays a square-wave tone through the computer's speakers while `frequency`
 * is a number, for parts that make sound. Silent when it is null.
 */
export function useTone(frequency: number | null) {
  const voice = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const hz = frequency === null ? null : Math.round(Math.min(Math.max(frequency, 30), 12_000));

  useEffect(() => {
    if (hz === null) {
      if (voice.current && context) voice.current.gain.gain.setTargetAtTime(0, context.currentTime, 0.004);
      return;
    }
    try {
      context ??= new AudioContext();
      if (context.state === 'suspended') void context.resume();
      if (!voice.current) {
        const osc = context.createOscillator();
        const gain = context.createGain();
        osc.type = 'square';
        gain.gain.value = 0;
        osc.connect(gain).connect(context.destination);
        osc.start();
        voice.current = { osc, gain };
      }
      voice.current.osc.frequency.setValueAtTime(hz, context.currentTime);
      voice.current.gain.gain.setTargetAtTime(0.035, context.currentTime, 0.004);
    } catch {
      // no audio output available: stay silent
    }
  }, [hz]);

  useEffect(
    () => () => {
      voice.current?.osc.stop();
      voice.current?.gain.disconnect();
      voice.current = null;
    },
    [],
  );
}
