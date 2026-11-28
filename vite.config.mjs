import { defineConfig } from 'vite';

// Dev frontend on :5173; proxy API requests to the local Node backend on :8080.
export default defineConfig({
  root: 'frontend',
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
});
