// Production server: the built app from dist/ plus the sketch compiler.
//   PORT          port to listen on (default 8080)
//   MAX_COMPILES  sketches compiled at once; further requests wait (default 2)
//   COMPILE_TIMEOUT_MS  longest one build may run before it is killed (default 20000)
//   ESPHOME_BRIDGE=1    let a Home Assistant on the network reach simulated ESPHome boards (ports 6053 and up).
//                       For a server only you use: every visitor's devices would share those ports.
//   AGENT_ENDPOINT      the MCP endpoint for AI agents (/mcp) and the editor's "Connect an agent":
//                       local (default), container or off; see agent.mjs. For a server only you use:
//                       it runs simulations on this machine and every agent works in the one linked tab.
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { agentMiddleware, agentMode } from './agent.mjs';
import { compileMiddleware, compileSketch, warmUp } from './compile.mjs';
import { esphomeMiddleware } from './esphome.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'dist');
const port = Number(process.env.PORT) || 8080;
const maxCompiles = Math.max(1, Number(process.env.MAX_COMPILES) || 2);
const MAX_WAITING = 20;
const esphome = process.env.ESPHOME_BRIDGE === '1' ? esphomeMiddleware() : null;

// The simulator and the agent's tools, built by the second step of `npm run build`.
const agentCore = join(here, '..', 'dist-server', 'index.js');
const agentAsked = agentMode(process.env.AGENT_ENDPOINT);
const agent = existsSync(agentCore)
  ? agentMiddleware({ mode: agentAsked, loadCore: () => import(pathToFileURL(agentCore).href), compile: compileSketch })
  : null;
console.log(
  agent
    ? `agent endpoint on (${agentAsked}): /mcp`
    : `agent endpoint off${agentAsked === 'off' ? '' : ': dist-server/ is missing, run "npm run build"'}`,
);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.woff2': 'font/woff2',
};

// Not ready for traffic until the compiler cache is warm (or warming it has failed for good).
let ready = false;
const started = Date.now();
warmUp()
  .then(() => console.log(`compiler cache warmed in ${((Date.now() - started) / 1000).toFixed(1)} s`))
  .catch((e) => console.error(`compiler warm-up failed: ${e.message}`))
  .finally(() => (ready = true));

// Compiling is the only expensive request, so it is the only one that queues.
let compiling = 0;
const waiting = [];
function compile(req, res) {
  if (compiling >= maxCompiles) {
    if (waiting.length >= MAX_WAITING) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' });
      res.end(JSON.stringify({ error: 'The compiler is busy. Try again in a few seconds.' }));
      return;
    }
    waiting.push(() => compile(req, res));
    return;
  }
  compiling++;
  res.once('close', () => {
    compiling--;
    waiting.shift()?.();
  });
  compileMiddleware(req, res, () => res.end());
}

async function sendFile(req, res, path) {
  const file = normalize(join(root, path));
  if (file !== root && !file.startsWith(root + sep)) return false;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return false;
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Content-Length': info.size,
    // Vite puts a content hash in every file name under assets/, so those never change.
    'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
  return true;
}

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/healthz' || path === '/readyz') {
      const ok = path === '/healthz' || ready;
      res.writeHead(ok ? 200 : 503, { 'Content-Type': 'text/plain' });
      res.end(ok ? 'ok' : 'warming up');
    } else if (path === '/api/compile' && req.method === 'POST') {
      compile(req, res);
    } else if (esphome && path.startsWith('/api/esphome/')) {
      esphome(req, res, () => res.writeHead(404).end());
    } else if (agent && (path === '/mcp' || path.startsWith('/api/agent/'))) {
      agent(req, res, () => res.writeHead(404).end());
    } else if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
    } else if (!(await sendFile(req, res, path === '/' ? '/index.html' : path))) {
      // Unknown paths without an extension get the app; missing files are a plain 404.
      if (extname(path) || !(await sendFile(req, res, '/index.html'))) res.writeHead(404).end('Not found');
    }
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});

server.listen(port, () => console.log(`probe-first listening on :${port}`));

// Kubernetes sends SIGTERM before removing the pod: finish requests in flight, then exit.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 25_000).unref();
  });
}
