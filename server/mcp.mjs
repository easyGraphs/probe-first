// Lets an AI agent build, run and measure circuits: a Model Context Protocol endpoint at /mcp.
//
// It speaks MCP's "streamable HTTP" transport in its plainest form: every request is a POST with a
// JSON-RPC message and gets a JSON answer. Nothing is pushed from the server, so there is no event
// stream. Each client session works on its own circuit, held in memory by a Workspace
// (src/agent/workspace.ts), which is where the tools are implemented; this file is only protocol.
//
// The endpoint answers the machine it runs on and nobody else: it can start the compiler, and
// circuits are simulated here, on this machine's processor.
import { randomUUID } from 'node:crypto';

/** Protocol revisions this endpoint can speak, newest first. */
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_SESSIONS = 16;
const IDLE_MS = 60 * 60 * 1000;
const MAX_BODY = 2_000_000;

const INSTRUCTIONS = `Probe First simulates electronic circuits around microcontrollers. Build a circuit with "edit", then "run" it and "measure".
- Look parts up with "find_parts" before adding them: type ids, pin ids and parameter names must be exact.
- Pins are written Part.Pin, for example U1.D13; a chip's pin may be named by its id or by what is printed beside it. A circuit needs a "gnd" part.
- A button press, a pot position or a sensor reading is a parameter of that part: change it with a "set" operation, also while the simulation runs.
- Give a microcontroller its sketch with "set_firmware", which builds it and returns compiler errors. To test behaviour over time, use the "script" of "run": press a button at 0.2 s, read a pin at 0.5 s, all in one call.
- The user may connect their editor tab at any time. From then on you work on the circuit in that tab, live: they see each edit, can undo it, and edit alongside you; "run" then takes real time. "get_design" says where the circuit is and lists what the user changed. When they connect or disconnect the circuit may be a different one, so look again rather than assume.
- Positions on the canvas are chosen for you: a new part goes beside the pin it is connected to in the same edit, so add a part and its connections together. Give each place that needs ground or a supply its own "gnd" or "vcc" part, as on a drawn schematic, rather than running every wire to one symbol.
- A run that looks fine is not proof that hardware is safe: the models leave out heating, breakdown voltages and much of what chips do at their limits.`;

const pin = { type: 'string', description: 'A pin, written Part.Pin, e.g. U1.D13' };

