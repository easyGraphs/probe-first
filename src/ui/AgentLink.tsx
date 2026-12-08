import { useEffect, useRef, useState } from 'react';
import type { Design } from '../core/types';
import { replaceDesign, useStore } from '../store';
import type { LinkState } from '../agent/tab';

type Shown =
  | { state: 'off' }
  /** The agent built a circuit of its own before this tab connected: whose is worked on? */
  | { state: 'asking'; theirs: Design }
  | LinkState;

/**
 * The toolbar's "Connect an agent": off until pressed, then this tab is the one an AI agent on this
 * machine works in (see "Agents (MCP)" in the README). Shown only where the server offers the link.
 */
export function AgentLink() {
  const [offered, setOffered] = useState(false);
  const [shown, setShown] = useState<Shown>({ state: 'off' });
  const end = useRef<(() => void) | null>(null);

  useEffect(() => {
    fetch('/api/agent/state')
      .then((res) => setOffered(res.ok && (res.headers.get('content-type') ?? '').includes('json')))
      .catch(() => {});
    return () => end.current?.();
  }, []);

  async function link(load?: Design) {
    const { openLink } = await import('../agent/tab');
    if (load) replaceDesign(load);
    end.current = openLink(setShown);
    setShown({ state: 'waiting' });
  }

  async function connect() {
    const { agentDesign } = await import('../agent/tab');
    const theirs = await agentDesign().catch(() => null);
    const mine = useStore.getState().design;
    if (theirs && mine.parts.length && JSON.stringify(theirs) !== JSON.stringify(mine)) setShown({ state: 'asking', theirs });
    else await link(theirs && !mine.parts.length ? theirs : undefined);
  }

  function disconnect() {
    end.current?.();
    end.current = null;
    setShown({ state: 'off' });
  }

  if (!offered) return null;
  switch (shown.state) {
    case 'off':
      return (
        <button onClick={connect} title="Let an AI agent on this computer work in this tab: it sees this circuit, edits it and runs it, and you can undo what it does">
          Connect an agent
        </button>
      );
    case 'asking':
      return (
        <span className="agent-ask">
          <span title="The agent built a circuit of its own before this tab connected. Which one do you both work on?">
            Agent has {shown.theirs.parts.length} parts:
          </span>
          <button onClick={() => link(shown.theirs)} title="Replaces the circuit in this tab with the agent's; Undo brings yours back">
            Load its
          </button>
          <button onClick={() => link()} title="The agent carries on with the circuit in this tab">
            Keep mine
          </button>
          <button onClick={disconnect}>Cancel</button>
        </span>
      );
    case 'closed':
      return (
        <button className="agent-off" onClick={connect} title={`${shown.why} Click to connect again.`}>
          Agent disconnected
        </button>
      );
    default:
      return (
        <button
          className="agent-on"
          onClick={disconnect}
          title={
            shown.state === 'working'
              ? 'An agent on this computer is editing and running this circuit. Click to disconnect.'
              : 'This tab is open to an agent, but none has called yet. Add http://localhost:5173/mcp to your agent as an MCP server. Click to close.'
          }
        >
          <i /> {shown.state === 'working' ? `Agent: ${shown.tool.replace('_', ' ')}` : 'Waiting for an agent'}
        </button>
      );
  }
}
