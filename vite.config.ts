import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const fingerprintLicense = readFileSync(
  new URL('./node_modules/@fingerprintjs/fingerprintjs/LICENSE', import.meta.url),
  'utf8'
);

export default defineConfig({
  plugins: [
    {
      name: 'fingerprint-license',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'FINGERPRINTJS-LICENSE',
          source: fingerprintLicense
        });
      }
    }
  ],
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'Interakt',
      formats: ['es', 'umd'],
      fileName: (format) => `interakt.${format === 'es' ? 'es.js' : 'umd.cjs'}`
    },
    sourcemap: true,
    minify: 'esbuild',
    rollupOptions: {
      output: {
        exports: 'named'
      }
    }
  }
});