export const TOOLS = [
  {
    name: 'find_parts',
    description:
      'The component library. Without arguments: every part type on one line. With "query" (words matched against type, name, category and description) or exact "types": pins and parameters of the matches.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, types: { type: 'array', items: { type: 'string' } } },
    },
  },
  {
    name: 'get_design',
    description:
      'The circuit as it is now: parts with their parameters, nets (which pins are joined), wiring warnings, whether it is simulating, where it lives (an editor tab the user is watching, or this server), and "changedByUser": what the user changed in the editor since your last look.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'edit',
    description:
      'Changes the circuit with a list of operations, applied in order, all or none; an error names the failing step. Returns the ids of added parts and wiring warnings. A running simulation continues with the changed circuit.',
    inputSchema: {
      type: 'object',
      required: ['operations'],
      properties: {
        operations: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['op'],
            properties: {
              op: {
                type: 'string',
                enum: ['add', 'remove', 'set', 'connect', 'disconnect', 'rename'],
                description:
                  'add: type, optional id and params. remove: part. set: part, params. connect: a, b. disconnect: a and b, or only a for every wire at that pin. rename: part, to.',
              },
              type: { type: 'string', description: 'add: part type id from find_parts' },
              id: { type: 'string', description: 'add: name for the new part; chosen for you if left out (R1, U1...)' },
              part: { type: 'string', description: 'remove, set, rename: the part id' },
              params: { type: 'object', description: 'add, set: parameter values; numbers may be written "4.7k", "100n"' },
              a: pin,
              b: pin,
              to: { type: 'string', description: 'rename: the new id' },
            },
          },
        },
      },
    },
  },
  {
    name: 'tidy',
    description:
      'Arranges the whole circuit afresh: every part may move and every wire is routed again. The circuit itself does not change. Use it when the sheet has become hard to read; edits alone never move what is already placed. Returns how many layout faults remain (wires through parts, wires of different nets on top of each other, overlapping parts).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'picture',
    description:
      'The circuit drawn as an SVG image, as the editor shows it; while simulating, wires are coloured by voltage and parts show their state. Returned as SVG text: save it to a .svg file to show it to a person. Set "as" to "image" for an image result, if you can view SVG images.',
    inputSchema: { type: 'object', properties: { as: { type: 'string', enum: ['text', 'image'] } } },
    content: (svg, args) =>
      args.as === 'image'
        ? { type: 'image', mimeType: 'image/svg+xml', data: Buffer.from(svg, 'utf8').toString('base64') }
        : { type: 'resource', resource: { uri: 'probe-first://circuit.svg', mimeType: 'image/svg+xml', text: svg } },
  },
  {
    name: 'set_firmware',
    description:
      'Replaces the firmware source of a microcontroller (an Arduino sketch, or the ESPHome configuration of a board set to ESPHome) and builds it at once. A build error is returned in full, with the source kept. A running board restarts with the new firmware.',
    inputSchema: {
      type: 'object',
      required: ['part', 'source'],
      properties: { part: { type: 'string', description: 'The microcontroller, e.g. U1' }, source: { type: 'string', description: 'The whole source text' } },
    },
  },
  {
    name: 'simulate',
    description: 'Starts, stops or resets the simulation. Start compiles sketches that are new or edited; a compile error is returned.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: { action: { type: 'string', enum: ['start', 'stop', 'reset'] } },
    },
  },
  {
    name: 'run',
    description:
      'Advances the simulation by a number of simulated seconds (up to 60), starting it if needed. "send" types text into serial consoles first. "script" does things at moments of the run, each step with "at" (seconds from its start) and one or more of: "set" (operate a part: press a button, turn a pot, change a sensor reading), "send" (serial text), "measure" (a reading as the measure tool gives it, returned in "measurements"). Returns the simulated time, says so if it had to stop early, and "limits": ratings of real parts that were exceeded at any of about twenty moments checked, such as an LED over its current or a chip pin over its supply. Only resistors, LEDs, transistors and microcontrollers have ratings so far, and a short spike between two checks is missed, so an empty list is not proof.',
    inputSchema: {
      type: 'object',
      required: ['seconds'],
      properties: {
        seconds: { type: 'number', exclusiveMinimum: 0, maximum: 60 },
        send: {
          type: 'array',
          items: { type: 'object', required: ['part', 'text'], properties: { part: { type: 'string' }, text: { type: 'string' } } },
        },
        script: {
          type: 'array',
          items: {
            type: 'object',
            required: ['at'],
            properties: {
              at: { type: 'number', minimum: 0, description: 'Seconds from the start of this run' },
              set: { type: 'object', required: ['part', 'params'], properties: { part: { type: 'string' }, params: { type: 'object' } } },
              send: { type: 'object', required: ['part', 'text'], properties: { part: { type: 'string' }, text: { type: 'string' } } },
              measure: {
                type: 'object',
                properties: { pins: { type: 'array', items: pin }, parts: { type: 'array', items: { type: 'string' } }, window: { type: 'number' } },
              },
            },
          },
        },
      },
    },
  },
  {
    name: 'measure',
    description:
      'Reads the running circuit. "pins": voltages against ground. "parts": what each shows (LED current, motor speed, chip status, a probe\'s min, max, mean, frequency and duty), its power in watts and its serial output. With neither: every part that has something to show. For a current, put an "ammeter" part in the path.',
    inputSchema: {
      type: 'object',
      properties: {
        pins: { type: 'array', items: pin },
        parts: { type: 'array', items: { type: 'string' } },
        window: { type: 'number', exclusiveMinimum: 0, description: 'Seconds back over which a probe\'s signal is summed up. Default 0.05; use more for slow signals.' },
      },
    },
  },
  {
    name: 'export_design',
    description: 'The circuit as the JSON the editor imports and exports. Save it to a file to keep it.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'import_design',
    description: 'Replaces the circuit with a design in the editor\'s JSON format (an object, or its text). Stops a running simulation.',
    inputSchema: { type: 'object', required: ['design'], properties: { design: { description: 'The design object or its JSON text' } } },
  },
];

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * True for a request made on this machine by a program, or by a page this server served. The Host
 * check stops a page on another site that has pointed its own name at 127.0.0.1.
 *
 * `anyAddress` is for a server inside a container, where every request arrives from the container
 * network and the address says nothing. What is left is the name the caller used, so the port has
 * to be published on the machine only (docker run -p 127.0.0.1:8080:8080): a caller elsewhere on
 * the network can claim any name.
 */
export function isLocal(req, { anyAddress = false } = {}) {
  if (!anyAddress && !LOOPBACK.has(req.socket.remoteAddress ?? '')) return false;
  const host = URL.parse(`http://${req.headers.host ?? ''}`);
  if (!host || !LOCAL_NAMES.has(host.hostname)) return false;
  const origin = req.headers.origin;
  return origin === undefined || URL.parse(origin)?.host === host.host;
}

