import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// The AP Desk talks to the local Paylock agent API. `?mock=1` replays fixtures and needs no backend.
export default defineConfig(({ mode }) => {
  // Ports come from the repo's .env, so they can move when a default port is taken.
  const env = { ...loadEnv(mode, '../..', 'PAYLOCK_'), ...process.env };
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: Number(env.PAYLOCK_WEB_PORT || 5173),
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${env.PAYLOCK_API_PORT || 8788}`,
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/api/, ''),
        },
      },
    },
  };
});
