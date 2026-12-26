import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.API_ORIGIN ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  // The server allows writes only from its own origin, so the dev proxy presents that origin.
  server: { proxy: { '/api': { target: api, headers: { origin: api } } } },
  // No inlined files: the content security policy allows assets from our own origin only.
  build: { assetsInlineLimit: 0, target: 'es2023' },
});
