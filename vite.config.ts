import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore - plain JS module shared with the example build script
import { compileMiddleware, compileSketch } from './server/compile.mjs';
// @ts-ignore - plain JS module shared with the production server
import { agentMiddleware } from './server/agent.mjs';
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
 * Serves /mcp, where an AI agent builds, runs and measures circuits; see server/agent.mjs. The
 * simulator is this project's TypeScript, loaded through Vite, so it is the code being worked on.
 */
function agentEndpoint(): Plugin {
  return {
    name: 'agent-endpoint',
    configureServer(server) {
      server.middlewares.use(
        agentMiddleware({ loadCore: () => server.ssrLoadModule('/src/agent/index.ts'), compile: compileSketch }),
      );
    },
  };
}

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react(), arduinoCompiler(), esphomeBridge(), agentEndpoint()],
  // The second build (npm run build): the simulator and the agent's tools as one file the
  // production server loads. Everything is bundled in, since the Docker image has no node_modules.
  ...(isSsrBuild && {
    ssr: { noExternal: true },
    build: { outDir: 'dist-server', emptyOutDir: true, copyPublicDir: false },
  }),
}));
