// Pre-compiles the example sketches so they run without a compiler at hand.
// Usage: npm run build:examples
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { compileSketch } from '../server/compile.mjs';

const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const { EXAMPLES } = await vite.ssrLoadModule('/src/examples.ts');
  const out = {};
  for (const ex of EXAMPLES) {
    if (!ex.sketch) continue; // nothing to compile, e.g. a board configured with ESPHome YAML
    process.stdout.write(`compiling ${ex.id}… `);
    out[ex.id] = await compileSketch(ex.sketch, ex.chip);
    console.log('ok');
  }
  await writeFile(new URL('../src/examples-firmware.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
} finally {
  await vite.close();
}
