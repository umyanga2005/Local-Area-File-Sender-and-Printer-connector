import { execFile, spawn, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type {
  AppUpdateStatus,
  MobileApkUpdateInfo,
  UpdateState,
  WindowsAgentExeStatus,
} from '../src/types.ts';
import { UPDATES_DIR, resolveUpdateStagingPath } from './storage.ts';

const execFileAsync = promisify(execFile);

export const GITHUB_REPO_OWNER = 'umyanga2005';
export const GITHUB_REPO_NAME = 'Local-Area-File-Sender-and-Printer-connector';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}.git`;
export const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;
export const GITHUB_COMMITS_API = `${GITHUB_API_BASE}/commits/HEAD`;

const MAX_UPDATE_DOWNLOAD_BYTES = 300 * 1024 * 1024; // 300 MB cap

interface GitHubCommitResponse {
  sha?: string;
  commit?: {
    message?: string;
    committer?: {
      date?: string;
    };
  };
}

interface GitHubReleaseAsset {
  id: number;
  name: string;
  size: number;
  url: string;
  browser_download_url: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  target_commitish?: string;
  assets?: GitHubReleaseAsset[];
}

interface GitHubArtifactItem {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  archive_download_url: string;
  created_at?: string;
  workflow_run?: {
    head_sha?: string;
  };
}

interface BuildMeta {
  version?: string;
  commitSha?: string;
  builtAt?: string;
}

export interface TokenProvider {
  getSavedToken: () => string | undefined;
}

let updateInProgress = false;
let lastResolvedRelease: GitHubReleaseResponse | null = null;
let lastMatchedAsset: GitHubReleaseAsset | null = null;

function readEmbeddedBuildMeta(): BuildMeta {
  const candidates = [
    process.env.LOCALBRIDGE_RESOURCES_DIR
      ? path.resolve(process.env.LOCALBRIDGE_RESOURCES_DIR, 'build-meta.json')
      : '',
    path.resolve(process.cwd(), 'build-meta.json'),
    path.resolve(process.cwd(), 'desktop', 'build-meta.json'),
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as BuildMeta;
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch {
      // ignore invalid meta
    }
  }

  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (pkg.version && pkg.version !== '0.0.0') {
        return { version: pkg.version };
      }
    }
  } catch {
    // ignore
  }
  return {};
}

export function getCurrentAppVersion(): string {
  const envVer = (process.env.LOCALBRIDGE_APP_VERSION || '').trim();
  if (envVer) return envVer.replace(/^v/i, '');
  const meta = readEmbeddedBuildMeta();
  if (meta.version && meta.version.trim()) {
    return meta.version.trim().replace(/^v/i, '');
  }
  return '1.2.5';
}

export function getInstallMode(): 'git' | 'packaged' | 'archive' {
  if (fs.existsSync(path.resolve(process.cwd(), '.git'))) {
    return 'git';
  }
  if (process.env.LOCALBRIDGE_PACKAGED === '1' || Boolean(process.env.APPIMAGE)) {
    return 'packaged';
  }
  return 'archive';
}

/**
 * Compares two semver strings (ignoring leading 'v' or '+build').
 * Returns 1 if b > a, 0 if equal, -1 if a > b.
 */
export function compareSemver(aRaw: string | null | undefined, bRaw: string | null | undefined): number {
  const parse = (val?: string | null): number[] | null => {
    if (!val) return null;
    const cleaned = val.trim().replace(/^v/i, '').split(/[+-]/)[0];
    const parts = cleaned.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length === 0 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
      return null;
    }
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };

  const a = parse(aRaw);
  const b = parse(bRaw);
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i++) {
    if (b[i] > a[i]) return 1;
    if (b[i] < a[i]) return -1;
  }
  return 0;
}

let currentStatus: AppUpdateStatus = {
  state: 'idle',
  repoUrl: GITHUB_REPO_URL,
  installMode: getInstallMode(),
  updateMethod: 'none',
  currentVersion: getCurrentAppVersion(),
  latestVersion: null,
  releaseTag: null,
  releaseNotes: null,
  installerAssetName: null,
  installerAssetSizeBytes: null,
  downloadedInstallerPath: null,
  downloadProgress: null,
  currentCommit: null,
  latestCommit: null,
  latestMessage: null,
  latestDate: null,
  checkedAt: null,
  updateAvailable: false,
  canAutoUpdate: fs.existsSync(path.resolve(process.cwd(), '.git')) || getInstallMode() === 'packaged',
  tokenConfigured: false,
  tokenSource: 'none',
  authRequired: false,
  detail: 'Not checked yet.',
};

function resolveTokenInfo(provider?: TokenProvider): {
  token: string;
  source: 'env' | 'saved' | 'none';
} {
  const envToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (envToken) {
    return { token: envToken, source: 'env' };
  }
  const saved = (provider?.getSavedToken() || '').trim();
  if (saved) {
    return { token: saved, source: 'saved' };
  }
  return { token: '', source: 'none' };
}

export function sanitizeSecretText(text: string, token?: string): string {
  let out = text;
  if (token && token.length > 3) {
    out = out.split(token).join('***');
    const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
    out = out.split(basic).join('***');
  }
  return out.replace(/https:\/\/[^/@\s]+@github\.com/gi, 'https://***@github.com');
}

export function getCurrentUpdateStatus(provider?: TokenProvider): AppUpdateStatus {
  const mode = getInstallMode();
  const tokenInfo = resolveTokenInfo(provider);
  return {
    ...currentStatus,
    installMode: mode,
    currentVersion: getCurrentAppVersion(),
    canAutoUpdate: mode === 'git' || Boolean(lastMatchedAsset) || mode === 'packaged',
    tokenConfigured: tokenInfo.source !== 'none',
    tokenSource: tokenInfo.source,
  };
}

function setStatus(
  patch: Partial<AppUpdateStatus>,
  onChange?: (status: AppUpdateStatus) => void,
  provider?: TokenProvider
): AppUpdateStatus {
  const mode = getInstallMode();
  const tokenInfo = resolveTokenInfo(provider);
  const nextUpdateMethod =
    patch.updateMethod ??
    (mode === 'git'
      ? 'git-pull'
      : lastMatchedAsset
        ? 'release-installer'
        : currentStatus.updateMethod || 'none');

  currentStatus = {
    ...currentStatus,
    ...patch,
    repoUrl: GITHUB_REPO_URL,
    installMode: mode,
    currentVersion: getCurrentAppVersion(),
    updateMethod: nextUpdateMethod,
    canAutoUpdate: mode === 'git' || Boolean(lastMatchedAsset) || nextUpdateMethod === 'archive-overlay',
    tokenConfigured: tokenInfo.source !== 'none',
    tokenSource: tokenInfo.source,
  };
  onChange?.(currentStatus);
  return currentStatus;
}

function buildGitEnv(token?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
  if (token && token.trim()) {
    const basic = Buffer.from(`x-access-token:${token.trim()}`, 'utf8').toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

async function runGit(args: string[], timeoutMs = 15_000, token?: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-c', 'core.fileMode=false', ...args], {
      cwd: process.cwd(),
      timeout: timeoutMs,
      env: buildGitEnv(token),
    });
    return stdout.trim();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Git command failed.';
    throw new Error(sanitizeSecretText(rawMsg, token));
  }
}

async function resolveEffectiveRemote(token?: string): Promise<string> {
  if (token && token.trim()) {
    return GITHUB_REPO_URL;
  }
  if (fs.existsSync(path.resolve(process.cwd(), '.git'))) {
    try {
      const originUrl = await runGit(['remote', 'get-url', 'origin'], 4000);
      if (
        originUrl &&
        originUrl.toLowerCase().includes('local-area-file-sender-and-printer-connector')
      ) {
        return 'origin';
      }
    } catch {
      // ignore missing origin
    }
  }
  return GITHUB_REPO_URL;
}

async function runNpm(
  args: string[],
  timeoutMs = 180_000,
  options?: { includeDev?: boolean }
): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options?.includeDev) {
    delete env.NODE_ENV;
    delete env.NPM_CONFIG_OMIT;
  }
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    await execFileAsync(comspec, ['/d', '/c', 'npm', ...args], {
      cwd: process.cwd(),
      timeout: timeoutMs,
      env,
    });
    return;
  }
  await execFileAsync('npm', args, {
    cwd: process.cwd(),
    timeout: timeoutMs,
    env,
  });
}

async function getLocalGitHead(): Promise<{ full: string; short: string } | null> {
  if (fs.existsSync(path.resolve(process.cwd(), '.git'))) {
    try {
      const full = await runGit(['rev-parse', 'HEAD'], 5000);
      if (full) {
        return { full, short: full.slice(0, 7) };
      }
    } catch {
      // ignore
    }
  }
  const meta = readEmbeddedBuildMeta();
  if (meta.commitSha && /^[0-9a-f]{7,40}$/i.test(meta.commitSha)) {
    return { full: meta.commitSha, short: meta.commitSha.slice(0, 7) };
  }
  return null;
}

type RemoteHeadOutcome =
  | {
      kind: 'ok';
      full: string;
      short: string;
      message: string | null;
      date: string | null;
    }
  | {
      kind: 'auth-required';
      reason: string;
    }
  | {
      kind: 'offline';
      reason: string;
    };

function isGitAuthFailure(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('authentication failed') ||
    lower.includes('could not read username') ||
    lower.includes('permission denied') ||
    lower.includes('repository not found') ||
    lower.includes('invalid username or password') ||
    lower.includes('terminal prompts disabled') ||
    lower.includes('returned error: 401') ||
    lower.includes('returned error: 403') ||
    lower.includes('403') ||
    lower.includes('401')
  );
}

function buildGitHubHeaders(token?: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'DragonGroup-LocalBridge-Updater',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

function isAllowedGitHubDownloadHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'github.com' ||
    host === 'api.github.com' ||
    host === 'codeload.github.com' ||
    host.endsWith('.github.com') ||
    host.endsWith('.githubusercontent.com') ||
    host.endsWith('.blob.core.windows.net') ||
    host.endsWith('.s3.amazonaws.com')
  );
}

/**
 * Fetches binary asset/archive from GitHub API safely, stripping the Bearer
 * Authorization header on redirects to external S3/Azure CDN hosts.
 */
async function downloadGitHubBinary(
  initialUrl: string,
  token: string | undefined,
  accept: string,
  onProgress?: (pct: number) => void
): Promise<Buffer> {
  let currentUrl = initialUrl;
  let res: Response | null = null;

  for (let hop = 0; hop < 5; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !isAllowedGitHubDownloadHost(parsed.hostname)) {
      throw new Error(`Blocked unexpected download redirect host: ${parsed.hostname}`);
    }

    const isGitHubApi = parsed.hostname === 'api.github.com' || parsed.hostname === 'github.com';
    const headers: Record<string, string> = {
      'User-Agent': 'DragonGroup-LocalBridge-Updater',
      Accept: accept,
    };
    if (isGitHubApi && token && token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }

    res = await fetch(currentUrl, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`GitHub download redirect (${res.status}) missing location.`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    break;
  }

  if (!res || !res.ok || !res.body) {
    throw new Error(`GitHub asset download failed (HTTP ${res?.status ?? 0}).`);
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  if (contentLength > MAX_UPDATE_DOWNLOAD_BYTES) {
    throw new Error('Update package exceeds maximum allowed size (300 MB).');
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let totalRead = 0;
  let lastReportedPct = -1;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      totalRead += value.byteLength;
      if (totalRead > MAX_UPDATE_DOWNLOAD_BYTES) {
        throw new Error('Update package exceeded maximum allowed size (300 MB).');
      }
      chunks.push(Buffer.from(value));
      if (contentLength > 0 && onProgress) {
        const pct = Math.min(99, Math.round((totalRead / contentLength) * 100));
        if (pct !== lastReportedPct) {
          lastReportedPct = pct;
          onProgress(pct);
        }
      }
    }
  }

  onProgress?.(100);
  return Buffer.concat(chunks);
}

async function fetchLatestGitHubRelease(
  token?: string
): Promise<{ release: GitHubReleaseResponse | null; authRequired: boolean; reason?: string }> {
  try {
    const res = await fetch(`${GITHUB_API_BASE}/releases?per_page=5`, {
      headers: buildGitHubHeaders(token),
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 401 || res.status === 403) {
      return {
        release: null,
        authRequired: true,
        reason: 'GitHub rejected the access token while checking Releases.',
      };
    }
    if (res.status === 404) {
      return {
        release: null,
        authRequired: !token,
        reason: token
          ? 'Repository releases returned 404 (verify token Contents read permission).'
          : 'Repository is private. Add a GitHub Personal Access Token to check Releases.',
      };
    }
    if (!res.ok) {
      return { release: null, authRequired: false };
    }

    const list = (await res.json()) as GitHubReleaseResponse[];
    const picked = Array.isArray(list)
      ? list.find((r) => !r.draft) || null
      : null;
    return { release: picked, authRequired: false };
  } catch {
    return { release: null, authRequired: false };
  }
}

function selectMatchingOsInstallerAsset(release: GitHubReleaseResponse | null): GitHubReleaseAsset | null {
  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) {
    return null;
  }

  const assets = release.assets;
  const arch = process.arch; // x64 | arm64 | ia32

  if (process.platform === 'win32') {
    const exeAssets = assets.filter(
      (a) =>
        a.name.toLowerCase().endsWith('.exe') &&
        !/print[-_]?agent/i.test(a.name)
    );
    return (
      exeAssets.find((a) => a.name.toLowerCase().includes(arch)) ||
      exeAssets.find((a) => a.name.toLowerCase().includes('setup')) ||
      exeAssets[0] ||
      null
    );
  }

  if (process.platform === 'darwin') {
    const dmgAssets = assets.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
    return (
      dmgAssets.find((a) => a.name.toLowerCase().includes(arch)) ||
      dmgAssets.find((a) => a.name.toLowerCase().includes('universal')) ||
      dmgAssets[0] ||
      null
    );
  }

  if (process.platform === 'linux') {
    const appImages = assets.filter((a) => a.name.toLowerCase().endsWith('.appimage'));
    const debs = assets.filter((a) => a.name.toLowerCase().endsWith('.deb'));
    const debArch = arch === 'arm64' ? 'arm64' : 'amd64';
    const appArch = arch === 'arm64' ? 'arm64' : 'x86_64';

    if (process.env.APPIMAGE && appImages.length > 0) {
      return (
        appImages.find((a) => a.name.toLowerCase().includes(appArch)) ||
        appImages[0]
      );
    }
    if (debs.length > 0) {
      return (
        debs.find((a) => a.name.toLowerCase().includes(debArch)) ||
        debs[0]
      );
    }
    return appImages[0] || null;
  }

  return null;
}

async function fetchRemoteHeadInfo(token?: string): Promise<RemoteHeadOutcome> {
  let apiAuthReason: string | null = null;
  let apiNetworkFailed = false;

  try {
    const res = await fetch(GITHUB_COMMITS_API, {
      headers: buildGitHubHeaders(token),
      signal: AbortSignal.timeout(8000),
    });

    if (res.ok) {
      const data = (await res.json()) as GitHubCommitResponse;
      if (data.sha && /^[0-9a-f]{7,40}$/i.test(data.sha)) {
        const firstLine = data.commit?.message?.split(/\r?\n/)[0]?.trim() || null;
        return {
          kind: 'ok',
          full: data.sha,
          short: data.sha.slice(0, 7),
          message: firstLine,
          date: data.commit?.committer?.date || null,
        };
      }
    } else if (res.status === 401 || res.status === 403) {
      apiAuthReason =
        'GitHub rejected the access token (check token validity and Contents read permission).';
    } else if (res.status === 404) {
      apiAuthReason = token
        ? 'GitHub returned 404 — verify the token has access to this private repository.'
        : 'Repository is private. Add a GitHub Personal Access Token below (or use SSH / git credentials on the host).';
    }
  } catch {
    apiNetworkFailed = true;
  }

  // Fallback to git ls-remote when .git or git CLI is available
  try {
    const remote = await resolveEffectiveRemote(token);
    const out = await runGit(['ls-remote', remote, 'HEAD'], 10_000, token);
    const firstToken = out.split(/\s+/)[0]?.trim();
    if (firstToken && /^[0-9a-f]{7,40}$/i.test(firstToken)) {
      return {
        kind: 'ok',
        full: firstToken,
        short: firstToken.slice(0, 7),
        message: null,
        date: null,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (isGitAuthFailure(msg)) {
      return {
        kind: 'auth-required',
        reason:
          apiAuthReason ||
          'Private repository authentication failed. Save a GitHub Personal Access Token below.',
      };
    }
  }

  if (apiAuthReason && !apiNetworkFailed) {
    return {
      kind: 'auth-required',
      reason: apiAuthReason,
    };
  }

  return {
    kind: 'offline',
    reason: 'GitHub unreachable right now (offline LAN mode active).',
  };
}

export async function checkForGitHubUpdates(
  onChange?: (status: AppUpdateStatus) => void,
  provider?: TokenProvider
): Promise<AppUpdateStatus> {
  if (updateInProgress) {
    return getCurrentUpdateStatus(provider);
  }

  const tokenInfo = resolveTokenInfo(provider);
  const localHead = await getLocalGitHead();
  const currentVersion = getCurrentAppVersion();
  const mode = getInstallMode();

  setStatus(
    {
      state: 'checking',
      currentCommit: localHead?.short || null,
      currentVersion,
      authRequired: false,
      detail: 'Checking private GitHub repository & releases...',
    },
    onChange,
    provider
  );

  const [remoteOutcome, releaseResult] = await Promise.all([
    fetchRemoteHeadInfo(tokenInfo.token),
    fetchLatestGitHubRelease(tokenInfo.token),
  ]);

  const checkedAt = new Date().toISOString();
  lastResolvedRelease = releaseResult.release;
  lastMatchedAsset = selectMatchingOsInstallerAsset(releaseResult.release);

  const releaseTag = releaseResult.release?.tag_name?.trim() || null;
  const releaseVersion = releaseTag ? releaseTag.replace(/^v/i, '') : null;
  const releaseNotes = releaseResult.release?.body?.trim() || null;

  if (remoteOutcome.kind === 'auth-required' && !releaseResult.release) {
    return setStatus(
      {
        state: 'error',
        currentCommit: localHead?.short || null,
        currentVersion,
        checkedAt,
        updateAvailable: false,
        authRequired: true,
        detail: remoteOutcome.reason,
      },
      onChange,
      provider
    );
  }

  if (remoteOutcome.kind === 'offline' && !releaseResult.release) {
    return setStatus(
      {
        state: 'offline',
        currentCommit: localHead?.short || null,
        currentVersion,
        checkedAt,
        updateAvailable: false,
        authRequired: false,
        detail: remoteOutcome.reason,
      },
      onChange,
      provider
    );
  }

  const latestCommit = remoteOutcome.kind === 'ok' ? remoteOutcome.short : null;
  const latestMessage =
    remoteOutcome.kind === 'ok'
      ? remoteOutcome.message
      : releaseResult.release?.name || releaseTag || null;
  const latestDate =
    remoteOutcome.kind === 'ok'
      ? remoteOutcome.date
      : releaseResult.release?.published_at || null;

  const commitDiffers =
    remoteOutcome.kind === 'ok' &&
    Boolean(localHead) &&
    localHead!.full.toLowerCase() !== remoteOutcome.full.toLowerCase();

  const semverNewer = releaseVersion
    ? compareSemver(currentVersion, releaseVersion) > 0
    : false;

  if (mode === 'git') {
    const hasUpdate = commitDiffers || semverNewer;
    return setStatus(
      {
        state: hasUpdate ? 'update-available' : 'up-to-date',
        updateMethod: 'git-pull',
        currentCommit: localHead?.short || null,
        latestCommit,
        latestMessage,
        latestDate,
        currentVersion,
        latestVersion: releaseVersion,
        releaseTag,
        releaseNotes,
        installerAssetName: lastMatchedAsset?.name || null,
        installerAssetSizeBytes: lastMatchedAsset?.size || null,
        checkedAt,
        updateAvailable: hasUpdate,
        authRequired: false,
        detail: hasUpdate
          ? `New update available (${releaseTag || latestCommit || 'HEAD'}).`
          : `Up to date (${localHead?.short || `v${currentVersion}`}).`,
      },
      onChange,
      provider
    );
  }

  // Packaged desktop (.deb / .AppImage / .exe / .dmg) or archive install
  const hasReleaseInstaller = Boolean(lastMatchedAsset) && (semverNewer || commitDiffers);
  const hasUpdate = semverNewer || commitDiffers;
  const method = lastMatchedAsset
    ? 'release-installer'
    : 'archive-overlay';

  let detail: string;
  if (hasReleaseInstaller && lastMatchedAsset) {
    detail = `Update ${releaseTag || latestCommit} ready (${lastMatchedAsset.name}). Click Update & Install.`;
  } else if (hasUpdate && !lastMatchedAsset) {
    detail = `New commit ${latestCommit || ''} found on GitHub. Click Update to fetch latest runtime overlay or publish a Release installer.`;
  } else if (releaseTag && compareSemver(currentVersion, releaseVersion) === 0 && !commitDiffers) {
    detail = `Up to date (v${currentVersion}${localHead ? ` · ${localHead.short}` : ''}).`;
  } else {
    detail = `Installed v${currentVersion}${localHead ? ` (${localHead.short})` : ''}${latestCommit ? ` · GitHub HEAD ${latestCommit}` : ''}.`;
  }

  return setStatus(
    {
      state: hasUpdate ? 'update-available' : 'up-to-date',
      updateMethod: method,
      currentCommit: localHead?.short || null,
      latestCommit,
      latestMessage,
      latestDate,
      currentVersion,
      latestVersion: releaseVersion,
      releaseTag,
      releaseNotes,
      installerAssetName: lastMatchedAsset?.name || null,
      installerAssetSizeBytes: lastMatchedAsset?.size || null,
      checkedAt,
      updateAvailable: hasUpdate,
      authRequired: false,
      detail,
    },
    onChange,
    provider
  );
}

/**
 * Pure-Node safe TAR (ustar) extractor with strict path confinement and no shell execution.
 */
function extractSafeTarGzSubtree(
  tarGzBytes: Buffer,
  destRoot: string,
  wantedTopDirs: string[]
): number {
  const tarBuf = zlib.gunzipSync(tarGzBytes);
  let offset = 0;
  let extracted = 0;
  const normalizedRoot = path.resolve(destRoot);
  fs.mkdirSync(normalizedRoot, { recursive: true });

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullHeaderPath = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const sizeOctal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const fileSize = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;

    if (!Number.isFinite(fileSize) || fileSize < 0) {
      break;
    }

    const paddedSize = Math.ceil(fileSize / 512) * 512;
    const fileBytes = tarBuf.subarray(offset, offset + fileSize);
    offset += paddedSize;

    // Only extract regular files ('0' or '\0')
    if (typeFlag !== '0' && typeFlag !== '\0') {
      continue;
    }

    // GitHub tarball wraps files under "<owner>-<repo>-<sha>/..."
    const slashIdx = fullHeaderPath.indexOf('/');
    const relFromRepo = slashIdx >= 0 ? fullHeaderPath.slice(slashIdx + 1) : fullHeaderPath;
    if (!relFromRepo || relFromRepo.includes('..') || path.isAbsolute(relFromRepo)) {
      continue;
    }

    const cleanParts = relFromRepo.split('/').filter((p) => p && p !== '.');
    if (cleanParts.length === 0 || !wantedTopDirs.includes(cleanParts[0])) {
      continue;
    }

    const targetPath = path.resolve(normalizedRoot, ...cleanParts);
    if (!targetPath.startsWith(normalizedRoot + path.sep)) {
      continue;
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, fileBytes);
    extracted++;
  }

  return extracted;
}

/**
 * Pure-Node PKZIP extractor for a single entry matching suffix (used to extract .apk from GitHub Actions artifact ZIP).
 */
function extractFirstMatchingZipEntry(
  zipBuf: Buffer,
  extensionSuffix: string
): { name: string; data: Buffer } | null {
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) {
      break;
    }
    const flags = zipBuf.readUInt16LE(offset + 6);
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > zipBuf.length) break;

    const entryName = zipBuf.subarray(nameStart, nameEnd).toString('utf8');
    const dataStart = nameEnd + extraLen;

    // Handle streaming data descriptor (bit 3) if compSize == 0
    let actualCompSize = compSize;
    if ((flags & 0x08) !== 0 && actualCompSize === 0) {
      // Search central directory for true size
      const cdResult = findEntryFromCentralDirectory(zipBuf, entryName);
      if (!cdResult) break;
      actualCompSize = cdResult.compSize;
    }

    const dataEnd = dataStart + actualCompSize;
    if (dataEnd > zipBuf.length) break;

    const cleanName = path.basename(entryName);
    if (
      !entryName.includes('..') &&
      cleanName.toLowerCase().endsWith(extensionSuffix.toLowerCase())
    ) {
      const payload = zipBuf.subarray(dataStart, dataEnd);
      if (method === 0) {
        return { name: cleanName, data: Buffer.from(payload) };
      }
      if (method === 8) {
        return { name: cleanName, data: zlib.inflateRawSync(payload) };
      }
    }

    offset = dataEnd + ((flags & 0x08) !== 0 ? 16 : 0);
  }

  // Fallback scan via central directory in case local headers used data descriptors
  const cdEntry = scanCentralDirectoryForSuffix(zipBuf, extensionSuffix);
  if (cdEntry) {
    const lhOffset = cdEntry.localHeaderOffset;
    if (lhOffset + 30 <= zipBuf.length && zipBuf.readUInt32LE(lhOffset) === 0x04034b50) {
      const nameLen = zipBuf.readUInt16LE(lhOffset + 26);
      const extraLen = zipBuf.readUInt16LE(lhOffset + 28);
      const dataStart = lhOffset + 30 + nameLen + extraLen;
      const dataEnd = dataStart + cdEntry.compSize;
      if (dataEnd <= zipBuf.length) {
        const payload = zipBuf.subarray(dataStart, dataEnd);
        if (cdEntry.method === 0) {
          return { name: path.basename(cdEntry.name), data: Buffer.from(payload) };
        }
        if (cdEntry.method === 8) {
          return { name: path.basename(cdEntry.name), data: zlib.inflateRawSync(payload) };
        }
      }
    }
  }

  return null;
}

function findEntryFromCentralDirectory(
  zipBuf: Buffer,
  targetName: string
): { compSize: number; method: number; localHeaderOffset: number } | null {
  const found = scanCentralDirectory(zipBuf, (name) => name === targetName);
  return found;
}

function scanCentralDirectoryForSuffix(
  zipBuf: Buffer,
  suffix: string
): { name: string; compSize: number; method: number; localHeaderOffset: number } | null {
  return scanCentralDirectory(
    zipBuf,
    (name) => !name.includes('..') && name.toLowerCase().endsWith(suffix.toLowerCase())
  );
}

function scanCentralDirectory(
  zipBuf: Buffer,
  predicate: (name: string) => boolean
): { name: string; compSize: number; method: number; localHeaderOffset: number } | null {
  for (let i = zipBuf.length - 22; i >= 0; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      const cdOffset = zipBuf.readUInt32LE(i + 16);
      const totalEntries = zipBuf.readUInt16LE(i + 10);
      let pos = cdOffset;
      for (let e = 0; e < totalEntries && pos + 46 <= zipBuf.length; e++) {
        if (zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
        const method = zipBuf.readUInt16LE(pos + 10);
        const compSize = zipBuf.readUInt32LE(pos + 20);
        const nameLen = zipBuf.readUInt16LE(pos + 28);
        const extraLen = zipBuf.readUInt16LE(pos + 30);
        const commentLen = zipBuf.readUInt16LE(pos + 32);
        const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
        const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        if (predicate(name)) {
          return { name, compSize, method, localHeaderOffset };
        }
        pos += 46 + nameLen + extraLen + commentLen;
      }
      break;
    }
  }
  return null;
}

async function launchDownloadedInstaller(
  downloadedPath: string,
  prepareForRestart: () => Promise<void>,
  onChange: (status: AppUpdateStatus) => void,
  provider?: TokenProvider
): Promise<void> {
  const ext = path.extname(downloadedPath).toLowerCase();

  // Linux AppImage atomic self-replacement
  if (process.platform === 'linux' && ext === '.appimage') {
    fs.chmodSync(downloadedPath, 0o755);
    const currentAppImage = process.env.APPIMAGE;
    if (currentAppImage && fs.existsSync(currentAppImage)) {
      const backupPath = `${currentAppImage}.bak`;
      try {
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
        fs.renameSync(currentAppImage, backupPath);
        fs.copyFileSync(downloadedPath, currentAppImage);
        fs.chmodSync(currentAppImage, 0o755);
      } catch (err) {
        // Restore backup if replacement failed
        if (fs.existsSync(backupPath) && !fs.existsSync(currentAppImage)) {
          fs.renameSync(backupPath, currentAppImage);
        }
        throw err;
      }

      setStatus(
        {
          state: 'restarting',
          downloadedInstallerPath: downloadedPath,
          detail: 'New AppImage installed! Relaunching DragonGroup LocalBridge LAN...',
        },
        onChange,
        provider
      );

      await new Promise((r) => setTimeout(r, 400));
      await prepareForRestart();
      const child = spawn(currentAppImage, [], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      setTimeout(() => process.exit(0), 200);
      return;
    }
  }

  if (process.platform === 'win32' && ext === '.exe') {
    setStatus(
      {
        state: 'restarting',
        downloadedInstallerPath: downloadedPath,
        detail: `Launching ${path.basename(downloadedPath)} installer...`,
      },
      onChange,
      provider
    );
    await new Promise((r) => setTimeout(r, 400));
    await prepareForRestart();
    const child = spawn(downloadedPath, [], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    setTimeout(() => process.exit(0), 250);
    return;
  }

  if (process.platform === 'darwin' && ext === '.dmg') {
    // Strip any macOS quarantine attributes so Gatekeeper does not flag the mounted DMG or app as damaged
    try {
      await execFileAsync('xattr', ['-cr', downloadedPath], { timeout: 10_000 });
    } catch {
      try {
        await execFileAsync('xattr', ['-d', 'com.apple.quarantine', downloadedPath], {
          timeout: 10_000,
        });
      } catch {
        // ignore if quarantine attribute is not set
      }
    }
    const child = spawn('open', [downloadedPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    setStatus(
      {
        state: 'up-to-date',
        updateAvailable: false,
        downloadedInstallerPath: downloadedPath,
        detail: `Opened ${path.basename(downloadedPath)} (quarantine cleared). Drag DragonGroup LocalBridge LAN to Applications or run "Fix Mac Damaged Error.command" inside the DMG to finish updating.`,
      },
      onChange,
      provider
    );
    return;
  }

  if (process.platform === 'linux') {
    try {
      const child = spawn('xdg-open', [downloadedPath], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch {
      // ignore headless environments without xdg-open
    }
    setStatus(
      {
        state: 'up-to-date',
        updateAvailable: false,
        downloadedInstallerPath: downloadedPath,
        detail: `Update package saved to ${downloadedPath}. Open or install via your package manager.`,
      },
      onChange,
      provider
    );
    return;
  }

  setStatus(
    {
      state: 'up-to-date',
      updateAvailable: false,
      downloadedInstallerPath: downloadedPath,
      detail: `Update package downloaded to ${downloadedPath}.`,
    },
    onChange,
    provider
  );
}

export async function applyGitHubUpdate(
  onChange: (status: AppUpdateStatus) => void,
  prepareForRestart: () => Promise<void>,
  provider?: TokenProvider
): Promise<void> {
  if (updateInProgress) {
    throw new Error('An update is already in progress.');
  }

  const mode = getInstallMode();
  const tokenInfo = resolveTokenInfo(provider);
  updateInProgress = true;
  const setStep = (state: UpdateState, detail: string, extra?: Partial<AppUpdateStatus>) =>
    setStatus({ state, detail, authRequired: false, ...extra }, onChange, provider);

  try {
    if (mode === 'git') {
      setStep('pulling', 'Pulling latest commits from GitHub...');
      const remote = await resolveEffectiveRemote(tokenInfo.token);
      await runGit(['pull', '--ff-only', remote, 'HEAD'], 60_000, tokenInfo.token);

      setStep('installing', 'Installing updated dependencies...');
      await runNpm(['install', '--legacy-peer-deps', '--include=dev'], 180_000, {
        includeDev: true,
      });

      setStep('building', 'Rebuilding DragonGroup LocalBridge LAN web interface...');
      await runNpm(['run', 'build'], 180_000);

      const newHead = await getLocalGitHead();
      setStatus(
        {
          state: 'restarting',
          currentCommit: newHead?.short || currentStatus.currentCommit,
          latestCommit: newHead?.short || currentStatus.latestCommit,
          updateAvailable: false,
          authRequired: false,
          checkedAt: new Date().toISOString(),
          detail: 'Update complete! Restarting server now...',
        },
        onChange,
        provider
      );

      await new Promise((r) => setTimeout(r, 450));
      await prepareForRestart();

      const tsxCli = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
      const serverEntry = path.resolve(process.cwd(), 'server.ts');
      const args = fs.existsSync(tsxCli) ? [tsxCli, serverEntry] : [serverEntry];

      let stdioOption: StdioOptions = 'ignore';
      try {
        const logDir = path.resolve(UPDATES_DIR, '..');
        fs.mkdirSync(logDir, { recursive: true });
        const logFd = fs.openSync(path.resolve(logDir, 'server.log'), 'a');
        stdioOption = ['ignore', logFd, logFd];
      } catch {
        stdioOption = 'ignore';
      }

      const child = spawn(process.execPath, args, {
        cwd: process.cwd(),
        env: { ...process.env },
        detached: true,
        stdio: stdioOption,
      });
      child.unref();

      setTimeout(() => {
        process.exit(0);
      }, 150);
      return;
    }

    // Packaged / Archive install update path
    if (!lastMatchedAsset) {
      const releaseRes = await fetchLatestGitHubRelease(tokenInfo.token);
      lastResolvedRelease = releaseRes.release;
      lastMatchedAsset = selectMatchingOsInstallerAsset(releaseRes.release);
    }

    if (lastMatchedAsset) {
      const asset = lastMatchedAsset;
      setStep('downloading', `Downloading ${asset.name} from private GitHub Release...`, {
        downloadProgress: 0,
      });

      const binary = await downloadGitHubBinary(
        asset.url,
        tokenInfo.token,
        'application/octet-stream',
        (pct) => {
          setStep('downloading', `Downloading ${asset.name} (${pct}%)...`, {
            downloadProgress: pct,
          });
        }
      );

      const stagedInstallerPath = resolveUpdateStagingPath(asset.name);
      fs.writeFileSync(stagedInstallerPath, binary);

      setStep('installing', `Preparing ${asset.name}...`, {
        downloadProgress: 100,
        downloadedInstallerPath: stagedInstallerPath,
      });

      await launchDownloadedInstaller(stagedInstallerPath, prepareForRestart, onChange, provider);
      updateInProgress = false;
      return;
    }

    // Fallback: download repository tarball and extract prebuilt dist/docs if present
    setStep('downloading', 'Downloading repository archive from private GitHub...', {
      downloadProgress: 0,
    });
    const tarGz = await downloadGitHubBinary(
      `${GITHUB_API_BASE}/tarball/HEAD`,
      tokenInfo.token,
      'application/vnd.github+json',
      (pct) => {
        setStep('downloading', `Downloading archive (${pct}%)...`, {
          downloadProgress: pct,
        });
      }
    );

    const liveOverlayDir = path.resolve(UPDATES_DIR, 'live-overlay');
    const stagingOverlayDir = path.resolve(UPDATES_DIR, 'live-overlay.staging');
    fs.rmSync(stagingOverlayDir, { recursive: true, force: true });
    const count = extractSafeTarGzSubtree(tarGz, stagingOverlayDir, [
      'dist',
      'public',
      'USER_GUIDE.md',
      'USER_MANUAL.md',
      'APPLE_AIRPRINT_GUIDE.md',
    ]);

    const stagingDist = path.resolve(stagingOverlayDir, 'dist');
    const stagingIndex = path.resolve(stagingDist, 'index.html');
    const stagingAssets = path.resolve(stagingDist, 'assets');
    const hasValidIndex =
      fs.existsSync(stagingIndex) &&
      fs.statSync(stagingIndex).isFile() &&
      /<(html|!doctype|div)/i.test(fs.readFileSync(stagingIndex, 'utf8'));
    const hasAssets =
      fs.existsSync(stagingAssets) &&
      fs.statSync(stagingAssets).isDirectory() &&
      fs.readdirSync(stagingAssets).length > 0;

    if (count > 0 && hasValidIndex && hasAssets) {
      fs.rmSync(liveOverlayDir, { recursive: true, force: true });
      fs.renameSync(stagingOverlayDir, liveOverlayDir);
      setStatus(
        {
          state: 'restarting',
          updateAvailable: false,
          checkedAt: new Date().toISOString(),
          detail: 'Downloaded updated web bundle. Relaunch the desktop app to apply.',
        },
        onChange,
        provider
      );
      updateInProgress = false;
      return;
    }

    fs.rmSync(stagingOverlayDir, { recursive: true, force: true });
    updateInProgress = false;
    setStatus(
      {
        state: 'error',
        detail:
          'No prebuilt OS installer (.exe / .dmg / .deb / .AppImage) is attached to a GitHub Release yet. Run the GitHub Actions Desktop Installers workflow or push a v* tag.',
      },
      onChange,
      provider
    );
  } catch (err) {
    updateInProgress = false;
    const rawMessage = err instanceof Error ? err.message : 'GitHub update failed.';
    const message = sanitizeSecretText(rawMessage, tokenInfo.token);
    const needsAuth = isGitAuthFailure(message);
    setStatus(
      {
        state: 'error',
        authRequired: needsAuth,
        detail: needsAuth
          ? 'Private repository authentication failed. Check your GitHub Token or host git credentials.'
          : message,
      },
      onChange,
      provider
    );
    throw new Error(message);
  }
}

export interface RemoteApkResolution {
  info: MobileApkUpdateInfo;
  downloadUrl: string | null;
  isArtifactZip: boolean;
}

export async function resolveMobileApkUpdate(
  currentClientVersion: string | undefined,
  provider?: TokenProvider,
  localApkInfo?: { exists: boolean; sizeBytes: number; filename: string }
): Promise<RemoteApkResolution> {
  const tokenInfo = resolveTokenInfo(provider);
  const checkedAt = new Date().toISOString();
  const cleanClientVer = currentClientVersion?.trim().replace(/^v/i, '') || null;

  const [relResult, headOutcome] = await Promise.all([
    fetchLatestGitHubRelease(tokenInfo.token),
    fetchRemoteHeadInfo(tokenInfo.token),
  ]);

  const latestCommit = headOutcome.kind === 'ok' ? headOutcome.short : null;

  // 1. Prefer an .apk asset from the latest GitHub Release
  const release = relResult.release;
  const releaseApk = release?.assets?.find((a) =>
    a.name.toLowerCase().endsWith('.apk')
  );
  if (release && releaseApk) {
    const tag = release.tag_name?.trim() || null;
    const latestVer = tag ? tag.replace(/^v/i, '') : null;
    const isNewer =
      Boolean(cleanClientVer && latestVer && compareSemver(cleanClientVer, latestVer) > 0) ||
      (!cleanClientVer && Boolean(latestVer));

    return {
      downloadUrl: releaseApk.url,
      isArtifactZip: false,
      info: {
        currentVersion: cleanClientVer,
        latestVersion: latestVer,
        latestTag: tag,
        latestCommit,
        updateAvailable: isNewer,
        apkAvailable: true,
        source: 'github-release',
        apkFilename: releaseApk.name,
        apkSizeBytes: releaseApk.size,
        releaseNotes: release.body?.trim() || release.name || null,
        checkedAt,
        tokenConfigured: tokenInfo.source !== 'none',
        authRequired: false,
        detail: isNewer
          ? `APK ${tag} (${(releaseApk.size / (1024 * 1024)).toFixed(1)} MB) is ready on GitHub Releases.`
          : `Android app is up to date (${tag || latestCommit || 'latest'}).`,
      },
    };
  }

  // 2. Fallback to latest GitHub Actions APK artifact if host has a PAT
  if (tokenInfo.token) {
    try {
      const artRes = await fetch(`${GITHUB_API_BASE}/actions/artifacts?per_page=10`, {
        headers: buildGitHubHeaders(tokenInfo.token),
        signal: AbortSignal.timeout(8000),
      });
      if (artRes.ok) {
        const data = (await artRes.json()) as { artifacts?: GitHubArtifactItem[] };
        const matched = (data.artifacts || []).find(
          (a) =>
            !a.expired &&
            a.name.toLowerCase().includes('apk')
        );
        if (matched) {
          const artSha = matched.workflow_run?.head_sha?.slice(0, 7) || latestCommit;
          return {
            downloadUrl: matched.archive_download_url,
            isArtifactZip: true,
            info: {
              currentVersion: cleanClientVer,
              latestVersion: null,
              latestTag: artSha ? `build-${artSha}` : 'ci-latest',
              latestCommit: artSha,
              updateAvailable: true,
              apkAvailable: true,
              source: 'github-actions',
              apkFilename: 'DragonGroup-LocalBridge-LAN.apk',
              apkSizeBytes: matched.size_in_bytes,
              releaseNotes: matched.created_at
                ? `Built by GitHub Actions on ${matched.created_at}`
                : 'Latest GitHub Actions APK build.',
              checkedAt,
              tokenConfigured: true,
              authRequired: false,
              detail: `Latest APK build (${artSha || 'CI'}) ready from GitHub Actions.`,
            },
          };
        }
      }
    } catch {
      // ignore artifact check failure
    }
  }

  // 3. Fallback to prebuilt APK sitting on the host machine
  if (localApkInfo?.exists) {
    return {
      downloadUrl: null,
      isArtifactZip: false,
      info: {
        currentVersion: cleanClientVer,
        latestVersion: getCurrentAppVersion(),
        latestTag: `host-v${getCurrentAppVersion()}`,
        latestCommit,
        updateAvailable: cleanClientVer
          ? compareSemver(cleanClientVer, getCurrentAppVersion()) > 0
          : false,
        apkAvailable: true,
        source: 'local-host',
        apkFilename: localApkInfo.filename,
        apkSizeBytes: localApkInfo.sizeBytes,
        releaseNotes: 'APK available directly from Main Host.',
        checkedAt,
        tokenConfigured: tokenInfo.source !== 'none',
        authRequired: false,
        detail: 'Prebuilt APK ready on Main Host.',
      },
    };
  }

  const authRequired = relResult.authRequired || headOutcome.kind === 'auth-required';
  return {
    downloadUrl: null,
    isArtifactZip: false,
    info: {
      currentVersion: cleanClientVer,
      latestVersion: release?.tag_name?.replace(/^v/i, '') || null,
      latestTag: release?.tag_name || null,
      latestCommit,
      updateAvailable: false,
      apkAvailable: false,
      source: 'none',
      apkFilename: 'DragonGroup-LocalBridge-LAN.apk',
      apkSizeBytes: 0,
      releaseNotes: null,
      checkedAt,
      tokenConfigured: tokenInfo.source !== 'none',
      authRequired,
      detail: authRequired
        ? 'Host needs a GitHub Personal Access Token (in Setup & Docs) to check private repo APKs.'
        : 'No compiled APK found in GitHub Releases, Actions artifacts, or on the Main Host yet.',
    },
  };
}

export async function fetchRemoteMobileApkFile(
  provider?: TokenProvider
): Promise<{ filePath: string; filename: string; sizeBytes: number }> {
  const resolved = await resolveMobileApkUpdate(undefined, provider);
  if (!resolved.downloadUrl) {
    throw new Error(resolved.info.detail || 'No remote APK available on GitHub.');
  }

  const tokenInfo = resolveTokenInfo(provider);
  const accept = resolved.isArtifactZip
    ? 'application/vnd.github+json'
    : 'application/octet-stream';

  const rawBytes = await downloadGitHubBinary(
    resolved.downloadUrl,
    tokenInfo.token,
    accept
  );

  let apkBytes = rawBytes;
  let filename = resolved.info.apkFilename || 'DragonGroup-LocalBridge-LAN.apk';

  if (resolved.isArtifactZip) {
    const extracted = extractFirstMatchingZipEntry(rawBytes, '.apk');
    if (!extracted) {
      throw new Error('GitHub Actions artifact ZIP did not contain an .apk file.');
    }
    apkBytes = extracted.data;
    filename = extracted.name;
  }

  const stagedPath = resolveUpdateStagingPath(`mobile-${filename}`);
  fs.writeFileSync(stagedPath, apkBytes);
  return {
    filePath: stagedPath,
    filename,
    sizeBytes: apkBytes.length,
  };
}

export interface RemoteWindowsAgentExeResolution {
  info: WindowsAgentExeStatus;
  downloadUrl: string | null;
  isArtifactZip: boolean;
}

export async function resolveWindowsAgentExeStatus(
  provider?: TokenProvider,
  localExeInfo?: { exists: boolean; sizeBytes: number; filename: string }
): Promise<RemoteWindowsAgentExeResolution> {
  const tokenInfo = resolveTokenInfo(provider);
  const checkedAt = new Date().toISOString();
  const defaultFilename = `DragonGroup-LocalBridge-PrintAgent-${getCurrentAppVersion()}-win-x64-Setup.exe`;

  const [relResult, headOutcome] = await Promise.all([
    fetchLatestGitHubRelease(tokenInfo.token),
    fetchRemoteHeadInfo(tokenInfo.token),
  ]);

  const latestCommit = headOutcome.kind === 'ok' ? headOutcome.short : null;

  // 1. Prefer PrintAgent .exe asset from the latest GitHub Release
  const release = relResult.release;
  const releaseExe = release?.assets?.find(
    (a) =>
      a.name.toLowerCase().endsWith('.exe') &&
      /print[-_]?agent/i.test(a.name)
  );
  if (release && releaseExe) {
    const tag = release.tag_name?.trim() || null;
    const latestVer = tag ? tag.replace(/^v/i, '') : null;
    return {
      downloadUrl: releaseExe.url,
      isArtifactZip: false,
      info: {
        exeAvailable: true,
        source: 'github-release',
        filename: releaseExe.name,
        sizeBytes: releaseExe.size,
        latestVersion: latestVer,
        latestTag: tag,
        latestCommit,
        checkedAt,
        tokenConfigured: tokenInfo.source !== 'none',
        authRequired: false,
        detail: `Windows Print Agent ${tag || ''} (${(releaseExe.size / (1024 * 1024)).toFixed(1)} MB) ready from GitHub Releases.`,
      },
    };
  }

  // 2. Fallback to locally compiled Windows Print Agent .exe on the Main Host
  if (localExeInfo?.exists) {
    return {
      downloadUrl: null,
      isArtifactZip: false,
      info: {
        exeAvailable: true,
        source: 'local-host',
        filename: localExeInfo.filename || defaultFilename,
        sizeBytes: localExeInfo.sizeBytes,
        latestVersion: getCurrentAppVersion(),
        latestTag: `host-v${getCurrentAppVersion()}`,
        latestCommit,
        checkedAt,
        tokenConfigured: tokenInfo.source !== 'none',
        authRequired: false,
        detail: `Prebuilt Windows Print Agent (${(localExeInfo.sizeBytes / (1024 * 1024)).toFixed(1)} MB) ready on Main Host.`,
      },
    };
  }

  // 3. Fallback to latest GitHub Actions Print Agent artifact if PAT is configured
  if (tokenInfo.token) {
    try {
      const artRes = await fetch(`${GITHUB_API_BASE}/actions/artifacts?per_page=15`, {
        headers: buildGitHubHeaders(tokenInfo.token),
        signal: AbortSignal.timeout(8000),
      });
      if (artRes.ok) {
        const data = (await artRes.json()) as { artifacts?: GitHubArtifactItem[] };
        const matched = (data.artifacts || []).find(
          (a) => !a.expired && /print[-_]?agent/i.test(a.name)
        );
        if (matched) {
          const artSha = matched.workflow_run?.head_sha?.slice(0, 7) || latestCommit;
          return {
            downloadUrl: matched.archive_download_url,
            isArtifactZip: true,
            info: {
              exeAvailable: true,
              source: 'github-actions',
              filename: defaultFilename,
              sizeBytes: matched.size_in_bytes,
              latestVersion: null,
              latestTag: artSha ? `build-${artSha}` : 'ci-latest',
              latestCommit: artSha,
              checkedAt,
              tokenConfigured: true,
              authRequired: false,
              detail: `Latest Windows Print Agent build (${artSha || 'CI'}) ready via Host Relay.`,
            },
          };
        }
      }
    } catch {
      // ignore artifact check error
    }
  }

  const authRequired = relResult.authRequired || headOutcome.kind === 'auth-required';
  return {
    downloadUrl: null,
    isArtifactZip: false,
    info: {
      exeAvailable: false,
      source: 'none',
      filename: defaultFilename,
      sizeBytes: 0,
      latestVersion: release?.tag_name?.replace(/^v/i, '') || null,
      latestTag: release?.tag_name || null,
      latestCommit,
      checkedAt,
      tokenConfigured: tokenInfo.source !== 'none',
      authRequired,
      detail: authRequired
        ? 'Save a GitHub Personal Access Token in Setup & Docs (or run windows-print-agent\\build-win-agent.bat locally) to deliver the .exe installer.'
        : 'Windows Print Agent .exe not compiled yet. Run GitHub Actions CI or windows-print-agent\\build-win-agent.bat on a Windows PC.',
    },
  };
}

export async function fetchRemoteWindowsAgentExeFile(
  provider?: TokenProvider
): Promise<{ filePath: string; filename: string; sizeBytes: number }> {
  const resolved = await resolveWindowsAgentExeStatus(provider);
  if (!resolved.downloadUrl) {
    throw new Error(
      resolved.info.detail || 'No Windows Print Agent .exe available from GitHub.'
    );
  }

  const tokenInfo = resolveTokenInfo(provider);
  const accept = resolved.isArtifactZip
    ? 'application/vnd.github+json'
    : 'application/octet-stream';

  const rawBytes = await downloadGitHubBinary(
    resolved.downloadUrl,
    tokenInfo.token,
    accept
  );

  let exeBytes = rawBytes;
  let filename = resolved.info.filename;

  if (resolved.isArtifactZip) {
    const extracted = extractFirstMatchingZipEntry(rawBytes, '.exe');
    if (!extracted) {
      throw new Error('GitHub Actions artifact ZIP did not contain a Windows .exe installer.');
    }
    exeBytes = extracted.data;
    filename = extracted.name;
  }

  const safeFilename = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const stagedPath = resolveUpdateStagingPath(`win-agent-${safeFilename}`);
  fs.writeFileSync(stagedPath, exeBytes);
  return {
    filePath: stagedPath,
    filename: safeFilename,
    sizeBytes: exeBytes.length,
  };
}

