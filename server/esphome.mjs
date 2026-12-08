// Makes a board simulated in the browser reachable by Home Assistant as an ESPHome device.
//
// Home Assistant connects *to* an ESPHome device, on TCP port 6053, and a browser tab cannot accept
// connections. So this process listens instead, speaks the ESPHome native API (plaintext frames of
// protobuf messages, see api.proto in esphome/aioesphomeapi) and relays to the page:
//
//   POST /api/esphome/device   the page describes its device and reports every state change
//   GET  /api/esphome/events   server-sent events: commands from Home Assistant, bridge status
//
// A device is online while its page keeps the event stream open. Nothing listens until the first
// device is published. The API is unencrypted and anyone on the network can connect, which is
// acceptable because all they reach is a simulation.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fromOwnPage } from './compile.mjs';

/** The version of ESPHome whose behaviour the simulated components follow. */
const ESPHOME_VERSION = '2025.12.0';
const MAX_DEVICES = 8;
const MAX_ENTITIES = 64;
/** How long a device stays up with no page attached: covers a reload, not a closed tab. */
const LINGER_MS = 4000;

// ---- protobuf, as much of it as these messages need -------------------------------------------

function varint(n) {
  const out = [];
  n >>>= 0;
  while (n > 127) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
  return out;
}
const tag = (field, wire) => varint((field << 3) | wire);
/** Default values are left out, as proto3 does. */
const str = (field, s) => {
  if (!s) return [];
  const bytes = Buffer.from(String(s), 'utf8');
  return [...tag(field, 2), ...varint(bytes.length), ...bytes];
};
const num = (field, n) => (n ? [...tag(field, 0), ...varint(Number(n))] : []);
const fixed32 = (field, n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return [...tag(field, 5), ...b];
};
const float = (field, x) => {
  if (!x) return [];
  const b = Buffer.alloc(4);
  b.writeFloatLE(x);
  return [...tag(field, 5), ...b];
};
const packed = (field, values) => [...tag(field, 2), ...varint(values.length), ...values];

/** A plaintext frame: a zero byte, the payload length, the message type, the payload. */
export function frame(type, ...fields) {
  const payload = fields.flat();
  return Buffer.from([0, ...varint(payload.length), ...varint(type), ...payload]);
}

/** Decodes a payload into { fieldNumber: value }: numbers for varints, Buffers for the rest. */
export function decode(payload) {
  const out = {};
  let i = 0;
  const readVarint = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      if (i >= payload.length || shift > 28) throw new Error('bad varint');
      const byte = payload[i++];
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
  };
  while (i < payload.length) {
    const key = readVarint();
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) out[field] = readVarint();
    else if (wire === 5) (out[field] = payload.subarray(i, i + 4)), (i += 4);
    else if (wire === 1) (out[field] = payload.subarray(i, i + 8)), (i += 8);
    else if (wire === 2) {
      const length = readVarint();
      out[field] = payload.subarray(i, i + length);
      i += length;
    } else throw new Error('bad wire type');
    if (i > payload.length) throw new Error('truncated message');
  }
  return out;
}

/** Splits a byte stream into frames. Calls `onFrame(type, payload)`; throws on a malformed stream. */
export function frameReader(onFrame) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      let i = 0;
      const readVarint = () => {
        let value = 0;
        for (let shift = 0; ; shift += 7) {
          if (i >= buffer.length) return -1;
          if (shift > 21) throw new Error('bad varint');
          const byte = buffer[i++];
          value |= (byte & 127) << shift;
          if (byte < 128) return value;
        }
      };
      if (buffer.length < 3) return;
      if (buffer[i++] !== 0) throw new Error('not a plaintext frame');
      const length = readVarint();
      const type = readVarint();
      if (length < 0 || type < 0) return;
      if (length > 65535) throw new Error('frame too long');
      if (buffer.length < i + length) return;
      const payload = buffer.subarray(i, i + length);
      buffer = buffer.subarray(i + length);
      onFrame(type, payload);
    }
  };
}

// ---- messages ---------------------------------------------------------------------------------

const MSG = {
  helloRequest: 1,
  helloResponse: 2,
  authRequest: 3,
  authResponse: 4,
  disconnectRequest: 5,
  disconnectResponse: 6,
  pingRequest: 7,
  pingResponse: 8,
  deviceInfoRequest: 9,
  deviceInfoResponse: 10,
  listEntitiesRequest: 11,
  listBinarySensor: 12,
  listLight: 15,
  listSensor: 16,
  listSwitch: 17,
  listDone: 19,
  subscribeStates: 20,
  binarySensorState: 21,
  lightState: 24,
  sensorState: 25,
  switchState: 26,
  lightCommand: 32,
  switchCommand: 33,
};

