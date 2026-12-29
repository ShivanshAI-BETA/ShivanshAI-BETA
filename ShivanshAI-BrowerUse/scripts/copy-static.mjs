import { cpSync, mkdirSync, existsSync } from 'fs';
import { resolve } from 'path';

const root = resolve(process.cwd());
const dist = resolve(root, 'dist');
mkdirSync(dist, { recursive: true });

cpSync(resolve(root, 'public/manifest.json'), resolve(dist, 'manifest.json'));

const iconsSrc = resolve(root, 'public/icons');
const iconsDst = resolve(dist, 'icons');
if (existsSync(iconsSrc)) {
cpSync(iconsSrc, iconsDst, { recursive: true });
}

const chatGPTHelperSrc = resolve(root, 'chatgpt-helper');
if (existsSync(chatGPTHelperSrc)) {
  cpSync(chatGPTHelperSrc, resolve(dist, 'chatgpt-helper'), { recursive: true });
}

console.log('Copied manifest and icons to dist/.');
