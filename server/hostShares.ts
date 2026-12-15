import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  HostFileEntry,
  HostFolderEntry,
  HostFsPickerResult,
  HostShare,
  HostShareBrowseResult,
} from '../src/types.ts';
import { classifyFile, guessMimeType } from './storage.ts';

function expandUserPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function getSystemRoots(): string[] {
  if (process.platform === 'win32') {
    const drives: string[] = [];
    for (let code = 67; code <= 90; code++) {
      const root = `${String.fromCharCode(code)}:\\`;
      try {
        if (fs.existsSync(root)) drives.push(root);
      } catch {
        // skip inaccessible drive
      }
    }
    return drives.length > 0 ? drives : ['C:\\'];
  }
  return ['/'];
}

export async function browseHostFilesystem(
  requestedPath?: string
): Promise<HostFsPickerResult> {
  const homePath = os.homedir();
  const roots = getSystemRoots();

  let target = requestedPath && requestedPath.trim() ? expandUserPath(requestedPath) : homePath;
  if (target.includes('\0')) {
    throw new Error('Invalid folder path.');
  }

  target = path.resolve(target);
  const stat = await fs.promises.stat(target).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error('Folder does not exist on the host machine.');
  }

  const canonical = await fs.promises.realpath(target).catch(() => target);
  const parsedRoot = path.parse(canonical).root;
  const parent = canonical === parsedRoot ? null : path.dirname(canonical);

  const entries = await fs.promises.readdir(canonical, { withFileTypes: true });
  const directories: Array<{ name: string; fullPath: string }> = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(canonical, entry.name);
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        const s = await fs.promises.stat(full);
        isDir = s.isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) {
      directories.push({ name: entry.name, fullPath: full });
    }
  }

  directories.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return {
    currentPath: canonical,
    parentPath: parent,
    homePath,
    roots,
    directories: directories.slice(0, 400),
  };
}

export async function createHostShareRecord(
  rawPath: string,
  customLabel: string | undefined,
  addedByDevice: string
): Promise<HostShare> {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
    throw new Error('Enter a valid folder path on the host machine.');
  }
  const expanded = expandUserPath(rawPath);
  const resolved = path.resolve(expanded);
  const stat = await fs.promises.stat(resolved).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error('Selected path is not a readable directory on the host.');
  }
  const canonical = await fs.promises.realpath(resolved);
  const label =
    customLabel && customLabel.trim()
      ? customLabel.trim().slice(0, 80)
      : path.basename(canonical) || canonical;

  return {
    id: crypto.randomUUID(),
    label,
    rootPath: canonical,
    addedByDevice: addedByDevice.slice(0, 64) || 'Host Device',
    createdAt: new Date().toISOString(),
    exists: true,
  };
}

export function normalizeRelativePath(rawRel?: string): string {
  if (!rawRel) return '';
  if (rawRel.includes('\0')) {
    throw new Error('Invalid path.');
  }
  const normalizedSlashes = rawRel.replace(/\\/g, '/').trim();
  if (!normalizedSlashes || normalizedSlashes === '/') return '';
  if (path.isAbsolute(rawRel) || /^[a-zA-Z]:/.test(normalizedSlashes)) {
    throw new Error('Absolute paths are not permitted inside shared folders.');
  }
  const segments = normalizedSlashes.split('/').filter((s) => s.length > 0 && s !== '.');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error('Directory traversal is not permitted.');
    }
  }
  return segments.join('/');
}

export async function resolveHostShareTarget(
  share: HostShare,
  rawRelPath: string,
  expectedType: 'dir' | 'file'
): Promise<{
  rootReal: string;
  targetReal: string;
  cleanRelativePath: string;
  stat: fs.Stats;
}> {
  const cleanRelativePath = normalizeRelativePath(rawRelPath);
  const rootStat = await fs.promises.stat(share.rootPath).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error('Shared host folder is currently unavailable on disk.');
  }
  const rootReal = await fs.promises.realpath(share.rootPath);

  const segments = cleanRelativePath ? cleanRelativePath.split('/') : [];
  const candidate = path.resolve(rootReal, ...segments);

  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new Error('Path escapes shared folder boundary.');
  }

  const realTarget = await fs.promises.realpath(candidate).catch(() => {
    throw new Error('Requested file or folder was not found.');
  });

  if (realTarget !== rootReal && !realTarget.startsWith(rootReal + path.sep)) {
    throw new Error('Symlink target escapes shared folder boundary.');
  }

  const targetStat = await fs.promises.stat(realTarget);
  if (expectedType === 'dir' && !targetStat.isDirectory()) {
    throw new Error('Requested path is not a folder.');
  }
  if (expectedType === 'file' && !targetStat.isFile()) {
    throw new Error('Requested path is not a file.');
  }

  return {
    rootReal,
    targetReal: realTarget,
    cleanRelativePath,
    stat: targetStat,
  };
}

export async function listHostShareContents(
  share: HostShare,
  rawRelPath = ''
): Promise<HostShareBrowseResult> {
  const { rootReal, targetReal, cleanRelativePath } = await resolveHostShareTarget(
    share,
    rawRelPath,
    'dir'
  );

  const entries = await fs.promises.readdir(targetReal, { withFileTypes: true });
  const folders: HostFolderEntry[] = [];
  const files: HostFileEntry[] = [];

  for (const entry of entries) {
    const entryFull = path.join(targetReal, entry.name);
    let realEntry: string;
    let st: fs.Stats;
    try {
      realEntry = await fs.promises.realpath(entryFull);
      if (realEntry !== rootReal && !realEntry.startsWith(rootReal + path.sep)) {
        // Confine strictly inside rootReal
        continue;
      }
      st = await fs.promises.stat(realEntry);
    } catch {
      continue;
    }

    const childRel = cleanRelativePath
      ? `${cleanRelativePath}/${entry.name}`
      : entry.name;

    if (st.isDirectory()) {
      folders.push({
        name: entry.name,
        relativePath: childRel,
        modifiedAt: st.mtime.toISOString(),
      });
    } else if (st.isFile()) {
      const mimeType = guessMimeType(entry.name);
      const { extension, category } = classifyFile(entry.name, mimeType);
      files.push({
        shareId: share.id,
        name: entry.name,
        relativePath: childRel,
        mimeType,
        extension,
        category,
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const breadcrumbs: Array<{ label: string; relativePath: string }> = [
    { label: share.label, relativePath: '' },
  ];
  if (cleanRelativePath) {
    const parts = cleanRelativePath.split('/');
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      breadcrumbs.push({ label: part, relativePath: acc });
    }
  }

  return {
    share: { ...share, exists: true },
    currentPath: cleanRelativePath,
    breadcrumbs,
    folders,
    files,
  };
}
