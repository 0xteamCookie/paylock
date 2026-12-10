import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The AP Desk talks to the local Paylock agent API. `?mock=1` replays fixtures and needs no backend.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
    },
  },
});
