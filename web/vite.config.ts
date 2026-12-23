import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  // The receipt is shared with the tool in receipt/, one folder up.
  server: { port: 5173, fs: { allow: ['..'] }, proxy: { '/api': { target: 'http://127.0.0.1:5170', changeOrigin: true } } },
  build: { outDir: 'dist', chunkSizeWarningLimit: 1000 },
});
