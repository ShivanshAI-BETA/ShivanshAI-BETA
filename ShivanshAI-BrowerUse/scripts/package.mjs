import { execSync } from 'child_process';
import { existsSync, rmSync } from 'fs';
import { resolve } from 'path';

const root = resolve(process.cwd());
const dist = resolve(root, 'dist');
const zip = resolve(root, '..', 'ShivanshAI-extension.zip');

if (!existsSync(dist)) {
  console.error('dist/ is missing. Run `npm run build` first.');
  process.exit(1);
}

rmSync(zip, { force: true });
execSync(`zip -r "${zip}" . -x "*.DS_Store"`, { cwd: dist, stdio: 'inherit' });
console.log(`\nPackaged extension: ${zip}`);
