import { execFile, spawn, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppUpdateStatus, UpdateState } from '../src/types.ts';

const execFileAsync = promisify(execFile);

export const GITHUB_REPO_URL =
  'https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector.git';
export const GITHUB_COMMITS_API =
  'https://api.github.com/repos/umyanga2005/Local-Area-File-Sender-and-Printer-connector/commits/HEAD';

interface GitHubCommitResponse {
  sha?: string;
  commit?: {
    message?: string;
    committer?: {
      date?: string;
    };
  };
}

export interface TokenProvider {
  getSavedToken: () => string | undefined;
}

let updateInProgress = false;

let currentStatus: AppUpdateStatus = {
  state: 'idle',
  repoUrl: GITHUB_REPO_URL,
  currentCommit: null,
  latestCommit: null,
  latestMessage: null,
  latestDate: null,
  checkedAt: null,
  updateAvailable: false,
  canAutoUpdate: false,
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
  const hasGit = fs.existsSync(path.resolve(process.cwd(), '.git'));
  const tokenInfo = resolveTokenInfo(provider);
  return {
    ...currentStatus,
    canAutoUpdate: hasGit,
    tokenConfigured: tokenInfo.source !== 'none',
    tokenSource: tokenInfo.source,
  };
}

function setStatus(
  patch: Partial<AppUpdateStatus>,
  onChange?: (status: AppUpdateStatus) => void,
  provider?: TokenProvider
): AppUpdateStatus {
  const hasGit = fs.existsSync(path.resolve(process.cwd(), '.git'));
  const tokenInfo = resolveTokenInfo(provider);
  currentStatus = {
    ...currentStatus,
    ...patch,
    repoUrl: GITHUB_REPO_URL,
    canAutoUpdate: hasGit,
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
    const rawMsg =
      err instanceof Error ? err.message : 'Git command failed.';
    throw new Error(sanitizeSecretText(rawMsg, token));
  }
}

async function resolveEffectiveRemote(token?: string): Promise<string> {
  // When a PAT is provided, HTTPS with extraheader works regardless of whether origin uses SSH or HTTPS.
  if (token && token.trim()) {
    return GITHUB_REPO_URL;
  }
  // Otherwise prefer the repo's configured origin (allows SSH keys or OS credential helpers).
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
  if (!fs.existsSync(path.resolve(process.cwd(), '.git'))) {
    return null;
  }
  try {
    const full = await runGit(['rev-parse', 'HEAD'], 5000);
    if (!full) return null;
    return { full, short: full.slice(0, 7) };
  } catch {
    return null;
  }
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

async function fetchRemoteHeadInfo(token?: string): Promise<RemoteHeadOutcome> {
  let apiAuthReason: string | null = null;
  let apiNetworkFailed = false;

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'LocalBridge-LAN-Updater',
    };
    if (token && token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }

    const res = await fetch(GITHUB_COMMITS_API, {
      headers,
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

  // Fallback to git ls-remote (supports SSH keys, local git credential store, or PAT extraheader)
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

  setStatus(
    {
      state: 'checking',
      currentCommit: localHead?.short || null,
      authRequired: false,
      detail: 'Checking GitHub for updates...',
    },
    onChange,
    provider
  );

  const remoteOutcome = await fetchRemoteHeadInfo(tokenInfo.token);
  const checkedAt = new Date().toISOString();

  if (remoteOutcome.kind === 'auth-required') {
    return setStatus(
      {
        state: 'error',
        currentCommit: localHead?.short || null,
        checkedAt,
        updateAvailable: false,
        authRequired: true,
        detail: remoteOutcome.reason,
      },
      onChange,
      provider
    );
  }

  if (remoteOutcome.kind === 'offline') {
    return setStatus(
      {
        state: 'offline',
        currentCommit: localHead?.short || null,
        checkedAt,
        updateAvailable: false,
        authRequired: false,
        detail: remoteOutcome.reason,
      },
      onChange,
      provider
    );
  }

  if (!localHead) {
    return setStatus(
      {
        state: 'up-to-date',
        currentCommit: null,
        latestCommit: remoteOutcome.short,
        latestMessage: remoteOutcome.message,
        latestDate: remoteOutcome.date,
        checkedAt,
        updateAvailable: false,
        authRequired: false,
        detail:
          'Installed without a .git folder. Clone from GitHub to enable one-click auto-updates.',
      },
      onChange,
      provider
    );
  }

  const hasUpdate = localHead.full.toLowerCase() !== remoteOutcome.full.toLowerCase();

  return setStatus(
    {
      state: hasUpdate ? 'update-available' : 'up-to-date',
      currentCommit: localHead.short,
      latestCommit: remoteOutcome.short,
      latestMessage: remoteOutcome.message,
      latestDate: remoteOutcome.date,
      checkedAt,
      updateAvailable: hasUpdate,
      authRequired: false,
      detail: hasUpdate
        ? `New commit ${remoteOutcome.short} is ready on GitHub.`
        : `Up to date (${localHead.short}).`,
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

  if (!fs.existsSync(path.resolve(process.cwd(), '.git'))) {
    throw new Error(
      'This folder does not contain .git metadata. Clone the repository from GitHub to use automatic updates.'
    );
  }

  const tokenInfo = resolveTokenInfo(provider);
  updateInProgress = true;
  const setStep = (state: UpdateState, detail: string) =>
    setStatus({ state, detail, authRequired: false }, onChange, provider);

  try {
    setStep('pulling', 'Pulling latest commits from GitHub...');
    const remote = await resolveEffectiveRemote(tokenInfo.token);
    await runGit(['pull', '--ff-only', remote, 'HEAD'], 60_000, tokenInfo.token);

    setStep('installing', 'Installing updated dependencies...');
    await runNpm(['install', '--legacy-peer-deps', '--include=dev'], 180_000, {
      includeDev: true,
    });

    setStep('building', 'Rebuilding LocalBridge LAN web interface...');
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

    // Allow WebSocket broadcast & HTTP response to flush before freeing port 3000
    await new Promise((r) => setTimeout(r, 450));
    await prepareForRestart();

    const tsxCli = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
    const serverEntry = path.resolve(process.cwd(), 'server.ts');
    const args = fs.existsSync(tsxCli) ? [tsxCli, serverEntry] : [serverEntry];

    let stdioOption: StdioOptions = 'ignore';
    try {
      const logDir = path.resolve(process.cwd(), 'data');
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
  } catch (err) {
    updateInProgress = false;
    const rawMessage =
      err instanceof Error ? err.message : 'GitHub update failed.';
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
