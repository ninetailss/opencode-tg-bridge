// Сборка браузерных бандлов (CodeMirror 6 и highlight.js) в public/vendor/.
// Запуск: npm run build:web
import { build } from 'esbuild';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'public', 'vendor');
await fsp.mkdir(outdir, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020', 'safari15'],
  legalComments: 'none',
  logLevel: 'info',
};

await build({ ...common, entryPoints: [path.join(root, 'web', 'editor-entry.js')], outfile: path.join(outdir, 'editor.js') });
await build({ ...common, entryPoints: [path.join(root, 'web', 'hljs-entry.js')], outfile: path.join(outdir, 'highlight.js') });

for (const f of ['editor.js', 'highlight.js']) {
  const st = await fsp.stat(path.join(outdir, f));
  console.log(`  ${f}: ${(st.size / 1024).toFixed(1)} КБ`);
}
