import React, { useState } from 'react';
import {
  ArrowDownToLine,
  BookOpen,
  Check,
  Copy,
  Download,
  GitBranch,
  KeyRound,
  Laptop,
  Monitor,
  Network,
  RefreshCw,
  Smartphone,
  Terminal,
} from 'lucide-react';
import type { AppUpdateStatus, NetworkInterfaceInfo } from '../types.ts';

interface SetupDocsViewProps {
  networkInterfaces: NetworkInterfaceInfo[];
  updateStatus: AppUpdateStatus | null;
  pinRequired: boolean;
  onCheckForUpdates: () => Promise<AppUpdateStatus | undefined>;
  onSaveGitHubToken: (token: string) => Promise<AppUpdateStatus | undefined>;
  onApplyUpdate: () => Promise<void>;
  onDownloadInstaller: (os: 'linux' | 'macos' | 'windows') => Promise<void>;
  onDownloadUserGuide: () => Promise<void>;
  onOpenAndroidModal: () => void;
}

type OsTarget = 'linux' | 'macos' | 'windows';

const OS_META: Record<
  OsTarget,
  {
    label: string;
    fileName: string;
    launcherResult: string;
    runCommand: string;
    firewallNote: string;
    steps: string[];
  }
> = {
  linux: {
    label: 'Linux (Ubuntu / Debian / Fedora / Arch)',
    fileName: 'install-linux.sh',
    launcherResult: 'LocalBridge LAN desktop & App Menu icon (~/.local/share/applications)',
    runCommand: 'chmod +x installers/install-linux.sh && ./installers/install-linux.sh',
    firewallNote: 'sudo ufw allow 3000/tcp',
    steps: [
      'Ensure Node.js 20+ is installed on your Linux host.',
      'Place install-linux.sh inside the exported project folder (or use the bundled installers/ directory).',
      'Run the command below once in Terminal to install packages, build the UI, and create your desktop shortcut.',
      'Click the "LocalBridge LAN" icon anytime—it automatically starts the background server and opens the web workspace.',
    ],
  },
  macos: {
    label: 'macOS (Apple Silicon & Intel)',
    fileName: 'install-macos.command',
    launcherResult: 'Clickable "LocalBridge LAN.app" bundle placed directly on your Desktop',
    runCommand: 'bash installers/install-macos.command',
    firewallNote:
      'Click "Allow" if macOS Firewall asks whether Node.js may accept incoming LAN connections.',
    steps: [
      'Ensure Node.js 20+ is installed (for example via brew install node or nodejs.org).',
      'Double-click installers/install-macos.command in Finder (or run the command below in Terminal).',
      'The installer builds the app and creates "LocalBridge LAN.app" on your Desktop.',
      'Double-click "LocalBridge LAN.app" anytime to start the server in the background and open your browser.',
    ],
  },
  windows: {
    label: 'Windows 10 & Windows 11',
    fileName: 'install-windows.bat',
    launcherResult: 'One-click "LocalBridge LAN" Desktop shortcut (silent background launcher)',
    runCommand: 'installers\\install-windows.bat',
    firewallNote:
      'netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000',
    steps: [
      'Ensure Node.js 20+ is installed (winget install OpenJS.NodeJS.LTS or nodejs.org).',
      'Double-click installers\\install-windows.bat inside your exported project folder.',
      'The script installs dependencies, compiles the UI, and creates a "LocalBridge LAN" shortcut on your Desktop.',
      'Double-click "LocalBridge LAN" on your Desktop anytime to launch the local server and open the browser.',
    ],
  },
};

