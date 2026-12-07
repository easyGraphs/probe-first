import { useEffect, useRef, useState, type ComponentType } from 'react';
import type { PanelProps } from '../../core/component';
import { compileSketch, needsBuild } from './compile';
import { programSize } from './hex';

type Status = { kind: 'idle' | 'busy' | 'ok' | 'error'; text: string };

export interface FirmwarePanelOptions {
  /** Chip id understood by the compile service. */
  chip: string;
  /** Flash capacity in bytes, for the "x of y" message. */
  flashBytes: number;
  loadFirmware(text: string): Uint8Array;
  /** One-line note about what the toolchain for this chip supports. */
  note?: string;
}

/** Builds the sketch editor, compile/upload controls and serial monitor for a microcontroller. */
export function createFirmwarePanel(options: FirmwarePanelOptions): ComponentType<PanelProps> {
  return function FirmwarePanel({ part, update, serial, running }: PanelProps) {
    const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' });
    const [input, setInput] = useState('');
    const fileRef = useRef<HTMLInputElement>(null);
    const logRef = useRef<HTMLPreElement>(null);

    useEffect(() => {
      const el = logRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, [serial.text]);

    useEffect(() => setStatus({ kind: 'idle', text: '' }), [part.id]);

    async function compile() {
      setStatus({ kind: 'busy', text: 'Compiling…' });
      try {
        const code = part.params.code;
        const hex = await compileSketch(code, options.chip);
        const bytes = programSize(options.loadFirmware(hex));
        update({ hex, builtCode: code });
        setStatus({ kind: 'ok', text: `Uploaded — ${bytes} bytes of ${options.flashBytes}.` });
      } catch (e) {
        setStatus({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
      }
    }

    async function loadHex(file: File) {
      try {
        const hex = await file.text();
        options.loadFirmware(hex);
        update({ hex, builtCode: part.params.code });
        setStatus({ kind: 'ok', text: `Loaded ${file.name}.` });
      } catch (e) {
        setStatus({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
      }
    }

    function send() {
      if (!input) return;
      serial.send(input + '\n');
      setInput('');
    }

    return (
      <div className="firmware">
        <div className="section-title">Firmware (Arduino C++)</div>
        {options.note && <p className="muted">{options.note}</p>}
        <textarea
          className="code"
          spellCheck={false}
          value={part.params.code ?? ''}
          onChange={(e) => update({ code: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              const el = e.currentTarget;
              const { selectionStart: s, selectionEnd: end, value } = el;
              update({ code: value.slice(0, s) + '  ' + value.slice(end) });
              requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
            }
          }}
        />
        <div className="row">
          <button className="primary" onClick={compile} disabled={status.kind === 'busy'}>
            Compile &amp; upload
          </button>
          <button onClick={() => fileRef.current?.click()}>Load .hex…</button>
          <input
            ref={fileRef}
            type="file"
            accept=".hex"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) loadHex(file);
              e.target.value = '';
            }}
          />
        </div>
        {status.text && <pre className={`status ${status.kind}`}>{status.text}</pre>}
        {!status.text && needsBuild(part) && (
          <pre className="status">
            {part.params.hex ? 'Edited since the last upload.' : 'Not uploaded yet.'} It is compiled automatically when you
            press Simulate.
          </pre>
        )}

        <div className="section-title">Serial monitor</div>
        <pre className="serial" ref={logRef}>
          {serial.text || (running ? '' : 'Output appears here while the simulation runs.')}
        </pre>
        <div className="row">
          <input
            className="grow"
            placeholder="Send to the chip…"
            value={input}
            disabled={!running}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
          />
          <button onClick={send} disabled={!running}>
            Send
          </button>
        </div>
      </div>
    );
  };
}
