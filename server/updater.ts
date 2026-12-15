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
  detail: 'Not checked yet.',
};

export function getCurrentUpdateStatus(): AppUpdateStatus {
  const hasGit = fs.existsSync(path.resolve(process.cwd(), '.git'));
  return {
    ...currentStatus,
    canAutoUpdate: hasGit,
  };
}

function setStatus(
  patch: Partial<AppUpdateStatus>,
  onChange?: (status: AppUpdateStatus) => void
): AppUpdateStatus {
  const hasGit = fs.existsSync(path.resolve(process.cwd(), '.git'));
  currentStatus = {
    ...currentStatus,
    ...patch,
    repoUrl: GITHUB_REPO_URL,
    canAutoUpdate: hasGit,
  };
  onChange?.(currentStatus);
  return currentStatus;
}

async function runGit(args: string[], timeoutMs = 15_000): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'core.fileMode=false', ...args], {
    cwd: process.cwd(),
    timeout: timeoutMs,
  });
  return stdout.trim();
}

async function runNpm(args: string[], timeoutMs = 180_000): Promise<void> {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    await execFileAsync(comspec, ['/d', '/c', 'npm', ...args], {
      cwd: process.cwd(),
      timeout: timeoutMs,
    });
    return;
  }
  await execFileAsync('npm', args, {
    cwd: process.cwd(),
    timeout: timeoutMs,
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

async function fetchRemoteHeadInfo(): Promise<{
  full: string;
  short: string;
  message: string | null;
  date: string | null;
} | null> {
  try {
    const res = await fetch(GITHUB_COMMITS_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'LocalBridge-LAN-Updater',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = (await res.json()) as GitHubCommitResponse;
      if (data.sha && /^[0-9a-f]{7,40}$/i.test(data.sha)) {
        const firstLine = data.commit?.message?.split(/\r?\n/)[0]?.trim() || null;
        return {
          full: data.sha,
          short: data.sha.slice(0, 7),
          message: firstLine,
          date: data.commit?.committer?.date || null,
        };
      }
    }
  } catch {
    // Fall through to git ls-remote
  }

  try {
    const out = await runGit(['ls-remote', GITHUB_REPO_URL, 'HEAD'], 8000);
    const firstToken = out.split(/\s+/)[0]?.trim();
    if (firstToken && /^[0-9a-f]{7,40}$/i.test(firstToken)) {
      return {
        full: firstToken,
        short: firstToken.slice(0, 7),
        message: null,
        date: null,
      };
    }
  } catch {
    // Offline or git missing
  }

  return null;
}

export async function checkForGitHubUpdates(
  onChange?: (status: AppUpdateStatus) => void
): Promise<AppUpdateStatus> {
  if (updateInProgress) {
    return getCurrentUpdateStatus();
  }

  const localHead = await getLocalGitHead();
  setStatus(
    {
      state: 'checking',
      currentCommit: localHead?.short || null,
      detail: 'Checking GitHub for updates...',
    },
    onChange
  );

  const remoteHead = await fetchRemoteHeadInfo();
  const checkedAt = new Date().toISOString();

  if (!remoteHead) {
    return setStatus(
      {
        state: 'offline',
        currentCommit: localHead?.short || null,
        checkedAt,
        updateAvailable: false,
        detail: 'GitHub unreachable right now (offline LAN mode active).',
      },
      onChange
    );
  }

  if (!localHead) {
    return setStatus(
      {
        state: 'up-to-date',
        currentCommit: null,
        latestCommit: remoteHead.short,
        latestMessage: remoteHead.message,
        latestDate: remoteHead.date,
        checkedAt,
        updateAvailable: false,
        detail:
          'Installed without a .git folder. Clone from GitHub to enable one-click auto-updates.',
      },
      onChange
    );
  }

  const hasUpdate = localHead.full.toLowerCase() !== remoteHead.full.toLowerCase();

  return setStatus(
    {
      state: hasUpdate ? 'update-available' : 'up-to-date',
      currentCommit: localHead.short,
      latestCommit: remoteHead.short,
      latestMessage: remoteHead.message,
      latestDate: remoteHead.date,
      checkedAt,
      updateAvailable: hasUpdate,
      detail: hasUpdate
        ? `New commit ${remoteHead.short} is ready on GitHub.`
        : `Up to date (${localHead.short}).`,
    },
    onChange
  );
}

export async function applyGitHubUpdate(
  onChange: (status: AppUpdateStatus) => void,
  prepareForRestart: () => Promise<void>
): Promise<void> {
  if (updateInProgress) {
    throw new Error('An update is already in progress.');
  }

  if (!fs.existsSync(path.resolve(process.cwd(), '.git'))) {
    throw new Error(
      'This folder does not contain .git metadata. Clone the repository from GitHub to use automatic updates.'
    );
  }

  updateInProgress = true;
  const setStep = (state: UpdateState, detail: string) =>
    setStatus({ state, detail }, onChange);

  try {
    setStep('pulling', 'Pulling latest commits from GitHub...');
    await runGit(['pull', '--ff-only', GITHUB_REPO_URL, 'HEAD'], 60_000);

    setStep('installing', 'Installing updated dependencies...');
    await runNpm(['install', '--legacy-peer-deps'], 180_000);

    setStep('building', 'Rebuilding LocalBridge LAN web interface...');
    await runNpm(['run', 'build'], 180_000);

    const newHead = await getLocalGitHead();
    setStatus(
      {
        state: 'restarting',
        currentCommit: newHead?.short || currentStatus.currentCommit,
        latestCommit: newHead?.short || currentStatus.latestCommit,
        updateAvailable: false,
        checkedAt: new Date().toISOString(),
        detail: 'Update complete! Restarting server now...',
      },
      onChange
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
    const message =
      err instanceof Error ? err.message : 'GitHub update failed.';
    setStatus(
      {
        state: 'error',
        detail: message,
      },
      onChange
    );
    throw err;
  }
}
