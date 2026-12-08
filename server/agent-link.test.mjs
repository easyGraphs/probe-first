import { describe, expect, it } from 'vitest';
import { Workspace } from '../src/agent/index.ts';
import { createTabLink } from './agent-link.mjs';
import { createMcp } from './mcp.mjs';

const LED = [
  { op: 'add', type: 'vcc', params: { v: 5 } },
  { op: 'add', type: 'resistor', params: { r: '330' } },
  { op: 'add', type: 'led' },
  { op: 'add', type: 'gnd', id: 'G1' },
  { op: 'connect', a: 'V1.p', b: 'R1.a' },
  { op: 'connect', a: 'R1.b', b: 'D1.a' },
  { op: 'connect', a: 'D1.k', b: 'G1.p' },
];

/** An agent session on an endpoint with a tab link. */
async function start(options) {
  const link = createTabLink(options);
  const mcp = createMcp({ createWorkspace: async () => new Workspace(), link });
  const { session } = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  let id = 1;
  const call = async (name, args = {}) => {
    const { body } = await mcp.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, session);
    const { content, isError } = body.result;
    return isError ? { error: content[0].text } : JSON.parse(content[0].text);
  };
  return { link, mcp, call };
}

/** Stands in for an editor tab: a circuit of its own, answering calls as src/agent/tab.ts does. */
function fakeTab(link, id = 'tab-1') {
  const workspace = new Workspace();
  const events = [];
  const detach = link.attach(id, async (event) => {
    events.push(event);
    if (event.type !== 'call') return;
    try {
      link.reply(id, event.id, { result: await workspace.call(event.tool, event.args) });
    } catch (e) {
      link.reply(id, event.id, { error: e.message });
    }
    link.saw(id, workspace.exportDesign());
  });
  return { workspace, events, detach };
}

describe('link between an agent and an editor tab', () => {
  it('has the tab answer while one is linked, and the server otherwise', async () => {
    const { link, mcp, call } = await start();
    await call('edit', { operations: [{ op: 'add', type: 'resistor' }] });
    expect(await mcp.latestDesign()).toMatchObject({ parts: [{ id: 'R1' }] });

    const tab = fakeTab(link);
    expect(link.attached()).toBe(true);
    // The tab's circuit, not the one the agent built before: here an empty one.
    expect((await call('get_design')).parts).toEqual([]);
    expect(await call('edit', { operations: LED })).toMatchObject({ applied: 7, added: ['V1', 'R1', 'D1', 'G1'] });
    expect(tab.workspace.design.parts).toHaveLength(4);
    expect((await call('run', { seconds: 0.1 })).time).toBe(0.1);
    expect((await call('measure', { parts: ['D1'] })).parts.D1.shows.current).toBeGreaterThan(0.005);
    // A mistake made in the tab comes back as the same readable error.
    expect(await call('edit', { operations: [{ op: 'remove', part: 'Q9' }] })).toEqual({ error: 'Step 1 (remove): there is no part "Q9".' });
    expect(tab.events.map((e) => e.tool)).toEqual(['get_design', 'edit', 'run', 'measure', 'edit']);
  });

  it('tells the agent what the user changed in the tab', async () => {
    const { link, call } = await start();
    const tab = fakeTab(link);
    await call('edit', { operations: LED });
    expect((await call('get_design')).changedByUser).toBeUndefined();
    // The user, working in the tab beside the agent.
    const theirs = new Workspace({ ...tabHost(tab.workspace) });
    theirs.edit([{ op: 'set', part: 'R1', params: { r: '1k' } }, { op: 'remove', part: 'D1' }, { op: 'add', type: 'capacitor' }, { op: 'connect', a: 'C1.a', b: 'R1.b' }]);
    const seen = await call('get_design');
    expect(seen.changedByUser).toEqual(['changed R1: r = 1000', 'added C1 (capacitor)', 'removed D1', 'connected C1.a and R1.b']);
    expect(seen.where).toMatch(/Held by the server/); // the fake tab is a plain workspace
    // Told once.
    expect((await call('get_design')).changedByUser).toBeUndefined();
  });

  it('carries on with the circuit as the tab last showed it when the tab goes', async () => {
    const { link, call } = await start();
    const tab = fakeTab(link);
    await call('edit', { operations: LED });
    tab.detach();
    expect(link.attached()).toBe(false);
    const design = await call('get_design');
    expect(design.parts.map((p) => p.id)).toEqual(['V1', 'R1', 'D1', 'G1']);
    expect(design.simulating).toBe(false);
    expect((await call('run', { seconds: 0.05 })).time).toBe(0.05);
  });

  it('fails a call the tab never answers, and one in flight when the tab goes', async () => {
    const { link, call } = await start({ timeoutMs: 30 });
    const detach = link.attach('mute', () => {});
    expect((await call('get_design')).error).toMatch(/did not answer "get_design" in time/);
    const pending = call('get_design');
    detach();
    expect((await pending).error).toMatch(/closed or disconnected during this call/);
    expect(link.reply('mute', 1, { result: {} })).toBe(false);
  });

  it('lets the tab that connected last take over, and tells the older one', async () => {
    const { link, call } = await start();
    const first = fakeTab(link, 'first');
    const second = fakeTab(link, 'second');
    expect(first.events).toEqual([{ type: 'replaced' }]);
    await call('edit', { operations: [{ op: 'add', type: 'led' }] });
    expect(second.workspace.design.parts).toHaveLength(1);
    expect(first.workspace.design.parts).toHaveLength(0);
    // The older tab's stream closing afterwards must not unlink the newer one.
    first.detach();
    expect(link.attached()).toBe(true);
    expect(link.saw('first', { parts: [], wires: [] })).toBe(false);
  });
});

/** A second pair of hands on the same circuit: shares the design, as the user shares the tab's store. */
function tabHost(workspace) {
  const host = workspace.host;
  return {
    where: host.where,
    design: () => host.design(),
    apply: (d) => host.apply(d),
    replace: (d) => host.replace(d),
    poke: (id, patch) => host.poke(id, patch),
    view: (id) => host.view(id),
    engine: () => host.engine(),
    start: () => host.start(),
    stop: () => host.stop(),
    reset: () => host.reset(),
    advance: (...args) => host.advance(...args),
  };
}
