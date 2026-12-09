import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const page = (name) => fileURLToPath(new URL(`./${name}.html`, import.meta.url));

export default defineConfig({
  build: {
    outDir: fileURLToPath(new URL('../internal/appconfig/ui/dist/', import.meta.url)),
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        host: page('index'),
        join: page('join'),
        present: page('present'),
        moderate: page('moderate'),
      },
    },
  },
  oxc: { jsx: { runtime: 'automatic' } },
});
