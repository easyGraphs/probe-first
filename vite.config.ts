import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore - plain JS module shared with the example build script
import { compileMiddleware, compileSketch } from './server/compile.mjs';
// @ts-ignore - plain JS module
import { createMcp, mcpMiddleware } from './server/mcp.mjs';
// @ts-ignore - plain JS module
import { createTabLink, tabLinkMiddleware } from './server/agent-link.mjs';
// @ts-ignore - plain JS module shared with the production server
import { esphomeMiddleware } from './server/esphome.mjs';

/** Serves POST /api/compile, which builds Arduino sketches with the local arduino-cli. */
function arduinoCompiler(): Plugin {
  return {
    name: 'arduino-compiler',
    configureServer(server) {
      server.middlewares.use(compileMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(compileMiddleware);
    },
  };
}

/** Makes simulated ESPHome boards reachable by a Home Assistant on the network; see server/esphome.mjs. */
function esphomeBridge(): Plugin {
  return {
    name: 'esphome-bridge',
    configureServer(server) {
      server.middlewares.use(esphomeMiddleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(esphomeMiddleware());
    },
  };
}

/**
 * Serves /mcp, where an AI agent builds, runs and measures circuits; see server/mcp.mjs. The
 * simulator is this project's TypeScript, loaded through Vite, so it is the code being worked on.
 */
function agentEndpoint(): Plugin {
  return {
    name: 'agent-endpoint',
    configureServer(server) {
      const link = createTabLink();
      const mcp = createMcp({
        link,
        async createWorkspace() {
          const core = await server.ssrLoadModule('/src/agent/index.ts');
          core.setCompiler(compileSketch);
          return new core.Workspace();
        },
      });
      server.middlewares.use(mcpMiddleware(mcp));
      server.middlewares.use(tabLinkMiddleware(link, { agentDesign: () => mcp.latestDesign() }));
    },
  };
}

export default defineConfig({
  plugins: [react(), arduinoCompiler(), esphomeBridge(), agentEndpoint()],
});