// ColorMode in api.proto.
const COLOR_ON_OFF = 1;
const COLOR_BRIGHTNESS = 3;
const STATE_CLASS_MEASUREMENT = 1;

/** Entity keys are a hash of the object id, as on a real device (FNV-1, 32 bit). */
export function entityKey(id) {
  let hash = 2166136261;
  for (const byte of Buffer.from(id, 'utf8')) hash = (Math.imul(hash, 16777619) ^ byte) >>> 0;
  return hash;
}

function listEntity(e) {
  const common = [str(1, e.id), fixed32(2, entityKey(e.id)), str(3, e.name)];
  switch (e.type) {
    case 'binary_sensor':
      return frame(MSG.listBinarySensor, ...common, str(5, e.deviceClass));
    case 'sensor':
      return frame(
        MSG.listSensor,
        ...common,
        str(6, e.unit),
        num(7, e.decimals),
        str(9, e.deviceClass),
        num(10, STATE_CLASS_MEASUREMENT),
      );
    case 'switch':
      return frame(MSG.listSwitch, ...common);
    case 'light':
      return frame(MSG.listLight, ...common, packed(12, [e.dimmable ? COLOR_BRIGHTNESS : COLOR_ON_OFF]));
  }
}

function stateOf(e, value) {
  const key = fixed32(1, entityKey(e.id));
  const missing = value === null || value === undefined;
  switch (e.type) {
    case 'binary_sensor':
      return frame(MSG.binarySensorState, key, num(2, value ? 1 : 0), num(3, missing ? 1 : 0));
    case 'sensor':
      return frame(MSG.sensorState, key, float(2, missing ? 0 : value), num(3, missing ? 1 : 0));
    case 'switch':
      return frame(MSG.switchState, key, num(2, value ? 1 : 0));
    case 'light':
      return frame(
        MSG.lightState,
        key,
        num(2, value?.state ? 1 : 0),
        float(3, value?.brightness ?? 1),
        num(11, e.dimmable ? COLOR_BRIGHTNESS : COLOR_ON_OFF),
      );
  }
}

