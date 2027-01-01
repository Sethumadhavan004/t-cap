import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target = process.env.T_CAP_API ?? 'http://127.0.0.1:4317';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/api': { target, changeOrigin: true }, '/v1': target, '/anthropic': target },
  },
});
