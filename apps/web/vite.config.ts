import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const api = process.env.API_TARGET ?? 'http://localhost:3000';
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Writes dist/sw.js from sw.js with the files of this build and a version made from their contents.
function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    generateBundle: {
      order: 'post', // after index.html has been written
      handler(_options, bundle) {
        const source = readFileSync(here('sw.js'), 'utf8');
        const hash = createHash('sha256').update(source);
        const files: string[] = [];
        for (const [name, item] of Object.entries(bundle).sort(([a], [b]) => (a < b ? -1 : 1))) {
          hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
          if (name !== 'index.html') files.push(`/${name}`);
        }
        for (const name of readdirSync(here('public')).sort()) {
          hash.update(name).update(readFileSync(here(`public/${name}`)));
          files.push(`/${name}`);
        }
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: source.replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(files)),
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  resolve: { alias: { '@krikbuzz/shared': here('../../packages/shared/src/index.ts') } },
  server: { proxy: { '/api': api, '/ws': { target: api, ws: true } } },
});
