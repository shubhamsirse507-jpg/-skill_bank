import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    // In dev, proxy /api and /socket.io to the Node server so the client
    // doesn't need a hardcoded URL and CORS is never an issue.
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    // Output a single chunk per entry so nginx can serve without special headers.
    outDir: 'dist',
    sourcemap: false,
  },
});
