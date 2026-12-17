#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const agentRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(agentRoot, '..');
const assetsDir = path.join(agentRoot, 'assets');
const buildResourcesDir = path.join(agentRoot, 'build-resources');

fs.mkdirSync(assetsDir, { recursive: true });
fs.mkdirSync(buildResourcesDir, { recursive: true });

function writePngWrappedIco(pngPath, icoPath) {
  const pngBuf = fs.readFileSync(pngPath);
  if (pngBuf.length < 24 || pngBuf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error(`Expected valid PNG at ${pngPath}`);
  }
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  const icoWidth = width >= 256 ? 0 : width;
  const icoHeight = height >= 256 ? 0 : height;

  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(icoWidth, 6);
  header.writeUInt8(icoHeight, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuf.length, 14);
  header.writeUInt32LE(22, 18);

  fs.writeFileSync(icoPath, Buffer.concat([header, pngBuf]));
}

const icon512 = path.join(repoRoot, 'public', 'pwa-512x512.png');
const icon192 = path.join(repoRoot, 'public', 'pwa-192x192.png');

if (fs.existsSync(icon512)) {
  fs.copyFileSync(icon512, path.join(buildResourcesDir, 'icon.png'));
  writePngWrappedIco(icon512, path.join(buildResourcesDir, 'icon.ico'));
} else if (fs.existsSync(icon192)) {
  fs.copyFileSync(icon192, path.join(buildResourcesDir, 'icon.png'));
  writePngWrappedIco(icon192, path.join(buildResourcesDir, 'icon.ico'));
} else {
  throw new Error('Missing icon PNG in public/ directory.');
}

if (fs.existsSync(icon192)) {
  fs.copyFileSync(icon192, path.join(assetsDir, 'tray-icon.png'));
} else {
  fs.copyFileSync(icon512, path.join(assetsDir, 'tray-icon.png'));
}

// Sync version with root package.json so artifact names match
const rootPkgPath = path.join(repoRoot, 'package.json');
const agentPkgPath = path.join(agentRoot, 'package.json');
if (fs.existsSync(rootPkgPath) && fs.existsSync(agentPkgPath)) {
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
  const agentPkg = JSON.parse(fs.readFileSync(agentPkgPath, 'utf8'));
  if (rootPkg.version && agentPkg.version !== rootPkg.version) {
    agentPkg.version = rootPkg.version;
    fs.writeFileSync(agentPkgPath, JSON.stringify(agentPkg, null, 2) + '\n', 'utf8');
  }
}

console.log('Windows Print Agent resources prepared.');
