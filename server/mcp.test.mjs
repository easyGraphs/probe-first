import { describe, expect, it } from 'vitest';
import { Workspace } from '../src/agent/index.ts';
import { createMcp, isLocal, TOOLS } from './mcp.mjs';

const start = async () => {
  const mcp = createMcp({ createWorkspace: async () => new Workspace(), version: '1.2.3' });
  const opened = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  let id = 1;
  const call = async (name, args) => {
    const { body } = await mcp.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, opened.session);
    const { content, isError } = body.result;
    return isError ? { error: content[0].text } : JSON.parse(content[0].text);
  };
  return { mcp, opened, call };
};

describe('MCP endpoint', () => {
  it('opens a session, answering in a protocol version the client knows', async () => {
    const { mcp, opened } = await start();
    expect(opened.status).toBe(200);
    expect(opened.session).toMatch(/^[0-9a-f-]{36}$/);
    expect(opened.body.result).toMatchObject({
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'probe-first', version: '1.2.3' },
    });
    expect(opened.body.result.instructions).toMatch(/find_parts/);
    // A version from the future gets the newest one this endpoint speaks.
    const newer = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
    expect(newer.body.result.protocolVersion).toBe('2025-06-18');
  });

  it('lists its tools with schemas and without their implementation', async () => {
    const { mcp, opened } = await start();
    const { body } = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, opened.session);
    expect(body.result.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    for (const tool of body.result.tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.call).toBeUndefined();
    }
  });

  it('builds, runs and measures a circuit through tool calls', async () => {
    const { call } = await start();
    const found = await call('find_parts', { types: ['led'] });
    expect(found.parts[0].pins).toEqual(['a', 'k']);

    const edited = await call('edit', {
      operations: [
        { op: 'add', type: 'vcc', params: { v: 5 } },
        { op: 'add', type: 'resistor', params: { r: '330' } },
        { op: 'add', type: 'led' },
        { op: 'add', type: 'gnd', id: 'G1' },
        { op: 'connect', a: 'V1.p', b: 'R1.a' },
        { op: 'connect', a: 'R1.b', b: 'D1.a' },
        { op: 'connect', a: 'D1.k', b: 'G1.p' },
      ],
    });
    expect(edited).toEqual({ applied: 7, added: ['V1', 'R1', 'D1', 'G1'], warnings: [] });
    expect((await call('run', { seconds: 0.2 })).time).toBe(0.2);
    const measured = await call('measure', { pins: ['D1.a'], parts: ['D1'] });
    expect(measured.volts['D1.a']).toBeGreaterThan(1.5);
    expect(measured.parts.D1.shows.current).toBeGreaterThan(0.005);

    // A design goes out and comes back in the editor's own format.
    const design = await call('export_design', {});
    expect(design.parts).toHaveLength(4);
    expect(await call('import_design', { design: JSON.stringify(design) })).toMatchObject({ parts: 4, wires: 3 });
    expect((await call('get_design', {})).simulating).toBe(false);
  });

  it('returns the picture as an SVG resource, or as an image when asked', async () => {
    const { mcp, opened, call } = await start();
    await call('edit', { operations: [{ op: 'add', type: 'resistor' }, { op: 'add', type: 'led' }, { op: 'connect', a: 'R1.b', b: 'D1.a' }] });
    expect(await call('tidy', {})).toEqual({ parts: 2, wires: 1, throughBodies: 0, shared: 0, overlapping: 0 });
    const ask = async (args) =>
      (await mcp.handle({ jsonrpc: '2.0', id: 50, method: 'tools/call', params: { name: 'picture', arguments: args } }, opened.session)).body.result.content[0];
    const text = await ask({});
    expect(text).toMatchObject({ type: 'resource', resource: { mimeType: 'image/svg+xml' } });
    expect(text.resource.text).toMatch(/^<svg .*<\/svg>$/s);
    const image = await ask({ as: 'image' });
    expect(image).toMatchObject({ type: 'image', mimeType: 'image/svg+xml' });
    expect(Buffer.from(image.data, 'base64').toString()).toBe(text.resource.text);
  });

  it('reports a failed tool as a result the agent can read, not as a protocol error', async () => {
    const { call } = await start();
    expect(await call('edit', { operations: [{ op: 'add', type: 'nope' }] })).toEqual({
      error: 'Step 1 (add): there is no part type "nope". Use find_parts to see the library.',
    });
    expect(await call('measure', {})).toEqual({ error: 'The simulation is not running. Call run or simulate first.' });
    expect(await call('weld', {})).toEqual({ error: 'There is no tool "weld".' });
  });

  it('keeps sessions apart and tells an unknown one to start again', async () => {
    const a = await start();
    const b = await start();
    await a.call('edit', { operations: [{ op: 'add', type: 'resistor' }] });
    expect((await a.call('get_design', {})).parts).toHaveLength(1);
    expect((await b.call('get_design', {})).parts).toHaveLength(0);

    const { mcp, opened } = a;
    const ask = (session) => mcp.handle({ jsonrpc: '2.0', id: 9, method: 'ping' }, session);
    expect((await ask(opened.session)).body.result).toEqual({});
    expect((await ask('gone')).status).toBe(404);
    expect((await ask(undefined)).status).toBe(400);
    expect(mcp.end(opened.session)).toBe(true);
    expect((await ask(opened.session)).status).toBe(404);
  });

  it('accepts notifications silently and refuses what is not JSON-RPC', async () => {
    const { mcp, opened } = await start();
    expect(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, opened.session)).toEqual({ status: 202 });
    expect((await mcp.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }], opened.session)).status).toBe(400);
    expect((await mcp.handle({ id: 1, method: 'ping' }, opened.session)).status).toBe(400);
    const unknown = await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, opened.session);
    expect(unknown.body.error.code).toBe(-32601);
  });

  it('answers only requests from this machine', () => {
    const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });
    expect(isLocal(req('127.0.0.1', { host: 'localhost:5173' }))).toBe(true);
    expect(isLocal(req('::1', { host: '[::1]:5173' }))).toBe(true);
    expect(isLocal(req('::ffff:127.0.0.1', { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' }))).toBe(true);
    // Another machine on the network.
    expect(isLocal(req('192.168.1.20', { host: 'localhost:5173' }))).toBe(false);
    // A page of another site, open in a browser on this machine.
    expect(isLocal(req('127.0.0.1', { host: 'localhost:5173', origin: 'https://evil.example' }))).toBe(false);
    // The same, having pointed its own name at this machine.
    expect(isLocal(req('127.0.0.1', { host: 'evil.example:5173', origin: 'http://evil.example:5173' }))).toBe(false);
    expect(isLocal(req('127.0.0.1', {}))).toBe(false);
  });

  it('in a container goes by the name the caller used, whatever the address', () => {
    const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });
    const inContainer = { anyAddress: true };
    // The machine itself, seen through the container network.
    expect(isLocal(req('172.17.0.1', { host: 'localhost:8080' }), inContainer)).toBe(true);
    expect(isLocal(req('172.17.0.1', { host: 'localhost:8080', origin: 'http://localhost:8080' }), inContainer)).toBe(true);
    // Reached under a public name, as the hosted site is.
    expect(isLocal(req('10.42.0.7', { host: 'editor.example' }), inContainer)).toBe(false);
    expect(isLocal(req('172.17.0.1', { host: 'localhost:8080', origin: 'https://evil.example' }), inContainer)).toBe(false);
    expect(isLocal(req('172.17.0.1', {}), inContainer)).toBe(false);
  });
});
