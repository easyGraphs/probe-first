// The link between the agent endpoint (mcp.mjs) and an editor tab the user has connected.
//
// While a tab is linked, the agent's tool calls are answered by the tab: it holds the circuit the
// user sees and simulates it. The transport is the one the Home Assistant bridge uses
// (esphome.mjs): the tab keeps an event stream open, which is also its presence, gets calls as
// events and answers each with a POST. One tab at a time; the one that connected last.
//
//   GET  /api/agent/state            is the link offered here, and has the agent a circuit to show
//   GET  /api/agent/events?tab=ID    the stream: { type: 'call', id, tool, args } | { type: 'replaced' }
//   POST /api/agent/reply            { tab, id, result } or { tab, id, error }
//   POST /api/agent/design           { tab, design }: the circuit as it is, kept for when the tab goes
import { isLocal } from './mcp.mjs';

/** A tab compiles and may run for 30 s inside one call; after this it is taken to be stuck. */
const CALL_TIMEOUT_MS = 150_000;
const KEEPALIVE_MS = 20_000;
const MAX_BODY = 16_000_000;

export function createTabLink({ timeoutMs = CALL_TIMEOUT_MS } = {}) {
  /** { id, send, pending: Map<call id, { resolve, reject, timer }> } */
  let tab = null;
  let design = null;
  let calls = 0;
  const watchers = new Set();

  function drop(reason) {
    const gone = tab;
    tab = null;
    if (!gone) return;
    for (const { reject, timer } of gone.pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    const last = design;
    design = null;
    for (const watch of watchers) watch(last);
  }

  return {
    attached: () => !!tab,
    /** Called with the circuit as last seen when the tab goes. */
    onDetach(watch) {
      watchers.add(watch);
    },
    /** Links a tab; `send` delivers an event to it. Returns what to call when its stream closes. */
    attach(id, send) {
      if (tab) {
        tab.send({ type: 'replaced' });
        drop('Another editor tab was connected in place of this one; the call was not finished. Look at the design again.');
      }
      const mine = (tab = { id, send, pending: new Map() });
      return () => {
        if (tab === mine) drop('The editor tab was closed or disconnected during this call. The circuit is now held by the server, as the tab last showed it.');
      };
    },
    /** Has the tab run a tool; resolves with its result. */
    call(tool, args) {
      const to = tab;
      if (!to) return Promise.reject(new Error('No editor tab is connected.'));
      const id = ++calls;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          to.pending.delete(id);
          reject(new Error(`The editor tab did not answer "${tool}" in time. It may be busy or frozen.`));
        }, timeoutMs);
        to.pending.set(id, { resolve, reject, timer });
        to.send({ type: 'call', id, tool, args });
      });
    },
    reply(tabId, id, answer) {
      const waiting = tab?.id === tabId && tab.pending.get(id);
      if (!waiting) return false;
      tab.pending.delete(id);
      clearTimeout(waiting.timer);
      if (typeof answer.error === 'string') waiting.reject(new Error(answer.error));
      else waiting.resolve(answer.result);
      return true;
    },
    saw(tabId, current) {
      if (tab?.id !== tabId) return false;
      design = current;
      return true;
    },
  };
}

/** Connect-style middleware for the tab's side of the link, for pages of this server only. */
export function tabLinkMiddleware(link, { agentDesign = async () => null, local = isLocal } = {}) {
  return function middleware(req, res, next) {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/api/agent/')) return next();
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!local(req)) return json(403, { error: 'Only pages of this server, opened on the machine it runs on, can link to an agent.' });

    if (url.pathname === '/api/agent/state' && req.method === 'GET') {
      return agentDesign().then(
        (design) => json(200, { design }),
        () => json(200, { design: null }),
      );
    }

    if (url.pathname === '/api/agent/events' && req.method === 'GET') {
      const id = url.searchParams.get('tab');
      if (!id) return json(400, { error: 'Missing tab.' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': linked\n\n');
      const detach = link.attach(id, (event) => res.write(`data: ${JSON.stringify(event)}\n\n`));
      const alive = setInterval(() => res.write(': \n\n'), KEEPALIVE_MS);
      req.on('close', () => {
        clearInterval(alive);
        detach();
      });
      return;
    }

    if ((url.pathname === '/api/agent/reply' || url.pathname === '/api/agent/design') && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_BODY) req.destroy();
      });
      req.on('end', () => {
        let message;
        try {
          message = JSON.parse(body);
        } catch {
          return json(400, { error: 'The body is not JSON.' });
        }
        const taken = url.pathname.endsWith('/reply') ? link.reply(message.tab, message.id, message) : link.saw(message.tab, message.design);
        // 410: this tab is no longer the linked one.
        json(taken ? 200 : 410, { ok: taken });
      });
      return;
    }
    json(404, { error: 'Not found.' });
  };
}
