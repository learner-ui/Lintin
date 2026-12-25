import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: '../../web/public',
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { target: 'safari17', cssTarget: 'safari17' },
  server: {
    host: '127.0.0.1',
    watch: { ignored: ['**/ios/**', '**/build/**'] },
  },
});
