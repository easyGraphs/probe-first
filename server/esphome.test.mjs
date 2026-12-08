import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDescription, createBridge, decode, entityKey, frame, frameReader, macFor } from './esphome.mjs';

const DEVICE = {
  name: 'bench',
  friendlyName: 'Bench',
  model: 'ESP32-C3',
  entities: [
    { type: 'switch', id: 'relay', name: 'Relay' },
    { type: 'light', id: 'lamp', name: 'Lamp', dimmable: true },
    { type: 'sensor', id: 'level', name: 'Level', unit: 'V', decimals: 2, deviceClass: 'voltage' },
    { type: 'binary_sensor', id: 'door', name: 'Door', deviceClass: 'door' },
  ],
  states: { relay: false, lamp: { state: false, brightness: 1 }, level: null, door: true },
};

/** A minimal ESPHome client: sends frames and collects what comes back. */
async function client(port) {
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => {}); // the bridge resets connections when a device goes down
  const received = [];
  let wake = () => {};
  socket.on(
    'data',
    frameReader((type, payload) => {
      received.push({ type, fields: decode(payload) });
      wake();
    }),
  );
  await new Promise((resolve) => socket.once('connect', resolve));
  return {
    socket,
    received,
    send: (type, ...fields) => socket.write(frame(type, ...fields)),
    /** Resolves with the first message of this type not yet taken. */
    async next(type) {
      for (;;) {
        const i = received.findIndex((m) => m.type === type);
        if (i >= 0) return received.splice(i, 1)[0].fields;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`no message ${type}`)), 1000);
          wake = () => (clearTimeout(timer), resolve());
        });
      }
    },
  };
}

const text = (b) => b?.toString('utf8');
const key = (id) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(entityKey(id));
  return [0x0d, ...b]; // field 1, fixed32
};

describe('ESPHome bridge', () => {
  let bridge;
  afterEach(() => bridge?.close());

  it('answers the handshake, lists the entities and reports their states', async () => {
    bridge = createBridge({ basePort: 0, announce: false });
    const { port } = await bridge.publish(DEVICE);
    const c = await client(port);

    c.send(1, [0x0a, 4, ...Buffer.from('test')]);
    const hello = await c.next(2);
    expect([hello[1], hello[2], text(hello[4])]).toEqual([1, 10, 'bench']);

    c.send(9);
    const info = await c.next(10);
    expect(text(info[2])).toBe('bench');
    expect(text(info[3])).toBe(macFor('bench'));
    expect(text(info[13])).toBe('Bench');

    c.send(11);
    const sw = await c.next(17);
    expect([text(sw[1]), sw[2].readUInt32LE(0), text(sw[3])]).toEqual(['relay', entityKey('relay'), 'Relay']);
    const light = await c.next(15);
    expect([...light[12]]).toEqual([3]); // brightness colour mode
    const sensor = await c.next(16);
    expect([text(sensor[6]), sensor[7], text(sensor[9]), sensor[10]]).toEqual(['V', 2, 'voltage', 1]);
    expect(text((await c.next(12))[5])).toBe('door');
    await c.next(19);

    c.send(20);
    expect((await c.next(26))[2]).toBeUndefined(); // switch off: default left out
    expect((await c.next(25))[3]).toBe(1); // sensor has no reading yet
    expect((await c.next(21))[2]).toBe(1);
    const lamp = await c.next(24);
    expect(lamp[3].readFloatLE(0)).toBe(1);

    // A change reported by the page reaches the subscribed client, and only the entity that changed.
    await bridge.publish({ ...DEVICE, states: { ...DEVICE.states, level: 1.25 } });
    const level = await c.next(25);
    expect(level[2].readFloatLE(0)).toBeCloseTo(1.25);
    expect(c.received).toEqual([]);

    c.send(7);
    await c.next(8);
    c.socket.destroy();
  });

  it('passes commands from the client to the page', async () => {
    bridge = createBridge({ basePort: 0, announce: false });
    const { port } = await bridge.publish(DEVICE);
    const events = [];
    bridge.attach('bench', (event, data) => events.push([event, data]));
    const c = await client(port);
    c.send(1);
    await c.next(2);

    c.send(33, key('relay'), [0x10, 1]);
    const half = Buffer.alloc(4);
    half.writeFloatLE(0.5);
    c.send(32, key('lamp'), [0x10, 1, 0x18, 1, 0x20, 1, 0x2d, ...half]);
    c.send(33, key('lamp'), [0x10, 1]); // a switch command for a light is ignored
    c.send(7);
    await c.next(8);

    expect(events.filter(([e]) => e === 'command').map(([, d]) => d)).toEqual([
      { id: 'relay', state: true },
      { id: 'lamp', state: true, brightness: 0.5 },
    ]);
    expect(events.filter(([e]) => e === 'status').at(-1)[1]).toMatchObject({ port, clients: 1 });
    c.socket.destroy();
  });

  it('drops a client that does not speak the plaintext protocol', async () => {
    bridge = createBridge({ basePort: 0, announce: false });
    const { port } = await bridge.publish(DEVICE);
    const c = await client(port);
    c.socket.write(Buffer.from([1, 0, 0, 0])); // an encrypted hello
    await new Promise((resolve) => c.socket.once('close', resolve));
  });

  it('restarts the device when its entities change, and gives two devices two ports', async () => {
    bridge = createBridge({ basePort: 0, announce: false });
    const first = await bridge.publish(DEVICE);
    const c = await client(first.port);
    const closed = new Promise((resolve) => c.socket.once('close', resolve));
    await bridge.publish({ ...DEVICE, entities: DEVICE.entities.slice(0, 1) });
    await closed;
    const other = await bridge.publish({ ...DEVICE, name: 'other' });
    expect(other.port).not.toBe([...bridge.devices.values()][0].port);
    expect(bridge.devices.size).toBe(2);
  });

  it('lets only one page at a time simulate a device name', async () => {
    bridge = createBridge({ basePort: 0, announce: false });
    await bridge.publish({ ...DEVICE, session: 'a' });
    const detach = bridge.attach('bench', () => {}, 'a');
    expect(bridge.attach('bench', () => {}, 'b')).toBeNull();
    await expect(bridge.publish({ ...DEVICE, session: 'b' })).rejects.toThrow(/Another tab/);
    detach(); // the first page went away: the second may take the device over
    await bridge.publish({ ...DEVICE, session: 'b', states: { ...DEVICE.states, relay: true } });
    expect(bridge.devices.get('bench').states.relay).toBe(true);
    expect(bridge.attach('bench', () => {}, 'a')).toBeNull();
  });

  it('refuses a malformed description', () => {
    expect(() => checkDescription({ ...DEVICE, name: 'Bad Name' })).toThrow(/name/);
    expect(() => checkDescription({ ...DEVICE, entities: [{ type: 'climate', id: 'x' }] })).toThrow(/entity/);
    expect(() => checkDescription({ ...DEVICE, entities: [DEVICE.entities[0], DEVICE.entities[0]] })).toThrow(/entity/);
    expect(checkDescription({ ...DEVICE, states: { level: 'x', lamp: { brightness: 7 } } }).states).toEqual({
      relay: false,
      lamp: { state: false, brightness: 1 },
      level: null,
      door: null,
    });
  });
});
