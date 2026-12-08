import type { Part } from '../../core/types';

type Compiler = (code: string, chip: string) => Promise<string>;
let override: Compiler | null = null;

/**
 * Replaces the compile service, for where there is no page to call it from: the server itself runs
 * simulations for agents and has the compiler at hand. Pass null to restore the service.
 */
export function setCompiler(compiler: Compiler | null) {
  override = compiler;
}

/** Sends a sketch to the dev server's compile service and returns the firmware as Intel HEX. */
export async function compileSketch(code: string, chip: string): Promise<string> {
  if (override) return override(code, chip);
  let res: Response;
  try {
    res = await fetch('/api/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, chip }),
    });
  } catch {
    throw new Error('The compile service could not be reached. Is "npm run dev" still running?');
  }
  if (!res.headers.get('content-type')?.includes('json')) {
    throw new Error('The compile service is not available. Start the app with "npm run dev", or load a .hex file.');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data.hex;
}

/** True if the part's sketch has never been built, or was edited since the last build. */
export const needsBuild = (part: Part) =>
  !!part.params.code && (!part.params.hex || (part.params.builtCode !== undefined && part.params.builtCode !== part.params.code));

/** A ComponentDefinition.prepare hook: builds the sketch before simulating if it is missing or out of date. */
export const prepareFirmware = (chip: string) => async (part: Part) => {
  if (!needsBuild(part)) return null;
  const code = part.params.code;
  return { hex: await compileSketch(code, chip), builtCode: code };
};
