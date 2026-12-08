import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore - plain JS module shared with the example build script
import { compileMiddleware } from './server/compile.mjs';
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

export default defineConfig({
  plugins: [react(), arduinoCompiler(), esphomeBridge()],
});
