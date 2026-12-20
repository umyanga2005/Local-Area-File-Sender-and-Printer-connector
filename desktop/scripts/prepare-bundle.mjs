#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '..');
const appBundleDir = path.join(desktopDir, 'app-bundle');
const buildResourcesDir = path.join(desktopDir, 'build-resources');

function runCmd(cmd, args, cwd) {
  if (process.platform === 'win32' && (cmd === 'npm' || cmd === 'npx')) {
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', cmd, ...args], {
      cwd,
      stdio: 'inherit',
    });
    return;
  }
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

function copyDirRecursive(src, dest, excludeRelPrefixes = []) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const rel = path.relative(src, srcPath).replace(/\\/g, '/');
    if (excludeRelPrefixes.some((p) => rel === p || rel.startsWith(`${p}/`))) {
      continue;
    }
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, excludeRelPrefixes);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Generates a valid single-image PNG-encoded Windows .ico file from a square PNG asset.
 */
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
  // ICONDIR (6 bytes)
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(1, 4); // count = 1
  // ICONDIRENTRY (16 bytes)
  header.writeUInt8(icoWidth, 6);
  header.writeUInt8(icoHeight, 7);
  header.writeUInt8(0, 8); // colorCount
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // planes
  header.writeUInt16LE(32, 12); // bitCount
  header.writeUInt32LE(pngBuf.length, 14); // bytesInRes
  header.writeUInt32LE(22, 18); // imageOffset

  fs.writeFileSync(icoPath, Buffer.concat([header, pngBuf]));
}

console.log('1. Building DragonGroup LocalBridge LAN frontend...');
if (!fs.existsSync(path.join(repoRoot, 'node_modules'))) {
  runCmd('npm', ['install', '--include=dev', '--legacy-peer-deps'], repoRoot);
}
runCmd('npm', ['run', 'build'], repoRoot);

console.log('2. Preparing clean desktop app-bundle...');
fs.rmSync(appBundleDir, { recursive: true, force: true });
fs.mkdirSync(appBundleDir, { recursive: true });
fs.mkdirSync(buildResourcesDir, { recursive: true });