export function SetupDocsView({
  networkInterfaces,
  updateStatus,
  pinRequired,
  onCheckForUpdates,
  onSaveGitHubToken,
  onApplyUpdate,
  onDownloadInstaller,
  onDownloadUserGuide,
  onOpenAndroidModal,
}: SetupDocsViewProps) {
  const [selectedOs, setSelectedOs] = useState<OsTarget>('linux');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [startingUpdate, setStartingUpdate] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const info = OS_META[selectedOs];
  const primaryLanUrl =
    networkInterfaces[0]?.url ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.50:3000');

  const copyString = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadInstaller = async (os: OsTarget) => {
    setError(null);
    try {
      await onDownloadInstaller(os);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const handleDownloadGuide = async () => {
    setError(null);
    try {
      await onDownloadUserGuide();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download User Guide.');
    }
  };

  const handleCheckUpdates = async () => {
    setError(null);
    setCheckingUpdate(true);
    try {
      await onCheckForUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check GitHub updates.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleApplyUpdate = async () => {
    setError(null);
    setStartingUpdate(true);
    try {
      await onApplyUpdate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply update.');
    } finally {
      setStartingUpdate(false);
    }
  };

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setError(null);
    setSavingToken(true);
    try {
      await onSaveGitHubToken(tokenInput.trim());
      setTokenInput('');
      setShowTokenForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save GitHub token.');
    } finally {
      setSavingToken(false);
    }
  };

  const handleClearToken = async () => {
    setError(null);
    setSavingToken(true);
    try {
      await onSaveGitHubToken('');
      setTokenInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove GitHub token.');
    } finally {
      setSavingToken(false);
    }
  };

  const isBusyUpdating =
    startingUpdate ||
    updateStatus?.state === 'pulling' ||
    updateStatus?.state === 'installing' ||
    updateStatus?.state === 'building' ||
    updateStatus?.state === 'restarting';

  return (
    <div className="space-y-6">
      {/* Header Summary Card */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-5">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex items-start sm:items-center gap-2">
            <BookOpen className="w-4 h-4 text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
            <h2 className="text-sm sm:text-base font-semibold text-slate-50">
              Self-Hosting on Linux, macOS, or Windows &amp; Complete User Guide
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            Host DragonGroup LocalBridge LAN on any computer on your network. Once running, every
            other machine or phone on your LAN connects immediately using the local link below—no
            software installation required on client devices.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenAndroidModal}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Smartphone className="w-4 h-4 text-blue-400" />
            <span>Android App</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadGuide()}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            <span>Download USER_GUIDE.md</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
        >
          {error}
        </div>
      )}

      {/* GitHub Update & Auto-Restart Card */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-blue-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-50">
                GitHub Software Updates &amp; Auto-Restart
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              Connected to{' '}
              <span className="font-mono text-slate-300">
                github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector
              </span>
              {pinRequired ? ' · Protected by LAN PIN' : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={checkingUpdate || isBusyUpdating}
              onClick={() => void handleCheckUpdates()}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`}
              />
              <span>{checkingUpdate ? 'Checking...' : 'Check for Updates'}</span>
            </button>

            {updateStatus?.updateAvailable && updateStatus.canAutoUpdate && (
              <button
                type="button"
                disabled={isBusyUpdating}
                onClick={() => void handleApplyUpdate()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                <span>{isBusyUpdating ? 'Updating...' : 'Update & Restart'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-[#081020] border border-[#1E3054] rounded-lg p-4 text-xs">
          <div>
            <div className="text-slate-400">Status</div>
            <div
              className={`font-medium mt-0.5 ${
                updateStatus?.authRequired ? 'text-amber-300' : 'text-slate-100'
              }`}
            >
              {updateStatus?.detail || 'Automatic check runs every 15 minutes.'}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Version (Local · GitHub)</div>
            <div className="font-mono tabular-nums text-slate-200 mt-0.5">
              {updateStatus?.currentCommit || 'n/a'} · {updateStatus?.latestCommit || 'n/a'}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Last Checked</div>
            <div className="text-slate-200 tabular-nums mt-0.5">
              {updateStatus?.checkedAt
                ? new Date(updateStatus.checkedAt).toLocaleTimeString()
                : 'Pending'}
            </div>
          </div>
        </div>

        {/* Private GitHub Repo Authentication */}
        <div className="bg-[#081020] border border-[#1E3054] rounded-lg p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <KeyRound className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-xs font-semibold text-slate-100">
                  Private GitHub Repository Access
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  {updateStatus?.tokenSource === 'env'
                    ? 'Connected using GITHUB_TOKEN environment variable on the host.'
                    : updateStatus?.tokenConfigured
                      ? 'GitHub Personal Access Token saved securely on host.'
                      : 'Required if your repository is private (or configure SSH / git credentials on the host).'}
                </div>
              </div>
            </div>

            {updateStatus?.tokenSource !== 'env' && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowTokenForm((prev) => !prev)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                >
                  {showTokenForm
                    ? 'Hide'
                    : updateStatus?.tokenConfigured
                      ? 'Replace Token'
                      : 'Add GitHub Token'}
                </button>
                {updateStatus?.tokenConfigured && (
                  <button
                    type="button"
                    disabled={savingToken}
                    onClick={() => void handleClearToken()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-red-300 bg-[#11203D] border border-[#1E3054] rounded-lg transition-colors whitespace-nowrap"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}
          </div>

          {(showTokenForm || updateStatus?.authRequired) &&
            updateStatus?.tokenSource !== 'env' && (
              <form
                onSubmit={handleSaveToken}
                className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2 border-t border-[#1E3054]"
              >
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste GitHub PAT (read-only Contents scope: github_pat_... or ghp_...)"
                  aria-label="GitHub Personal Access Token"
                  className="flex-1 px-3.5 py-2 text-xs font-mono bg-[#060B18] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="submit"
                  disabled={savingToken || !tokenInput.trim()}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {savingToken ? 'Verifying...' : 'Save & Check'}
                </button>
              </form>
            )}
        </div>
      </div>

      {/* Three OS One-Click Installer Selector */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-50">
              One-Click Desktop App Installers (3 Operating Systems)
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Creates a clickable desktop icon that starts the local server and opens the app.
            </p>
          </div>

          <div className="flex w-full sm:w-auto items-center gap-1 p-1 bg-[#081020] border border-[#1E3054] rounded-lg shrink-0">
            {(['linux', 'macos', 'windows'] as const).map((os) => (
              <button
                key={os}
                type="button"
                onClick={() => setSelectedOs(os)}
                className={`flex-1 sm:flex-initial min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  selectedOs === os
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {os === 'linux' ? 'Linux' : os === 'macos' ? 'macOS' : 'Windows'}
              </button>
            ))}
          </div>
        </div>

        <div className="border border-[#1E3054] bg-[#081020] rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-slate-100">{info.label}</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Creates: {info.launcherResult}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleDownloadInstaller(selectedOs)}
              className="w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download {info.fileName}</span>
            </button>
          </div>

          <ol className="space-y-2 text-xs sm:text-sm text-slate-300 list-decimal list-inside">
            {info.steps.map((step, i) => (
              <li key={i} className="leading-relaxed">
                {step}
              </li>
            ))}
          </ol>

          <div className="space-y-2 pt-2">
            <div className="text-xs font-medium text-slate-400">Install Command</div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-[#060B18] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
              <div className="flex items-start sm:items-center gap-2 flex-1 min-w-0">
                <Terminal className="w-4 h-4 text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
                <code className="text-xs font-mono text-slate-200 break-all flex-1">
                  {info.runCommand}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void copyString('cmd', info.runCommand)}
                className="self-end sm:self-auto min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
              >
                {copiedKey === 'cmd' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'cmd' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-400">
              Firewall Port 3000 (Allow Other LAN Machines)
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-[#060B18] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
              <code className="text-xs font-mono text-slate-300 break-all flex-1">
                {info.firewallNote}
              </code>
              <button
                type="button"
                onClick={() => void copyString('fw', info.firewallNote)}
                className="self-end sm:self-auto min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
              >
                {copiedKey === 'fw' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'fw' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Complete Workflow Reference Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Network className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-50">
              1. Connect Any LAN Device
            </h3>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            Once the host is running on Linux, macOS, or Windows, open the host&apos;s local
            network address on any other PC, laptop, or phone on the same router:
          </p>
          <div className="bg-[#081020] border border-[#1E3054] rounded-lg px-3 py-2 flex items-center justify-between gap-2">
            <code className="text-xs font-mono text-blue-300 truncate">
              {primaryLanUrl}
            </code>
            <button
              type="button"
              onClick={() => void copyString('lan-url', primaryLanUrl)}
              className="text-xs text-slate-300 hover:text-white shrink-0"
            >
              {copiedKey === 'lan-url' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Laptop className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-50">
              2. Share Files Up to 10 GB
            </h3>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            Drag and drop any file format (ISO, ZIP, video, installer, PDF) up to{' '}
            <strong className="text-slate-100">10 GB</strong>. Transfers slice into 16 MB
            resumable chunks with Pause/Resume controls and automatic retry if Wi-Fi blips.
          </p>
        </div>

        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Monitor className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-50">
              3. Print From Browsers &amp; Acrobat Reader
            </h3>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            Host and USB Print Bridge printers appear automatically. Click{' '}
            <strong className="text-slate-100">Use in Apps</strong> on any printer in{' '}
            <strong className="text-slate-100">Printers &amp; Queue</strong> to install its
            token-protected IPP queue or Raw 9100 port for Acrobat Reader, Office, and browsers.
          </p>
        </div>
      </div>
    </div>
  );
}
