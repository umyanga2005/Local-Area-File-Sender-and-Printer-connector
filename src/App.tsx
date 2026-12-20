import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  BookOpen,
  ClipboardPaste,
  FolderUp,
  Laptop,
  Menu,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UploadCloud,
  Wifi,
  X,
} from 'lucide-react';
import { AndroidAppModal } from './components/AndroidAppModal.tsx';
import { DevicesView } from './components/DevicesView.tsx';
import {
  FilePreviewDrawer,
  type PreviewTarget,
} from './components/FilePreviewDrawer.tsx';
import { FilesView } from './components/FilesView.tsx';
import { LanAccessView } from './components/LanAccessView.tsx';
import { PinGate } from './components/PinGate.tsx';
import { PrintJobModal } from './components/PrintJobModal.tsx';
import { PrintersView } from './components/PrintersView.tsx';
import { SetupDocsView } from './components/SetupDocsView.tsx';
import { TextShareView } from './components/TextShareView.tsx';
import { SYSTEM_BRAND_NAME, SYSTEM_OWNER } from './constants/branding.ts';
import { useLanWorkspace } from './hooks/useLanWorkspace.ts';
import type { HostFileEntry, SharedFile } from './types.ts';

type WorkspaceTab = 'files' | 'texts' | 'printers' | 'devices' | 'access' | 'docs';

const TAB_LABELS: Record<WorkspaceTab, string> = {
  files: 'Shared Files',
  texts: 'Text Share',
  printers: 'Printers & Queue',
  devices: 'Connected Devices',
  access: 'LAN Access & PIN',
  docs: 'Setup & Docs',
};