console.log('3. Bundling server.ts + all runtime dependencies -> app-bundle/server.mjs...');
const esbuildEntry = path.join(repoRoot, 'node_modules', 'esbuild', 'lib', 'main.js');
if (!fs.existsSync(esbuildEntry)) {
  throw new Error('esbuild missing in root node_modules. Run npm install in repo root first.');
}
const esbuild = await import(pathToFileURL(esbuildEntry).href);
const serverBundlePath = path.join(appBundleDir, 'server.mjs');
await esbuild.build({
  entryPoints: [path.join(repoRoot, 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  external: ['vite', 'fsevents'],
  banner: {
    js: [
      "import { createRequire as __lbCreateRequire } from 'node:module';",
      "import { fileURLToPath as __lbFileURLToPath } from 'node:url';",
      "import { dirname as __lbDirname } from 'node:path';",
      'const require = __lbCreateRequire(import.meta.url);',
      'const __filename = __lbFileURLToPath(import.meta.url);',
      'const __dirname = __lbDirname(__filename);',
    ].join('\n'),
  },
  outfile: serverBundlePath,
});

console.log('4. Verifying self-contained server.mjs imports...');
const bundledCode = fs.readFileSync(serverBundlePath, 'utf8');
const allowedBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);
const allowedExternals = new Set(['vite', 'fsevents']);
const unexpectedExternals = new Set();
const staticImportRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
for (const match of bundledCode.matchAll(staticImportRe)) {
  const spec = match[1];
  if (spec.startsWith('node:') || spec.startsWith('.') || spec.startsWith('/')) continue;
  if (allowedBuiltins.has(spec) || allowedExternals.has(spec)) continue;
  unexpectedExternals.add(spec);
}
if (unexpectedExternals.size > 0) {
  throw new Error(
    `Unbundled external import(s) found in server.mjs: ${Array.from(unexpectedExternals).join(', ')}`
  );
}

console.log('5. Copying web UI, installers, pdfkit runtime data, documentation, and Flutter bundle...');
copyDirRecursive(path.join(repoRoot, 'dist'), path.join(appBundleDir, 'dist'));
copyDirRecursive(path.join(repoRoot, 'public'), path.join(appBundleDir, 'public'));
copyDirRecursive(path.join(repoRoot, 'installers'), path.join(appBundleDir, 'installers'));
copyDirRecursive(path.join(repoRoot, 'flutter_app'), path.join(appBundleDir, 'flutter_app'), [
  'build',
  '.dart_tool',
]);
const pdfkitDataDir = path.join(repoRoot, 'node_modules', 'pdfkit', 'js', 'data');
if (fs.existsSync(pdfkitDataDir)) {
  copyDirRecursive(pdfkitDataDir, path.join(appBundleDir, 'data'));
} else {
  throw new Error(`Missing required pdfkit runtime data directory: ${pdfkitDataDir}`);
}
const unicodeTrieSrc = path.join(repoRoot, 'node_modules', 'unicode-properties', 'data.trie');
if (fs.existsSync(unicodeTrieSrc)) {
  fs.copyFileSync(unicodeTrieSrc, path.join(appBundleDir, 'data.trie'));
} else {
  throw new Error(`Missing required unicode-properties runtime asset: ${unicodeTrieSrc}`);
}

for (const docFile of ['USER_GUIDE.md', 'USER_MANUAL.md', 'APPLE_AIRPRINT_GUIDE.md', 'README.md']) {
  const srcDoc = path.join(repoRoot, docFile);
  if (fs.existsSync(srcDoc)) {
    fs.copyFileSync(srcDoc, path.join(appBundleDir, docFile));
  }
}

const agentReleaseDir = path.join(repoRoot, 'windows-print-agent', 'release');
if (fs.existsSync(agentReleaseDir)) {
  const exeFiles = fs
    .readdirSync(agentReleaseDir)
    .filter((f) => f.toLowerCase().endsWith('.exe'));
  if (exeFiles.length > 0) {
    const destAgentDir = path.join(appBundleDir, 'windows-print-agent', 'release');
    fs.mkdirSync(destAgentDir, { recursive: true });
    for (const exeFile of exeFiles) {
      fs.copyFileSync(path.join(agentReleaseDir, exeFile), path.join(destAgentDir, exeFile));
    }
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

fs.writeFileSync(
  path.join(appBundleDir, 'package.json'),
  JSON.stringify(
    {
      name: 'localbridge-server-runtime',
      version: rootPkg.version || '1.2.5',
      private: true,
      type: 'module',
    },
    null,
    2
  ),
  'utf8'
);

let commitSha = '';
try {
  commitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim();
} catch {
  commitSha = '';
}

fs.writeFileSync(
  path.join(appBundleDir, 'build-meta.json'),
  JSON.stringify(
    {
      version: rootPkg.version || '1.2.5',
      commitSha,
      builtAt: new Date().toISOString(),
    },
    null,
    2
  ),
  'utf8'
);

console.log('6. Skipping nested npm install (all server dependencies are bundled into server.mjs).');

console.log('7. Preparing desktop installer icons & macOS DMG helper...');
const macHelperScript = path.join(desktopDir, 'macos', 'Fix Mac Damaged Error.command');
if (fs.existsSync(macHelperScript)) {
  try {
    fs.chmodSync(macHelperScript, 0o755);
  } catch {
    // ignore on Windows
  }
}
const icon512 = path.join(repoRoot, 'public', 'pwa-512x512.png');
const icon192 = path.join(repoRoot, 'public', 'pwa-192x192.png');
if (fs.existsSync(icon512)) {
  fs.copyFileSync(icon512, path.join(buildResourcesDir, 'icon.png'));
}
if (fs.existsSync(icon512)) {
  writePngWrappedIco(icon512, path.join(buildResourcesDir, 'icon.ico'));
} else if (fs.existsSync(icon192)) {
  writePngWrappedIco(icon192, path.join(buildResourcesDir, 'icon.ico'));
}

console.log('Desktop bundle ready at desktop/app-bundle.');