/** A locally administered MAC address derived from the device name, so it is the same on every run. */
export function macFor(name) {
  const key = entityKey(`probe-first/${name}`);
  const bytes = [0x02, 0x50, key >>> 24, (key >>> 16) & 255, (key >>> 8) & 255, key & 255];
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
const TYPES = new Set(['binary_sensor', 'sensor', 'switch', 'light']);

/** Checks what a page sent and reduces it to the fields used here. Throws with a readable message. */
export function checkDescription(body) {
  if (!body || typeof body !== 'object') throw new Error('Expected a device description.');
  const name = String(body.name ?? '');
  if (!NAME.test(name)) throw new Error('The device name must be lower-case letters, digits and hyphens, at most 31.');
  if (!Array.isArray(body.entities) || body.entities.length > MAX_ENTITIES) throw new Error('Too many entities.');
  const text = (v, max) => String(v ?? '').slice(0, max);
  const seen = new Set();
  const entities = body.entities.map((e) => {
    const id = text(e?.id, 64);
    if (!TYPES.has(e?.type) || !/^[a-z0-9_]+$/.test(id) || seen.has(id)) throw new Error(`Bad entity "${id}".`);
    seen.add(id);
    return {
      type: e.type,
      id,
      name: text(e.name, 120),
      deviceClass: text(e.deviceClass, 47),
      unit: text(e.unit, 63),
      decimals: Math.max(0, Math.min(6, Number(e.decimals) || 0)),
      dimmable: !!e.dimmable,
    };
  });
  const states = {};
  for (const e of entities) {
    const v = body.states?.[e.id];
    if (e.type === 'light') states[e.id] = { state: !!v?.state, brightness: Math.max(0, Math.min(1, Number(v?.brightness ?? 1))) };
    else if (e.type === 'sensor') states[e.id] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    else if (e.type === 'binary_sensor') states[e.id] = typeof v === 'boolean' ? v : null;
    else states[e.id] = !!v;
  }
  // The page that owns the device; two tabs simulating the same name would overwrite each other's states.
  const session = text(body.session, 40);
  return { name, session, friendlyName: text(body.friendlyName, 120), model: text(body.model, 100), entities, states };
}

/** IPv4 addresses other machines can reach this one on. */
function addresses() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

/**
 * Holds the published devices. `basePort` is the port of the first device; each further device
 * takes the next one. `announce: false` skips mDNS (used by tests, which pass basePort 0 as well).
 */
export function createBridge({ basePort = 6053, announce = true, log = () => {} } = {}) {
  /** name -> device */
  const devices = new Map();

  function status(device) {
    return {
      port: device.port,
      addresses: addresses(),
      clients: [...device.clients].filter((c) => c.ready).length,
      discoverable: !!device.mdns,
    };
  }
  const tellPage = (device, event, data) => {
    for (const send of device.pages) send(event, data);
  };

  function accept(device, socket) {
    const client = { socket, ready: false, subscribed: false };
    device.clients.add(client);
    socket.setNoDelay(true);
    const send = (buffer) => socket.writable && socket.write(buffer);
    const read = frameReader((type, payload) => {
      switch (type) {
        case MSG.helloRequest:
          // API 1.10: recent enough for everything used here, old enough that the client asks for nothing newer.
          send(frame(MSG.helloResponse, num(1, 1), num(2, 10), str(3, 'Probe First simulation'), str(4, device.name)));
          client.ready = true;
          tellPage(device, 'status', status(device));
          break;
        case MSG.authRequest: // only sent by clients older than ESPHome 2026.1
          send(frame(MSG.authResponse));
          break;
        case MSG.disconnectRequest:
          send(frame(MSG.disconnectResponse));
          socket.end();
          break;
        case MSG.pingRequest:
          send(frame(MSG.pingResponse));
          break;
        case MSG.deviceInfoRequest:
          send(
            frame(
              MSG.deviceInfoResponse,
              str(2, device.name),
              str(3, macFor(device.name)),
              str(4, ESPHOME_VERSION),
              str(5, device.since),
              str(6, device.model),
              str(12, 'Probe First'),
              str(13, device.friendlyName),
            ),
          );
          break;
        case MSG.listEntitiesRequest:
          for (const e of device.entities) send(listEntity(e));
          send(frame(MSG.listDone));
          break;
        case MSG.subscribeStates:
          client.subscribed = true;
          for (const e of device.entities) send(stateOf(e, device.states[e.id]));
          break;
        case MSG.switchCommand:
        case MSG.lightCommand: {
          const m = decode(payload);
          const key = m[1]?.readUInt32LE(0);
          const entity = device.entities.find((e) => entityKey(e.id) === key);
          if (!entity) break;
          if (type === MSG.switchCommand && entity.type === 'switch') {
            tellPage(device, 'command', { id: entity.id, state: !!m[2] });
          } else if (type === MSG.lightCommand && entity.type === 'light') {
            const command = { id: entity.id };
            if (m[2]) command.state = !!m[3];
            if (m[4]) command.brightness = m[5] ? m[5].readFloatLE(0) : 0;
            tellPage(device, 'command', command);
          }
          break;
        }
        // Everything else (log and service subscriptions, time) needs no answer.
      }
    });
    socket.on('data', (chunk) => {
      try {
        read(chunk);
      } catch {
        socket.destroy(); // a client that expects encryption, or not an ESPHome client at all
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      device.clients.delete(client);
      tellPage(device, 'status', status(device));
    });
  }

  /** Announces the device over mDNS so Home Assistant offers it by itself. macOS only, for now. */
  function advertise(device) {
    if (!announce || process.platform !== 'darwin') return null;
    try {
      const child = spawn(
        'dns-sd',
        [
          '-R',
          device.name,
          '_esphomelib._tcp',
          'local',
          String(device.port),
          `mac=${macFor(device.name).replaceAll(':', '').toLowerCase()}`,
          `version=${ESPHOME_VERSION}`,
          `friendly_name=${device.friendlyName || device.name}`,
          'platform=ESP32',
          'network=wifi',
        ],
        { stdio: 'ignore' },
      );
      child.on('error', () => (device.mdns = null));
      return child;
    } catch {
      return null;
    }
  }

  function takeDown(device) {
    if (devices.get(device.name) !== device) return;
    devices.delete(device.name);
    clearTimeout(device.linger);
    device.mdns?.kill();
    for (const c of device.clients) c.socket.destroy();
    device.server.close();
    log(`esphome: ${device.name} offline`);
  }

  function lingerIfAlone(device) {
    clearTimeout(device.linger);
    if (device.pages.size === 0) device.linger = setTimeout(() => takeDown(device), LINGER_MS).unref();
  }

  async function open(description) {
    if (devices.size >= MAX_DEVICES) throw new Error(`At most ${MAX_DEVICES} ESPHome devices can be bridged at once.`);
    const device = {
      ...description,
      since: new Date().toISOString().slice(0, 19).replace('T', ' '),
      clients: new Set(),
      pages: new Set(),
      server: null,
      port: 0,
      mdns: null,
      linger: null,
    };
    devices.set(device.name, device); // reserved before the first await, so two publishes cannot both open it
    const used = new Set([...devices.values()].map((d) => d.port));
    try {
      device.server = createServer((socket) => accept(device, socket));
      let port = basePort;
      for (let tries = 0; ; tries++) {
        while (port && used.has(port)) port++;
        try {
          await new Promise((resolve, reject) => {
            device.server.once('error', reject);
            device.server.listen(port, () => {
              device.server.off('error', reject);
              resolve();
            });
          });
          break;
        } catch (e) {
          if (e.code !== 'EADDRINUSE' || !port || tries >= 16) throw e;
          port++; // taken by another program
        }
      }
    } catch (e) {
      devices.delete(device.name);
      throw new Error(`Could not listen for Home Assistant: ${e.message}`);
    }
    device.port = device.server.address().port;
    device.mdns = advertise(device);
    log(`esphome: ${device.name} online on port ${device.port}`);
    return device;
  }

  const opening = new Map();

  /** Brings a device online, or updates it. Returns its status. */
  async function publish(body) {
    const description = checkDescription(body);
    await opening.get(description.name);
    let device = devices.get(description.name);
    if (device && device.session !== description.session) {
      if (device.pages.size > 0) {
        throw new Error(`Another tab is already simulating a device called "${device.name}". Stop it there, or change the name under "esphome:".`);
      }
      device.session = description.session; // the other page is gone (reloaded or closed)
    }
    let pages = [];
    // Other entities mean other firmware: the device restarts, and Home Assistant reads it afresh.
    if (device && JSON.stringify(device.entities) !== JSON.stringify(description.entities)) {
      description.session = device.session;
      pages = [...device.pages];
      device.pages.clear();
      takeDown(device);
      device = null;
    }
    if (!device) {
      const pending = open(description);
      opening.set(description.name, pending.catch(() => {}));
      try {
        device = await pending;
      } finally {
        opening.delete(description.name);
      }
      for (const page of pages) device.pages.add(page);
      tellPage(device, 'status', status(device));
      lingerIfAlone(device);
      return status(device);
    }
    device.friendlyName = description.friendlyName;
    for (const e of device.entities) {
      const next = description.states[e.id];
      if (JSON.stringify(next) === JSON.stringify(device.states[e.id])) continue;
      device.states[e.id] = next;
      for (const c of device.clients) if (c.subscribed && c.socket.writable) c.socket.write(stateOf(e, next));
    }
    return status(device);
  }

  /** Attaches a page to a device: `send(event, data)` gets commands and status. Returns a detach function. */
  function attach(name, send, session) {
    const device = devices.get(name);
    if (!device || (session !== undefined && session !== device.session)) return null;
    device.pages.add(send);
    clearTimeout(device.linger);
    send('status', status(device));
    return () => {
      device.pages.delete(send);
      lingerIfAlone(device);
    };
  }

  function close() {
    for (const device of [...devices.values()]) takeDown(device);
  }

  return { publish, attach, close, devices };
}

/** Connect-style middleware for the two routes at the top of this file. */
export function esphomeMiddleware(bridge = createBridge({ log: console.log })) {
  process.once('exit', () => bridge.close()); // stops the mDNS announcements

  return function middleware(req, res, next) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/esphome/device' && req.method === 'POST') {
      const fail = (code, message) => {
        res.statusCode = code;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: message }));
      };
      if (!fromOwnPage(req.headers)) return fail(403, 'Device updates must be JSON sent by the editor itself.');
      let body = '';
      req.on('data', (c) => {
        body += c;
        if (body.length > 100_000) req.destroy();
      });
      req.on('end', async () => {
        try {
          const result = await bridge.publish(JSON.parse(body));
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result));
        } catch (e) {
          fail(400, String(e?.message ?? e));
        }
      });
      return;
    }
    if (url.pathname === '/api/esphome/events' && req.method === 'GET') {
      // A page of another site could otherwise listen in; a browser names the origin of such a request.
      const origin = req.headers.origin;
      if (origin !== undefined && URL.parse(origin)?.host !== req.headers.host) {
        res.statusCode = 403;
        return res.end();
      }
      const name = url.searchParams.get('name') ?? '';
      const session = url.searchParams.get('session') ?? '';
      if (bridge.devices.get(name)?.session !== session) {
        res.statusCode = 404;
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const detach = bridge.attach(name, send, session);
      const beat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
      res.on('close', () => {
        clearInterval(beat);
        detach();
      });
      return;
    }
    next();
  };
}
