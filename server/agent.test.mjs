import { createServer, request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { agentMiddleware, agentMode } from './agent.mjs';

describe('AGENT_ENDPOINT', () => {
  it('is local unless it says otherwise, and off for anything it does not know', () => {
    expect(agentMode(undefined)).toBe('local');
    expect(agentMode('')).toBe('local');
    expect(agentMode('local')).toBe('local');
    expect(agentMode('container')).toBe('container');
    expect(agentMode('off')).toBe('off');
    expect(agentMode('0')).toBe('off');
    expect(agentMode('Container')).toBe('off');
  });

  it('off means no endpoint at all', () => {
    expect(agentMiddleware({ mode: 'off' })).toBeNull();
  });
});

describe('the agent endpoint on a server', () => {
  let server;
  afterEach(() => new Promise((done) => (server ? server.close(done) : done())));

  /** Serves the endpoint the way the production server does and returns a function that calls it. */
  async function serve(mode) {
    const agent = agentMiddleware({
      mode,
      loadCore: () => import('../src/agent/index.ts'),
      compile: async () => {
        throw new Error('no compiler in this test');
      },
    });
    server = createServer((req, res) => agent(req, res, () => res.writeHead(404).end()));
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address();
    return (method, path, { host = `localhost:${port}`, session, body } = {}) =>
      new Promise((resolve, reject) => {
        const req = request(
          { host: '127.0.0.1', port, method, path, headers: { host, 'content-type': 'application/json', ...(session && { 'mcp-session-id': session }) } },
          (res) => {
            let text = '';
            res.on('data', (chunk) => (text += chunk));
            res.on('end', () => resolve({ status: res.statusCode, session: res.headers['mcp-session-id'], body: text ? JSON.parse(text) : null }));
          },
        );
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
  }

  it.each(['local', 'container'])('%s: an agent builds a circuit and runs it, and a tab can ask for it', async (mode) => {
    const call = await serve(mode);
    const opened = await call('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } } });
    expect(opened.status).toBe(200);
    const tool = async (name, args) => {
      const res = await call('POST', '/mcp', { session: opened.session, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } } });
      expect(res.body.result.isError).toBeFalsy();
      return JSON.parse(res.body.result.content[0].text);
    };
    await tool('edit', {
      operations: [
        { op: 'add', type: 'vcc', id: 'V1', params: { v: 5 } },
        { op: 'add', type: 'resistor', id: 'R1', params: { r: 1000 } },
        { op: 'connect', a: 'V1.p', b: 'R1.a' },
        { op: 'add', type: 'resistor', id: 'R2', params: { r: 1000 } },
        { op: 'connect', a: 'R1.b', b: 'R2.a' },
        { op: 'add', type: 'gnd', id: 'G1' },
        { op: 'connect', a: 'G1.p', b: 'R2.b' },
      ],
    });
    await tool('run', { seconds: 0.01 });
    expect((await tool('measure', { pins: ['R2.a'] })).volts['R2.a']).toBeCloseTo(2.5, 2);

    const state = await call('GET', '/api/agent/state');
    expect(state.status).toBe(200);
    expect(state.body.design.parts).toHaveLength(4);
  });

  it('refuses a caller that reached it under another name', async () => {
    const call = await serve('container');
    const init = { body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } } };
    expect((await call('POST', '/mcp', { ...init, host: 'editor.example' })).status).toBe(403);
    expect((await call('GET', '/api/agent/state', { host: 'editor.example' })).status).toBe(403);
  });
});