/**
 * The protocol, without HTTP: give it a JSON-RPC message and the session id that came with it.
 * `createWorkspace` makes the circuit for a new session. Returns { status, body?, session? }.
 */
export function createMcp({ createWorkspace, version = '0.0.0', link = null }) {
  /** session id -> { workspace, used, queue } */
  const sessions = new Map();

  // When the tab goes, every session carries on with the circuit as the tab last showed it.
  link?.onDetach((design) => {
    if (!design) return;
    for (const s of sessions.values()) {
      s.queue = s.queue.then(() => s.workspace.call('import_design', { design })).catch(() => {});
    }
  });

  function expire() {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.used > IDLE_MS) sessions.delete(id);
  }

  async function callTool(session, name, args) {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return { isError: true, content: [{ type: 'text', text: `There is no tool "${name}".` }] };
    // With an editor tab linked, the tab's circuit is the one worked on, and the tab answers.
    // Otherwise one call at a time per circuit: a run in progress must not have it edited mid-step.
    const turn = link?.attached()
      ? link.call(name, args ?? {})
      : session.queue.then(() => session.workspace.call(name, args ?? {}));
    session.queue = turn.catch(() => {});
    try {
      const result = await turn;
      return { content: [tool.content ? tool.content(result, args ?? {}) : { type: 'text', text: JSON.stringify(result) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] };
    }
  }

  async function answer(message, session) {
    const { id, method, params } = message;
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS.map(({ content, ...tool }) => tool) });
      case 'tools/call':
        return ok(await callTool(session, params?.name, params?.arguments));
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  }

  return {
    sessions,
    /** The circuit of the session used last, for a tab that is about to connect; null if it is empty. */
    async latestDesign() {
      const latest = [...sessions.values()].sort((a, b) => b.used - a.used)[0];
      if (!latest) return null;
      const design = await latest.queue.then(() => latest.workspace.call('export_design'));
      return design.parts.length ? design : null;
    },
    async handle(message, sessionId) {
      const fail = (status, code, text) => ({ status, body: { jsonrpc: '2.0', id: message?.id ?? null, error: { code, message: text } } });
      if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') {
        return fail(400, -32600, 'Expected one JSON-RPC 2.0 message.');
      }
      const isRequest = message.method !== undefined && message.id !== undefined;

      if (message.method === 'initialize') {
        expire();
        if (sessions.size >= MAX_SESSIONS) return fail(503, -32000, 'Too many sessions are open. Try again later.');
        const asked = message.params?.protocolVersion;
        const session = randomUUID();
        sessions.set(session, { workspace: await createWorkspace(), used: Date.now(), queue: Promise.resolve() });
        return {
          status: 200,
          session,
          body: {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
              capabilities: { tools: {} },
              serverInfo: { name: 'probe-first', title: 'Probe First', version },
              instructions: INSTRUCTIONS,
            },
          },
        };
      }

      const state = sessions.get(sessionId);
      // The answer a client takes as "start a new session".
      if (!state) return fail(sessionId ? 404 : 400, -32001, sessionId ? 'Session not found.' : 'Missing Mcp-Session-Id header.');
      state.used = Date.now();
      // Notifications and responses need no answer.
      if (!isRequest) return { status: 202 };
      return { status: 200, body: await answer(message, state) };
    },
    end(sessionId) {
      return sessions.delete(sessionId);
    },
  };
}

/**
 * Connect-style middleware serving `mcp` (from createMcp) at /mcp, to this machine only; `local`
 * decides what counts as that.
 */
export function mcpMiddleware(mcp, { local = isLocal } = {}) {
  return function middleware(req, res, next) {
    if (new URL(req.url, 'http://x').pathname !== '/mcp') return next();
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { ...(body && { 'Content-Type': 'application/json' }), ...headers });
      res.end(body ? JSON.stringify(body) : undefined);
    };
    if (!local(req)) return send(403, { error: 'The MCP endpoint answers only the machine it runs on.' });
    const sessionId = req.headers['mcp-session-id'];
    if (req.method === 'DELETE') return send(mcp.end(sessionId) ? 200 : 404);
    // GET would open a stream for messages from the server; there are none.
    if (req.method !== 'POST') return send(405, null, { Allow: 'POST, DELETE' });

    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) req.destroy();
    });
    req.on('end', async () => {
      let message;
      try {
        message = JSON.parse(body);
      } catch {
        return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'The body is not JSON.' } });
      }
      try {
        const result = await mcp.handle(message, sessionId);
        send(result.status, result.body, result.session ? { 'Mcp-Session-Id': result.session } : {});
      } catch (e) {
        send(500, { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32603, message: String(e?.message ?? e) } });
      }
    });
  };
}
