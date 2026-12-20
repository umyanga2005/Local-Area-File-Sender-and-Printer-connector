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
  onDownloadUserManual: () => Promise<void>;
  onDownloadAirPrintGuide: () => Promise<void>;
  onDownloadWindowsAgentExe?: () => Promise<void>;
  onOpenAndroidModal: () => void;
}

type OsTarget = 'linux' | 'macos' | 'windows';

const OS_META: Record<
  OsTarget,
  {
    label: string;
    nativePackages: string;
    fileName: string;
    launcherResult: string;
    runCommand: string;
    nativeBuildCommand: string;
    firewallNote: string;
    gatekeeperFixCommand?: string;
    steps: string[];
  }
> = {
  linux: {
    label: 'Linux (Ubuntu / Debian / Fedora / Arch)',
    nativePackages: '.deb (Debian/Ubuntu) · .AppImage (Portable Any-Distro)',
    fileName: 'install-linux.sh',
    launcherResult: 'System menu icon (.deb / .AppImage) or desktop shortcut (~/.local/share/applications)',
    runCommand: 'chmod +x installers/install-linux.sh && ./installers/install-linux.sh',
    nativeBuildCommand: 'cd desktop && ./build-installers.sh',
    firewallNote: 'sudo ufw allow 3000/tcp',
    steps: [
      'Desktop Software (.deb / .AppImage): Download the Linux installer from your GitHub Releases page (or run desktop/build-installers.sh). Install with: sudo apt install ./DragonGroup-LocalBridge-LAN_*.deb or chmod +x *.AppImage.',
      'Script Mode: Or run install-linux.sh inside the repo folder with Node.js 20+ installed.',
      'Launch "DragonGroup LocalBridge LAN" from your Applications menu — it stays in the system tray and auto-updates from your private GitHub repository.',
    ],
  },
  macos: {
    label: 'macOS (Apple Silicon & Intel)',
    nativePackages: 'Apple Silicon (mac-arm64.dmg) · Intel Mac (mac-x64.dmg)',
    fileName: 'install-macos.command',
    launcherResult: 'Native "DragonGroup LocalBridge LAN.app" inside Applications + 1-click Gatekeeper fix inside DMG',
    runCommand: 'bash installers/install-macos.command',
    nativeBuildCommand: 'cd desktop && ./build-installers.sh',
    firewallNote:
      'Click "Allow" if macOS Firewall asks whether DragonGroup LocalBridge LAN may accept incoming LAN connections.',
    gatekeeperFixCommand:
      'xattr -cr "/Applications/DragonGroup LocalBridge LAN.app" && open "/Applications/DragonGroup LocalBridge LAN.app"',
    steps: [
      'Choose your Mac chip from GitHub Releases: download mac-arm64.dmg for Apple Silicon (M1/M2/M3/M4) or mac-x64.dmg for Intel Macs.',
      'Open the .dmg and drag "DragonGroup LocalBridge LAN" into Applications. If macOS shows "is damaged and can\'t be opened — Move to Bin" (unsigned build quarantine), right-click "Fix Mac Damaged Error.command" inside the DMG and click Open (or run the Terminal quick fix below).',
      'Open from Applications or Spotlight anytime — future in-app GitHub updates automatically clear macOS quarantine on downloaded .dmg installers.',
    ],
  },
  windows: {
    label: 'Windows 10 & Windows 11',
    nativePackages:
      'Host: .exe Setup Wizard · Client PCs: PrintAgent .exe (System Tray + Auto-Start)',
    fileName: 'install-windows.bat',
    launcherResult: 'Full Windows Host (.exe) & Client Print Agent (.exe) with Start Menu & Tray Auto-Start',
    runCommand: 'installers\\install-windows.bat',
    nativeBuildCommand:
      'cd windows-print-agent && build-win-agent.bat   (or cd desktop && build-installers.bat)',
    firewallNote:
      'netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000',
    steps: [
      'Main Host Software (.exe): Download DragonGroup-LocalBridge-LAN-Setup.exe from GitHub Releases (or run desktop\\build-installers.bat).',
      'Client Windows Print Agent (.exe): Install DragonGroup-LocalBridge-PrintAgent-Setup.exe on any Windows PC to auto-share its USB/driver printers in the System Tray (pre-configured for 192.168.1.250:3000, zero .bat or Node.js required).',
      'Build Print Agent (.exe) locally anytime on Windows by running windows-print-agent\\build-win-agent.bat or trigger GitHub Actions.',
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
  onDownloadUserManual,
  onDownloadAirPrintGuide,
  onDownloadWindowsAgentExe,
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

  const handleDownloadManual = async () => {
    setError(null);
    try {
      await onDownloadUserManual();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download User Manual.');
    }
  };

  const handleDownloadAirPrint = async () => {
    setError(null);
    try {
      await onDownloadAirPrintGuide();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not download Apple AirPrint Guide.'
      );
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
    updateStatus?.state === 'downloading' ||
    updateStatus?.state === 'installing' ||
    updateStatus?.state === 'building' ||
    updateStatus?.state === 'restarting';

  const canTriggerUpdate = Boolean(
    updateStatus?.updateAvailable &&
      (updateStatus.canAutoUpdate ||
        updateStatus.installMode === 'packaged' ||
        updateStatus.installMode === 'archive')
  );

  const installModeLabel =
    updateStatus?.installMode === 'packaged'
      ? 'Installed Desktop App'
      : updateStatus?.installMode === 'git'
        ? 'Git Repository Clone'
        : 'Source Archive';

  return (
    <div className="space-y-6">
      {/* Header Summary Card */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 flex flex-col xl:flex-row xl:items-center justify-between gap-4 sm:gap-5">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex items-start sm:items-center gap-2">
            <BookOpen className="w-4 h-4 text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
            <h2 className="text-sm sm:text-base font-semibold text-slate-50">
              Desktop Installers (.deb, .AppImage, .dmg, .exe) &amp; Complete Manual
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            Install DragonGroup LocalBridge LAN as standalone desktop software on Linux, macOS, or
            Windows. Client PCs and phones connect immediately over Wi-Fi/LAN with zero installs, or
            via the Android APK.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 shrink-0">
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
            onClick={() => void handleDownloadAirPrint()}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4 text-emerald-400" />
            <span>iPad &amp; iPhone Guide</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadGuide()}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4 text-blue-400" />
            <span>USER_GUIDE.md</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadManual()}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-4 h-4" />
            <span>Download USER_MANUAL.md</span>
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
                Private GitHub Updates &amp; Installer Delivery
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              <span className="font-mono text-slate-300">
                github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector
              </span>
              {' · '}
              {installModeLabel}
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

            {canTriggerUpdate && (
              <button
                type="button"
                disabled={isBusyUpdating}
                onClick={() => void handleApplyUpdate()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                <span>
                  {isBusyUpdating
                    ? updateStatus?.state === 'downloading' &&
                      typeof updateStatus.downloadProgress === 'number'
                      ? `Downloading ${updateStatus.downloadProgress}%...`
                      : 'Updating...'
                    : updateStatus?.installMode === 'packaged'
                      ? 'Update & Install'
                      : 'Update & Restart'}
                </span>
              </button>
            )}
          </div>
        </div>

        {updateStatus?.state === 'downloading' &&
          typeof updateStatus.downloadProgress === 'number' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-blue-300 font-mono tabular-nums">
                <span>Downloading {updateStatus.installerAssetName || 'update package'}...</span>
                <span>{updateStatus.downloadProgress}%</span>
              </div>
              <div className="w-full h-2 bg-[#060B18] rounded-full overflow-hidden border border-[#1E3054]">
                <div
                  className="h-full bg-blue-500 transition-all duration-150"
                  style={{
                    width: `${Math.min(100, Math.max(0, updateStatus.downloadProgress))}%`,
                  }}
                />
              </div>
            </div>
          )}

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
            {updateStatus?.installerAssetName && (
              <div className="text-[11px] font-mono text-slate-400 mt-1">
                Asset: {updateStatus.installerAssetName}
                {updateStatus.installerAssetSizeBytes
                  ? ` · ${(updateStatus.installerAssetSizeBytes / (1024 * 1024)).toFixed(1)} MB`
                  : ''}
              </div>
            )}
          </div>
          <div>
            <div className="text-slate-400">Installed · Latest GitHub</div>
            <div className="font-mono tabular-nums text-slate-200 mt-0.5">
              v{updateStatus?.currentVersion || '1.2.5'}
              {updateStatus?.currentCommit ? ` (${updateStatus.currentCommit})` : ''}
              {' · '}
              {updateStatus?.releaseTag ||
                (updateStatus?.latestVersion ? `v${updateStatus.latestVersion}` : null) ||
                updateStatus?.latestCommit ||
                'n/a'}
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
                  Private GitHub Repository Access (Desktop &amp; Android Relay)
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  {updateStatus?.tokenSource === 'env'
                    ? 'Connected using GITHUB_TOKEN environment variable on the host.'
                    : updateStatus?.tokenConfigured
                      ? 'GitHub Personal Access Token saved securely on host (also powers Android APK relay checks).'
                      : 'Required if your repository is private so packaged desktop apps and phones can fetch GitHub Releases.'}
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
                  placeholder="Paste GitHub PAT (read-only Contents & Actions scopes: github_pat_... or ghp_...)"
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

      {/* Three OS Native Software & Script Installer Selector */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-50">
              Desktop Installers: Native Packages &amp; Source Scripts (3 Operating Systems)
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Build standalone .deb / .AppImage, .dmg, and .exe installers (or use one-click scripts).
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
              <div className="text-xs text-blue-300 mt-0.5">
                Native Packages: {info.nativePackages}
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                Result: {info.launcherResult}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {selectedOs === 'windows' && onDownloadWindowsAgentExe && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    void onDownloadWindowsAgentExe().catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : 'Windows Print Agent (.exe) not compiled yet.'
                      )
                    );
                  }}
                  className="w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Print Agent (.exe)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleDownloadInstaller(selectedOs)}
                className="w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download {info.fileName}</span>
              </button>
            </div>
          </div>

          <ol className="space-y-2 text-xs sm:text-sm text-slate-300 list-decimal list-inside">
            {info.steps.map((step, i) => (
              <li key={i} className="leading-relaxed">
                {step}
              </li>
            ))}
          </ol>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-400">
                Build Native Installer Locally (.deb/.AppImage/.dmg/.exe)
              </div>
              <div className="flex items-center gap-2 bg-[#060B18] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
                <Terminal className="w-4 h-4 text-blue-400 shrink-0" />
                <code className="text-xs font-mono text-slate-200 break-all flex-1">
                  {info.nativeBuildCommand}
                </code>
                <button
                  type="button"
                  onClick={() => void copyString('native-cmd', info.nativeBuildCommand)}
                  className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'native-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === 'native-cmd' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-400">
                Or Run Script Installer (Source Folder)
              </div>
              <div className="flex items-center gap-2 bg-[#060B18] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
                <Terminal className="w-4 h-4 text-blue-400 shrink-0" />
                <code className="text-xs font-mono text-slate-200 break-all flex-1">
                  {info.runCommand}
                </code>
                <button
                  type="button"
                  onClick={() => void copyString('cmd', info.runCommand)}
                  className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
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

          {info.gatekeeperFixCommand && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-400">
                macOS Gatekeeper Quick Fix (If macOS shows &ldquo;is damaged and can&apos;t be opened&rdquo;)
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-[#060B18] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
                <Terminal className="w-4 h-4 text-blue-400 shrink-0 hidden sm:block" />
                <code className="text-xs font-mono text-slate-200 break-all flex-1">
                  {info.gatekeeperFixCommand}
                </code>
                <button
                  type="button"
                  onClick={() => void copyString('mac-fix', info.gatekeeperFixCommand!)}
                  className="self-end sm:self-auto min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'mac-fix' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === 'mac-fix' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
          )}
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
