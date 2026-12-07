import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore - plain JS module shared with the example build script
import { compileMiddleware } from './server/compile.mjs';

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

export default defineConfig({
  plugins: [react(), arduinoCompiler()],
});