export default function App() {
  const {
    connectionState,
    reconnectAttempt,
    latencyMs,
    deviceName,
    renameDevice,
    snapshot,
    security,
    updateStatus,
    diagnostics,
    diagnosticsLoading,
    browserProbe,
    uploads,
    bannerError,
    clearBannerError,
    getAuthHeaders,
    unlockWithPin,
    retryConnectionNow,
    runConnectionDiagnostics,
    uploadFiles,
    pauseUpload,
    resumeUpload,
    cancelUpload,
    downloadFile,
    downloadVaultFilesZip,
    fetchPreviewBlobUrl,
    deleteFile,
    shareTextSnippet,
    deleteTextSnippet,
    clearTextSnippets,
    browseHostFilesystem,
    linkHostShare,
    unlinkHostShare,
    browseHostShare,
    downloadHostFile,
    downloadHostFilesZip,
    fetchHostPreviewBlobUrl,
    rescanPrinters,
    addNetworkPrinter,
    probePrinter,
    deletePrinter,
    configurePrinterGateway,
    downloadPrinterSetupScript,
    submitPrintJob,
    downloadAgentScript,
    downloadWindowsAgentSetup,
    checkWindowsAgentExeStatus,
    downloadWindowsAgentExe,
    downloadAllWindowsPrintersScript,
    generateAgentToken,
    downloadInstaller,
    downloadUserGuide,
    fetchMobileAppStatus,
    checkMobileApkUpdates,
    downloadRemoteApk,
    downloadAndroidBundle,
    downloadAndroidApk,
    updatePinConfig,
    updateWorkspaceSettings,
    toggleAutoSharePrinters,
    updateFixedIpConfig,
    downloadStaticIpScript,
    checkForUpdates,
    saveGitHubToken,
    applyUpdate,
  } = useLanWorkspace();

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('files');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [androidModalOpen, setAndroidModalOpen] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [printTargetFileId, setPrintTargetFileId] = useState<string | undefined>(undefined);
  const [printTargetHostFile, setPrintTargetHostFile] = useState<HostFileEntry | null>(null);
  const [printTargetPrinterId, setPrintTargetPrinterId] = useState<string | undefined>(
    undefined
  );
  const [windowDragging, setWindowDragging] = useState(false);
  const [dismissedUpdateCommit, setDismissedUpdateCommit] = useState<string | null>(null);
  const [updateActionError, setUpdateActionError] = useState<string | null>(null);
  const headerUploadInputRef = useRef<HTMLInputElement | null>(null);

  const runBrowserPrintLoader = async (
    loader: () => Promise<{ url: string; textContent?: string }>
  ) => {
    const { url, textContent } = await loader();
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const cleanup = () => {
      window.setTimeout(() => {
        if (url) URL.revokeObjectURL(url);
        iframe.remove();
      }, 2500);
    };

    if (textContent !== undefined) {
      const doc = iframe.contentDocument;
      if (doc) {
        doc.open();
        doc.write(
          '<!doctype html><html><body><pre style="font-family:monospace;white-space:pre-wrap;font-size:12px;"></pre></body></html>'
        );
        doc.close();
        const pre = doc.querySelector('pre');
        if (pre) pre.textContent = textContent;
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      }
      cleanup();
      return;
    }

    if (url) {
      iframe.onload = () => {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
        cleanup();
      };
      iframe.src = url;
    } else {
      cleanup();
    }
  };

  const handleBrowserPrint = (file: SharedFile) =>
    runBrowserPrintLoader(() => fetchPreviewBlobUrl(file));

  const handleBrowserPrintHost = (file: HostFileEntry) =>
    runBrowserPrintLoader(() => fetchHostPreviewBlobUrl(file));

  const isHostClient = Boolean(security?.isHostClient ?? snapshot?.isHostClient ?? false);

  useEffect(() => {
    if (
      !isHostClient &&
      activeTab !== 'files' &&
      activeTab !== 'texts' &&
      activeTab !== 'printers'
    ) {
      setActiveTab('files');
    }
  }, [activeTab, isHostClient]);

  if (connectionState === 'locked') {
    return (
      <PinGate
        hostDisplayName={security?.hostDisplayName || SYSTEM_BRAND_NAME}
        initialDeviceName={deviceName}
        onUnlock={unlockWithPin}
      />
    );
  }

  const files = snapshot?.files ?? [];
  const textSnippets = snapshot?.textSnippets ?? [];
  const hostShares = snapshot?.hostShares ?? [];
  const printers = snapshot?.printers ?? [];
  const printJobs = snapshot?.printJobs ?? [];
  const devices = snapshot?.devices ?? [];
  const networkInterfaces = snapshot?.networkInterfaces ?? [];
  const hostDisplayName =
    security?.hostDisplayName || snapshot?.hostHostname || SYSTEM_BRAND_NAME;

  const allNavItems: Array<{
    id: WorkspaceTab;
    label: string;
    shortLabel: string;
    count?: number;
    icon: React.ReactNode;
    hostOnly?: boolean;
  }> = [
    {
      id: 'files',
      label: 'Shared Files',
      shortLabel: 'Files',
      count: files.length + hostShares.length,
      icon: <FolderUp className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'texts',
      label: 'Text Share',
      shortLabel: 'Text',
      count: textSnippets.length,
      icon: <ClipboardPaste className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'printers',
      label: 'Printers & Queue',
      shortLabel: 'Printers',
      count: printers.length,
      icon: <Printer className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'devices',
      label: 'Connected Devices',
      shortLabel: 'Devices',
      count: devices.length,
      icon: <Laptop className="w-4 h-4 shrink-0" />,
      hostOnly: true,
    },
    {
      id: 'access',
      label: 'LAN Access & PIN',
      shortLabel: 'Access',
      icon: <ShieldCheck className="w-4 h-4 shrink-0" />,
      hostOnly: true,
    },
    {
      id: 'docs',
      label: 'Setup & Docs',
      shortLabel: 'Setup',
      count: updateStatus?.updateAvailable ? 1 : undefined,
      icon: <BookOpen className="w-4 h-4 shrink-0" />,
      hostOnly: true,
    },
  ];

  const navItems = allNavItems.filter((item) => isHostClient || !item.hostOnly);

  const isUpdatingNow =
    isHostClient &&
    (updateStatus?.state === 'pulling' ||
      updateStatus?.state === 'downloading' ||
      updateStatus?.state === 'installing' ||
      updateStatus?.state === 'building' ||
      updateStatus?.state === 'restarting');

  const showUpdateNotification =
    Boolean(updateStatus?.updateAvailable) &&
    dismissedUpdateCommit !== (updateStatus?.releaseTag || updateStatus?.latestCommit) &&
    !isUpdatingNow;

  const triggerUpdateNow = async () => {
    setUpdateActionError(null);
    try {
      await applyUpdate();
    } catch (err) {
      setUpdateActionError(
        err instanceof Error ? err.message : 'Failed to apply GitHub update.'
      );
    }
  };

  const openPrintForFile = (file: SharedFile) => {
    setPrintTargetHostFile(null);
    setPrintTargetFileId(file.id);
    setPrintTargetPrinterId(undefined);
    setPrintModalOpen(true);
  };

  const openPrintForHostFile = (file: HostFileEntry) => {
    setPrintTargetFileId(undefined);
    setPrintTargetHostFile(file);
    setPrintTargetPrinterId(undefined);
    setPrintModalOpen(true);
  };

  const openPrintForPrinter = (printerId?: string) => {
    setPrintTargetHostFile(null);
    setPrintTargetFileId(files[0]?.id);
    setPrintTargetPrinterId(printerId);
    setPrintModalOpen(true);
  };

  return (
    <div
      className="min-h-screen bg-[#060B18] text-slate-100 flex overflow-x-hidden"
      onDragEnter={(e) => {
        const types = Array.from(e.dataTransfer?.types || []);
        if (types.includes('application/x-localbridge-file')) return;
        if (types.includes('Files')) {
          setWindowDragging(true);
        }
      }}
      onDragOver={(e) => {
        const types = Array.from(e.dataTransfer?.types || []);
        if (types.includes('application/x-localbridge-file')) return;
        if (types.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        const types = Array.from(e.dataTransfer?.types || []);
        if (types.includes('application/x-localbridge-file')) {
          setWindowDragging(false);
          return;
        }
        if (e.dataTransfer?.files?.length) {
          e.preventDefault();
          setWindowDragging(false);
          setActiveTab('files');
          void uploadFiles(e.dataTransfer.files);
        } else {
          setWindowDragging(false);
        }
      }}
    >
      {/* Global Drag Overlay */}
      {windowDragging && (
        <div
          onDragLeave={() => setWindowDragging(false)}
          className="fixed inset-0 z-50 bg-blue-950/60 border-4 border-dashed border-blue-500 flex items-center justify-center pointer-events-none p-4"
        >
          <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl px-6 py-5 sm:px-8 sm:py-6 text-center max-w-md">
            <UploadCloud className="w-8 h-8 text-blue-400 mx-auto mb-2" />
            <p className="text-sm sm:text-base font-semibold text-slate-50">
              Drop files to share across your LAN (up to 10 GB)
            </p>
          </div>
        </div>
      )}

      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-30 bg-[#020612]/70 lg:hidden"
        />
      )}

      {/* Left Sidebar (256px on desktop, slide-over drawer on mobile/tablet) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-72 sm:w-64 bg-[#081020] border-r border-[#1E3054] flex flex-col justify-between transition-transform duration-150 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-14 lg:h-16 px-4 sm:px-5 border-b border-[#1E3054] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src="/pwa-192x192.png"
                alt={SYSTEM_BRAND_NAME}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-lg border border-[#1E3054] object-cover shrink-0 bg-[#081020]"
              />
              <span
                title={SYSTEM_BRAND_NAME}
                className="text-sm font-bold tracking-tight text-slate-50 whitespace-nowrap truncate"
              >
                {SYSTEM_BRAND_NAME}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-2 text-slate-400 hover:text-slate-100 lg:hidden"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <nav aria-label="Workspace views" className="p-3 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#11203D] text-blue-300 border border-[#1E3054]'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-[#0D182E]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.count === 'number' && (
                    <span
                      className={`text-xs font-mono tabular-nums ${
                        active ? 'text-blue-300' : 'text-slate-500'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Real WebSocket Heartbeat & Device Readout */}
        <div className="p-4 border-t border-[#1E3054] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  connectionState === 'connected'
                    ? 'bg-emerald-500 animate-pulse'
                    : connectionState === 'reconnecting'
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-slate-500'
                }`}
              />
              <span className="text-xs font-medium text-slate-200 truncate">
                {connectionState === 'connected'
                  ? 'LAN Synced'
                  : connectionState === 'reconnecting'
                    ? 'Reconnecting...'
                    : 'Connecting...'}
              </span>
            </div>
            {latencyMs !== null && connectionState === 'connected' && (
              <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                {latencyMs}ms
              </span>
            )}
          </div>

          <div className="text-xs text-slate-400 truncate">
            Hub: <span className="text-slate-200 font-medium">{hostDisplayName}</span>
          </div>
          <div className="text-xs text-slate-400 truncate">
            This PC: <span className="text-slate-200 font-medium">{deviceName}</span>
          </div>
          <div className="text-xs text-slate-400 truncate select-none">
            Owner: <span className="text-slate-200 font-medium">{SYSTEM_OWNER}</span>
          </div>

          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              setAndroidModalOpen(true);
            }}
            className="w-full min-h-[40px] flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
          >
            <Smartphone className="w-3.5 h-3.5 text-blue-400" />
            <span>Get Android App</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 h-12 lg:h-16 bg-[#081020]/95 backdrop-blur border-b border-[#1E3054] px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-6">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center -ml-1.5 text-slate-300 hover:text-slate-100 lg:hidden"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap truncate max-w-[180px]">
                {hostDisplayName}
              </span>
              <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="text-sm sm:text-base font-semibold text-slate-50 truncate">
                {TAB_LABELS[activeTab]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setAndroidModalOpen(true)}
              title="Download or install Android mobile app"
              className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Smartphone className="w-4 h-4 text-blue-400" />
              <span className="hidden md:inline">Android App</span>
            </button>
            <input
              ref={headerUploadInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  setActiveTab('files');
                  void uploadFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            {activeTab === 'printers' ? (
              <button
                type="button"
                onClick={() => openPrintForPrinter()}
                className="inline-flex items-center gap-1.5 sm:gap-2 min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="w-4 h-4" />
                <span className="hidden sm:inline">Send Print Job</span>
                <span className="sm:hidden">Print</span>
              </button>
            ) : activeTab === 'docs' ? (
              <button
                type="button"
                onClick={() => void downloadUserGuide()}
                className="inline-flex items-center gap-1.5 sm:gap-2 min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-4 h-4" />
                <span className="hidden sm:inline">Download Guide</span>
                <span className="sm:hidden">Guide</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => headerUploadInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 sm:gap-2 min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Share Files</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 px-4 pt-4 pb-20 sm:px-6 sm:pt-6 lg:p-8 max-w-7xl w-full mx-auto space-y-5 sm:space-y-6">
          {isUpdatingNow && updateStatus && (
            <div
              role="status"
              className="px-4 py-3.5 bg-[#0D182E] border border-blue-500/60 rounded-xl space-y-2 text-sm text-slate-100"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <RefreshCw className="w-4 h-4 text-blue-400 animate-spin shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-50">
                      Updating {SYSTEM_BRAND_NAME} from GitHub
                    </div>
                    <div className="text-xs text-slate-300 truncate">
                      {updateStatus.detail}
                    </div>
                  </div>
                </div>
                {typeof updateStatus.downloadProgress === 'number' &&
                  updateStatus.state === 'downloading' && (
                    <span className="text-xs font-mono tabular-nums text-blue-300 shrink-0">
                      {updateStatus.downloadProgress}%
                    </span>
                  )}
              </div>
              {typeof updateStatus.downloadProgress === 'number' &&
                updateStatus.state === 'downloading' && (
                  <div className="w-full h-1.5 bg-[#060B18] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-500 transition-all duration-150"
                      style={{ width: `${Math.min(100, Math.max(0, updateStatus.downloadProgress))}%` }}
                    />
                  </div>
                )}
            </div>
          )}

          {showUpdateNotification && updateStatus && (
            <div
              role="status"
              className="px-4 py-3.5 bg-[#0D182E] border border-blue-500/60 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
            >
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <ArrowDownToLine className="w-4 h-4 text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
                <div className="min-w-0">
                  <div className="font-semibold text-slate-50 flex flex-wrap items-center gap-2">
                    <span>App Update Available from GitHub</span>
                    {(updateStatus.releaseTag || updateStatus.latestCommit) && (
                      <span className="text-xs font-mono tabular-nums text-blue-300">
                        {updateStatus.releaseTag || `commit ${updateStatus.latestCommit}`}
                      </span>
                    )}
                    {updateStatus.installerAssetName && (
                      <span className="text-xs font-mono text-slate-400">
                        · {updateStatus.installerAssetName}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-300 truncate mt-0.5">
                    {updateStatus.latestMessage || updateStatus.detail}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isHostClient ? (
                  updateStatus.canAutoUpdate ||
                  updateStatus.installMode === 'packaged' ||
                  updateStatus.installMode === 'archive' ? (
                    <button
                      type="button"
                      onClick={() => void triggerUpdateNow()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>
                        {updateStatus.installMode === 'packaged'
                          ? 'Update & Install'
                          : 'Update & Restart'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveTab('docs')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <span>View Update Details</span>
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab('printers')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <ArrowDownToLine className="w-3.5 h-3.5" />
                    <span>Open Downloads</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setDismissedUpdateCommit(
                      updateStatus.releaseTag || updateStatus.latestCommit || 'dismissed'
                    )
                  }
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap"
                >
                  Later
                </button>
              </div>
            </div>
          )}

          {updateActionError && (
            <div
              role="alert"
              className="px-4 py-3 bg-red-950/60 border border-red-900/70 rounded-xl flex items-center justify-between gap-3 text-sm text-red-200"
            >
              <span>{updateActionError}</span>
              <button
                type="button"
                onClick={() => setUpdateActionError(null)}
                className="text-xs font-medium underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {connectionState === 'reconnecting' && (
            <div
              role="status"
              className="px-4 py-3 bg-amber-950/50 border border-amber-800/70 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-200"
            >
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <Wifi className="w-4 h-4 shrink-0 text-amber-400 mt-0.5 sm:mt-0" />
                <div className="min-w-0 space-y-1">
                  <div>
                    {isUpdatingNow || updateStatus?.state === 'restarting'
                      ? 'Server is restarting after update. Reconnecting automatically...'
                      : `Local network connection interrupted. Automatically retrying${reconnectAttempt > 0 ? ` (attempt #${reconnectAttempt})` : ''}...`}
                  </div>
                  {(snapshot?.fallbackLanUrls?.length ?? 0) > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-amber-100/90">
                      <span>Try alternate host URL:</span>
                      {snapshot!.fallbackLanUrls!.slice(0, 3).map((alt) => (
                        <a
                          key={`retry-alt-${alt.url}`}
                          href={alt.url}
                          className="font-mono underline hover:text-white"
                        >
                          {alt.url}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void retryConnectionNow()}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-100 bg-amber-900/60 hover:bg-amber-900 border border-amber-700/70 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Now</span>
              </button>
            </div>
          )}

          {bannerError && (
            <div
              role="alert"
              className="px-4 py-3 bg-red-950/60 border border-red-900/70 rounded-xl flex items-center justify-between gap-3 text-sm text-red-200"
            >
              <span>{bannerError}</span>
              <button
                type="button"
                onClick={clearBannerError}
                className="text-xs font-medium underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {isHostClient &&
            security?.fixedIpStatus &&
            (security.fixedIpStatus.ipMismatch || security.fixedIpStatus.bindWarning) && (
              <div
                role="status"
                className="px-4 py-3 bg-amber-950/50 border border-amber-800/70 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-200"
              >
                <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5 sm:mt-0" />
                  <span className="text-xs sm:text-sm">
                    {security.fixedIpStatus.ipMismatch ? (
                      <>
                        Fixed Local IP{' '}
                        <span className="font-mono text-amber-100">
                          {security.fixedIpStatus.configuredIp}
                        </span>{' '}
                        is not currently active on this machine
                        {security.fixedIpStatus.currentPrimaryIp
                          ? ` (active IP: ${security.fixedIpStatus.currentPrimaryIp}).`
                          : '.'}
                      </>
                    ) : (
                      security.fixedIpStatus.bindWarning
                    )}
                  </span>
                </div>
                {activeTab !== 'access' && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('access')}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-amber-100 bg-amber-900/60 hover:bg-amber-900 border border-amber-700/70 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Configure Fixed IP
                  </button>
                )}
              </div>
            )}

          {activeTab === 'files' && (
            <FilesView
              files={files}
              hostShares={hostShares}
              devices={devices}
              hostHostname={hostDisplayName}
              isHostClient={isHostClient}
              uploads={uploads}
              maxFileSizeMb={security?.maxFileSizeMb ?? 10240}
              loading={!snapshot && connectionState !== 'connected'}
              getAuthHeaders={getAuthHeaders}
              onDownloadAgent={downloadAgentScript}
              onUploadFiles={uploadFiles}
              onPauseUpload={pauseUpload}
              onResumeUpload={resumeUpload}
              onCancelUpload={cancelUpload}
              onDownloadFile={downloadFile}
              onDownloadVaultFilesZip={downloadVaultFilesZip}
              onDeleteFile={deleteFile}
              onPreviewFile={(file) => setPreviewTarget({ kind: 'vault', file })}
              onPrintFile={openPrintForFile}
              onBrowseHostFilesystem={browseHostFilesystem}
              onLinkHostShare={linkHostShare}
              onUnlinkHostShare={unlinkHostShare}
              onBrowseHostShare={browseHostShare}
              onDownloadHostFile={downloadHostFile}
              onDownloadHostFilesZip={downloadHostFilesZip}
              onPreviewHostFile={(file, shareLabel) =>
                setPreviewTarget({ kind: 'host', file, shareLabel })
              }
              onPrintHostFile={openPrintForHostFile}
            />
          )}

          {activeTab === 'texts' && (
            <TextShareView
              snippets={textSnippets}
              deviceName={deviceName}
              loading={!snapshot && connectionState !== 'connected'}
              onShareText={shareTextSnippet}
              onDeleteText={deleteTextSnippet}
              onClearAllTexts={clearTextSnippets}
            />
          )}

          {activeTab === 'printers' && (
            <PrintersView
              printers={printers}
              printJobs={printJobs}
              devices={devices}
              hostPlatform={snapshot?.hostPlatform}
              hostHostname={snapshot?.hostHostname}
              isHostClient={isHostClient}
              autoSharePrinters={security?.autoSharePrinters ?? true}
              mdnsActive={snapshot?.mdnsActive}
              mdnsHostname={snapshot?.mdnsHostname}
              ippPort631Active={snapshot?.ippPort631Active}
              osSpoolerAvailable={snapshot?.osSpoolerAvailable ?? false}
              osSpoolerMessage={snapshot?.osSpoolerMessage ?? 'Checking local spooler...'}
              networkInterfaces={networkInterfaces}
              pinRequired={security?.pinRequired ?? false}
              onRescan={rescanPrinters}
              onToggleAutoShare={toggleAutoSharePrinters}
              onAddPrinter={addNetworkPrinter}
              onProbePrinter={probePrinter}
              onDeletePrinter={deletePrinter}
              onConfigureGateway={configurePrinterGateway}
              onDownloadSetupScript={downloadPrinterSetupScript}
              onOpenPrintModal={openPrintForPrinter}
              onDownloadAgent={downloadAgentScript}
              onDownloadWindowsAgentSetup={downloadWindowsAgentSetup}
              onCheckWindowsAgentExeStatus={checkWindowsAgentExeStatus}
              onDownloadWindowsAgentExe={downloadWindowsAgentExe}
              onDownloadAllWindowsPrinters={downloadAllWindowsPrintersScript}
              onDownloadAirPrintGuide={() => downloadUserGuide('airprint')}
              onGenerateAgentToken={generateAgentToken}
            />
          )}

          {isHostClient && activeTab === 'devices' && (
            <DevicesView
              devices={devices}
              currentDeviceName={deviceName}
              connectionState={connectionState}
              latencyMs={latencyMs}
              onRenameDevice={renameDevice}
            />
          )}

          {isHostClient && activeTab === 'access' && security && (
            <LanAccessView
              networkInterfaces={networkInterfaces}
              fallbackLanUrls={snapshot?.fallbackLanUrls}
              hostHostname={snapshot?.hostHostname || 'localhost'}
              hostPlatform={snapshot?.hostPlatform || 'node'}
              security={security}
              diagnostics={diagnostics}
              diagnosticsLoading={diagnosticsLoading}
              browserProbe={browserProbe}
              onRunDiagnostics={runConnectionDiagnostics}
              onUpdatePin={updatePinConfig}
              onUpdateSettings={updateWorkspaceSettings}
              onUpdateFixedIp={updateFixedIpConfig}
              onDownloadStaticIpScript={downloadStaticIpScript}
              onOpenAndroidModal={() => setAndroidModalOpen(true)}
            />
          )}

          {isHostClient && activeTab === 'docs' && (
            <SetupDocsView
              networkInterfaces={networkInterfaces}
              updateStatus={updateStatus}
              pinRequired={security?.pinRequired ?? false}
              onCheckForUpdates={checkForUpdates}
              onSaveGitHubToken={saveGitHubToken}
              onApplyUpdate={applyUpdate}
              onDownloadInstaller={downloadInstaller}
              onDownloadUserGuide={() => downloadUserGuide('guide')}
              onDownloadUserManual={() => downloadUserGuide('manual')}
              onDownloadAirPrintGuide={() => downloadUserGuide('airprint')}
              onDownloadWindowsAgentExe={downloadWindowsAgentExe}
              onOpenAndroidModal={() => setAndroidModalOpen(true)}
            />
          )}
          <div className="lg:hidden pt-2 text-center text-[11px] text-slate-500 select-none">
            {SYSTEM_BRAND_NAME} · This PC: {deviceName} · Owner: {SYSTEM_OWNER}
          </div>
        </main>

        {/* Mobile & Tablet Sticky Bottom Navigation Bar */}
        <nav
          aria-label="Mobile workspace navigation"
          className="lg:hidden fixed inset-x-0 bottom-0 z-20 h-14 bg-[#081020]/95 backdrop-blur border-t border-[#1E3054] flex items-stretch justify-around px-1"
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex-1 min-w-0 min-h-[44px] flex flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors ${
                  active ? 'text-blue-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="relative inline-flex items-center justify-center">
                  {item.icon}
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span className="ml-1 text-[10px] font-mono tabular-nums text-slate-400">
                      {item.count > 99 ? '99+' : item.count}
                    </span>
                  )}
                </span>
                <span className="truncate max-w-full">
                  {navItems.length <= 2 ? item.label : item.shortLabel}
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      <FilePreviewDrawer
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        fetchPreviewBlobUrl={fetchPreviewBlobUrl}
        fetchHostPreviewBlobUrl={fetchHostPreviewBlobUrl}
        onDownloadVault={downloadFile}
        onDownloadHost={downloadHostFile}
        onOpenPrintModal={(t) => {
          setPreviewTarget(null);
          if (t.kind === 'vault') {
            openPrintForFile(t.file);
          } else {
            openPrintForHostFile(t.file);
          }
        }}
        onBrowserPrint={(t) =>
          t.kind === 'vault'
            ? handleBrowserPrint(t.file)
            : handleBrowserPrintHost(t.file)
        }
      />

      <PrintJobModal
        open={printModalOpen}
        files={files}
        printers={printers}
        initialFileId={printTargetFileId}
        initialHostFile={printTargetHostFile}
        initialPrinterId={printTargetPrinterId}
        onClose={() => setPrintModalOpen(false)}
        onSubmitJob={submitPrintJob}
        onBrowserPrintFile={handleBrowserPrint}
        onBrowserPrintHostFile={handleBrowserPrintHost}
      />

      <AndroidAppModal
        open={androidModalOpen}
        onClose={() => setAndroidModalOpen(false)}
        fetchMobileAppStatus={fetchMobileAppStatus}
        onCheckMobileApkUpdates={checkMobileApkUpdates}
        onDownloadRemoteApk={downloadRemoteApk}
        onDownloadBundle={downloadAndroidBundle}
        onDownloadApk={downloadAndroidApk}
      />
    </div>
  );
}
