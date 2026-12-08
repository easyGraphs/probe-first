// The agent endpoint as one piece: /mcp for the agent (mcp.mjs) and /api/agent/ for the editor tab
// that is linked to it (agent-link.mjs). Used by the dev server and by the production server.
import { createTabLink, tabLinkMiddleware } from './agent-link.mjs';
import { createMcp, isLocal, mcpMiddleware } from './mcp.mjs';

/**
 * What AGENT_ENDPOINT asks for:
 *   off        no endpoint: for a server other people reach, such as the hosted site
 *   local      requests from this machine only, told by their address (the default)
 *   container  inside a container, where the address tells nothing: requests that name the server
 *              "localhost". The port must then be published on the machine only.
 * Anything else is taken as "off", so a typing mistake cannot open the endpoint.
 */
export function agentMode(value) {
  if (value === undefined || value === '') return 'local';
  return value === 'local' || value === 'container' ? value : 'off';
}

/**
 * Connect-style middleware for the endpoint, or null when it is off. `loadCore` gives the module
 * with the simulator and the tools (src/agent/index.ts, or its build); `compile` builds firmware.
 */
export function agentMiddleware({ mode = 'local', loadCore, compile }) {
  if (mode === 'off') return null;
  const local = (req) => isLocal(req, { anyAddress: mode === 'container' });
  const link = createTabLink();
  const mcp = createMcp({
    link,
    async createWorkspace() {
      const core = await loadCore();
      core.setCompiler(compile);
      return new core.Workspace();
    },
  });
  const forAgent = mcpMiddleware(mcp, { local });
  const forTab = tabLinkMiddleware(link, { agentDesign: () => mcp.latestDesign(), local });
  return (req, res, next) => forAgent(req, res, () => forTab(req, res, next));
}
