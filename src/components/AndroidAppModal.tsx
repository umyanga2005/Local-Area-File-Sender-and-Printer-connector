import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileArchive,
  GitBranch,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import { SYSTEM_BRAND_NAME, SYSTEM_OWNER } from '../constants/branding.ts';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import type { MobileApkUpdateInfo, MobileAppStatus } from '../types.ts';

interface AndroidAppModalProps {
  open: boolean;
  onClose: () => void;
  fetchMobileAppStatus: () => Promise<MobileAppStatus>;
  onCheckMobileApkUpdates: (currentVersion?: string) => Promise<MobileApkUpdateInfo>;
  onDownloadRemoteApk: () => Promise<void>;
  onDownloadBundle: () => Promise<void>;
  onDownloadApk: () => Promise<void>;
}

export function AndroidAppModal({
  open,
  onClose,
  fetchMobileAppStatus,
  onCheckMobileApkUpdates,
  onDownloadRemoteApk,
  onDownloadBundle,
  onDownloadApk,
}: AndroidAppModalProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [status, setStatus] = useState<MobileAppStatus | null>(null);
  const [remoteInfo, setRemoteInfo] = useState<MobileApkUpdateInfo | null>(null);
  const [checkingRemote, setCheckingRemote] = useState(false);
  const [downloadingRemote, setDownloadingRemote] = useState(false);
  const [downloadingBundle, setDownloadingBundle] = useState(false);
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    void fetchMobileAppStatus()
      .then((res) => {
        if (!cancelled) setStatus(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not check Android package status.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, fetchMobileAppStatus]);

  if (!open) return null;

  const handleInstallPwa = async () => {
    setError(null);
    await install();
  };

  const handleDownloadApk = async () => {
    setError(null);
    setDownloadingApk(true);
    try {
      await onDownloadApk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download APK.');
    } finally {
      setDownloadingApk(false);
    }
  };

  const handleCheckRemoteApk = async () => {
    setError(null);
    setCheckingRemote(true);
    try {
      const info = await onCheckMobileApkUpdates(status?.appVersion);
      setRemoteInfo(info);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check GitHub for APK.');
    } finally {
      setCheckingRemote(false);
    }
  };

  const handleDownloadRemoteApk = async () => {
    setError(null);
    setDownloadingRemote(true);
    try {
      await onDownloadRemoteApk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download remote APK.');
    } finally {
      setDownloadingRemote(false);
    }
  };

  const handleDownloadBundle = async () => {
    setError(null);
    setDownloadingBundle(true);
    try {
      await onDownloadBundle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Android app bundle.');
    } finally {
      setDownloadingBundle(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#030610]/85 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Download Android App"
    >
      <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-[#0D182E] border border-[#1E3054] rounded-xl shadow-2xl">
        <div className="px-5 py-4 border-b border-[#1E3054] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/pwa-192x192.png"
              alt={SYSTEM_BRAND_NAME}
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl border border-[#1E3054] object-cover shrink-0 bg-[#081020]"
            />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-slate-50 truncate">
                Android Mobile App
              </h2>
              <p className="text-xs text-slate-400 truncate">
                {SYSTEM_BRAND_NAME} · Client-Only (Shared Files &amp; Printers)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Android App dialog"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-100 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-xs text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
            >
              {error}
            </div>
          )}

          {/* Option 1: Direct APK Download (when compiled on host) or Instant Android Home-Screen Install */}
          <div className="bg-[#081020] border border-[#1E3054] rounded-xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Option 1 · Instant Android App (No PC Tools Needed)
                </h3>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Install {SYSTEM_BRAND_NAME} directly onto your Android phone home screen as a
                  standalone full-screen client app connected to your Main Host.
                </p>
              </div>
              {isInstalled && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Installed</span>
                </span>
              )}
            </div>

            {isInstalled ? (
              <div className="text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-900/50 rounded-lg px-3 py-2">
                Already running as an installed app on this device.
              </div>
            ) : isInstallable ? (
              <button
                type="button"
                onClick={() => void handleInstallPwa()}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Install App on This Device</span>
              </button>
            ) : (
              <div className="text-xs text-slate-300 bg-[#0D182E] border border-[#1E3054] rounded-lg px-3.5 py-2.5 leading-relaxed">
                {isIOS ? (
                  <>
                    On iPhone/iPad Safari: tap the <strong className="text-slate-100">Share</strong>{' '}
                    icon and choose <strong className="text-slate-100">Add to Home Screen</strong>.
                  </>
                ) : (
                  <>
                    On Android Chrome: open your Main Host LAN URL, tap the{' '}
                    <strong className="text-slate-100">⋮ Menu</strong> in the top-right corner, and
                    tap <strong className="text-slate-100">Install app</strong> or{' '}
                    <strong className="text-slate-100">Add to Home screen</strong>.
                  </>
                )}
              </div>
            )}
          </div>

          {/* Option 2: Compiled APK, Private GitHub Relay, or Flutter Android Source Bundle */}
          <div className="bg-[#081020] border border-[#1E3054] rounded-xl p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Option 2 · Native Flutter Android App (.APK &amp; GitHub Updates)
              </h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Includes Wi-Fi LAN auto-discovery, QR code scanner, resumable chunked uploads,
                zero-copy host folder browser, LAN printing, and in-app APK updates from your
                private GitHub repository.
              </p>
            </div>

            {status?.apkReady ? (
              <button
                type="button"
                disabled={downloadingApk}
                onClick={() => void handleDownloadApk()}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 rounded-lg transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>
                  {downloadingApk
                    ? 'Downloading APK...'
                    : `Download ${status.apkFilename} (${(status.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB)`}
                </span>
              </button>
            ) : (
              <div className="flex items-start gap-2.5 text-xs text-amber-200 bg-amber-950/30 border border-amber-900/50 rounded-lg px-3.5 py-2.5 leading-relaxed">
                <Terminal className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Compiled <code className="font-mono">.apk</code> is built outside the browser host:
                  fetch from GitHub Releases/Actions below, or download the ZIP and run{' '}
                  <code className="font-mono text-amber-100">build-android-apk.bat</code> (Windows)
                  or <code className="font-mono text-amber-100">./build-android-apk.sh</code>{' '}
                  (Linux/macOS).
                </span>
              </div>
            )}

            <div className="border border-[#1E3054] bg-[#0D182E] rounded-lg p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <GitBranch className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  <span className="text-xs font-medium text-slate-200 truncate">
                    Private GitHub APK Relay
                  </span>
                </div>
                <button
                  type="button"
                  disabled={checkingRemote}
                  onClick={() => void handleCheckRemoteApk()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${checkingRemote ? 'animate-spin' : ''}`} />
                  <span>{checkingRemote ? 'Checking...' : 'Check GitHub APK'}</span>
                </button>
              </div>

              {remoteInfo && (
                <div className="text-xs space-y-2">
                  <div
                    className={
                      remoteInfo.authRequired
                        ? 'text-amber-300'
                        : remoteInfo.apkAvailable
                          ? 'text-slate-200'
                          : 'text-slate-400'
                    }
                  >
                    {remoteInfo.detail}
                  </div>
                  {remoteInfo.apkAvailable && (
                    <button
                      type="button"
                      disabled={downloadingRemote}
                      onClick={() => void handleDownloadRemoteApk()}
                      className="w-full min-h-[40px] inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {downloadingRemote
                          ? 'Fetching APK from GitHub...'
                          : `Download ${remoteInfo.apkFilename} (${remoteInfo.latestTag || remoteInfo.source})`}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={downloadingBundle || status?.hasSourceBundle === false}
              onClick={() => void handleDownloadBundle()}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-60 rounded-lg transition-colors"
            >
              <FileArchive className="w-4 h-4 text-blue-400" />
              <span>
                {downloadingBundle
                  ? 'Packaging ZIP...'
                  : 'Download DragonGroup-LocalBridge-Android.zip'}
              </span>
            </button>
          </div>

          <div className="text-[11px] text-slate-500 text-center">
            {SYSTEM_BRAND_NAME} · Owner: {SYSTEM_OWNER}
          </div>
        </div>
      </div>
    </div>
  );
}
