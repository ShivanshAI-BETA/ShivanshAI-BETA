import { execFileSync } from 'child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'fs';
import { resolve } from 'path';

const root = resolve(process.cwd());
const dist = resolve(root, 'dist');
const zip = resolve(root, '..', 'ShivanshAI-extension.zip');

if (!existsSync(dist)) {
  console.error('dist/ is missing. Run `npm run build` first.');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(resolve(dist, 'manifest.json'), 'utf8'));
const required = [manifest.background.service_worker, manifest.side_panel.default_path,
  ...manifest.content_scripts.flatMap(script => script.js), ...Object.values(manifest.icons)];
for (const file of required) {
  if (!existsSync(resolve(dist, file))) throw new Error('Missing extension file ' + file);
}

const temporary = zip + '.' + process.pid + '.tmp.zip';
try {
  execFileSync('zip', ['-qr', temporary, '.', '-x', '*.DS_Store'], { cwd: dist });
  execFileSync('unzip', ['-tq', temporary]);
  renameSync(temporary, zip);
} finally {
  rmSync(temporary, { force: true });
}
console.log(`\nPackaged extension: ${zip}`);
