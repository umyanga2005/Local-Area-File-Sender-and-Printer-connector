import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  BookOpen,
  FolderUp,
  Laptop,
  Menu,
  Printer,
  RefreshCw,
  ShieldCheck,
  UploadCloud,
  Wifi,
  X,
} from 'lucide-react';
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
import { SYSTEM_BRAND_NAME, SYSTEM_OWNER } from './constants/branding.ts';
import { useLanWorkspace } from './hooks/useLanWorkspace.ts';
import type { HostFileEntry, SharedFile } from './types.ts';

type WorkspaceTab = 'files' | 'printers' | 'devices' | 'access' | 'docs';

const TAB_LABELS: Record<WorkspaceTab, string> = {
  files: 'Shared Files',
  printers: 'Printers & Queue',
  devices: 'Connected Devices',
  access: 'LAN Access & PIN',
  docs: 'Setup & Docs',
};

export default function App() {
  const {
    connectionState,
    latencyMs,
    deviceName,
    renameDevice,
    snapshot,
    security,
    updateStatus,
    uploads,
    bannerError,
    clearBannerError,
    unlockWithPin,
    uploadFiles,
    pauseUpload,
    resumeUpload,
    cancelUpload,
    downloadFile,
    fetchPreviewBlobUrl,
    deleteFile,
    browseHostFilesystem,
    linkHostShare,
    unlinkHostShare,
    browseHostShare,
    downloadHostFile,
    fetchHostPreviewBlobUrl,
    rescanPrinters,
    addNetworkPrinter,
    probePrinter,
    deletePrinter,
    submitPrintJob,
    downloadAgentScript,
    generateAgentToken,
    downloadInstaller,
    downloadUserGuide,
    updatePinConfig,
    updateWorkspaceSettings,
    checkForUpdates,
    saveGitHubToken,
    applyUpdate,
  } = useLanWorkspace();

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('files');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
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
    if (!isHostClient && activeTab !== 'files' && activeTab !== 'printers') {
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
    count?: number;
    icon: React.ReactNode;
    hostOnly?: boolean;
  }> = [
    {
      id: 'files',
      label: 'Shared Files',
      count: files.length + hostShares.length,
      icon: <FolderUp className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'printers',
      label: 'Printers & Queue',
      count: printers.length,
      icon: <Printer className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'devices',
      label: 'Connected Devices',
      count: devices.length,
      icon: <Laptop className="w-4 h-4 shrink-0" />,
      hostOnly: true,
    },
    {
      id: 'access',
      label: 'LAN Access & PIN',
      icon: <ShieldCheck className="w-4 h-4 shrink-0" />,
      hostOnly: true,
    },
    {
      id: 'docs',
      label: 'Setup & Docs',
      count: updateStatus?.updateAvailable ? 1 : undefined,
      icon: <BookOpen className="w-4 h-4 shrink-0" />,
      hostOnly: true,
    },
  ];

  const navItems = allNavItems.filter((item) => isHostClient || !item.hostOnly);

  const isUpdatingNow =
    isHostClient &&
    (updateStatus?.state === 'pulling' ||
      updateStatus?.state === 'installing' ||
      updateStatus?.state === 'building' ||
      updateStatus?.state === 'restarting');

  const showUpdateNotification =
    isHostClient &&
    Boolean(updateStatus?.updateAvailable) &&
    dismissedUpdateCommit !== updateStatus?.latestCommit &&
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
      className="min-h-screen bg-[#060B18] text-slate-100 flex"
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          setWindowDragging(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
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
          className="fixed inset-0 z-50 bg-blue-950/60 border-4 border-dashed border-blue-500 flex items-center justify-center pointer-events-none"
        >
          <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl px-8 py-6 text-center">
            <UploadCloud className="w-8 h-8 text-blue-400 mx-auto mb-2" />
            <p className="text-base font-semibold text-slate-50">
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

      {/* Left Sidebar (256px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-[#081020] border-r border-[#1E3054] flex flex-col justify-between transition-transform duration-150 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-16 px-5 border-b border-[#1E3054] flex items-center justify-between gap-2">
            <span
              title={SYSTEM_BRAND_NAME}
              className="text-sm font-bold tracking-tight text-slate-50 whitespace-nowrap truncate"
            >
              {SYSTEM_BRAND_NAME}
            </span>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation"
              className="p-1.5 text-slate-400 hover:text-slate-100 lg:hidden"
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
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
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
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-[#081020] border-b border-[#1E3054] px-6 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="p-2 -ml-2 text-slate-400 hover:text-slate-100 lg:hidden"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">
                {hostDisplayName}
              </span>
              <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="text-base font-semibold text-slate-50 truncate">
                {TAB_LABELS[activeTab]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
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
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="w-4 h-4" />
                <span>Send Print Job</span>
              </button>
            ) : activeTab === 'docs' ? (
              <button
                type="button"
                onClick={() => void downloadUserGuide()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-4 h-4" />
                <span>Download Guide</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => headerUploadInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Share Files</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
          {isUpdatingNow && updateStatus && (
            <div
              role="status"
              className="px-4 py-3.5 bg-[#0D182E] border border-blue-500/60 rounded-xl flex items-center justify-between gap-4 text-sm text-slate-100"
            >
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
                    {updateStatus.latestCommit && (
                      <span className="text-xs font-mono tabular-nums text-blue-300">
                        commit {updateStatus.latestCommit}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-300 truncate mt-0.5">
                    {updateStatus.latestMessage || updateStatus.detail}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {updateStatus.canAutoUpdate ? (
                  <button
                    type="button"
                    onClick={() => void triggerUpdateNow()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Update &amp; Restart</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab('docs')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>View Update Details</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setDismissedUpdateCommit(updateStatus.latestCommit || 'dismissed')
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
              className="px-4 py-3 bg-amber-950/50 border border-amber-800/70 rounded-xl flex items-center justify-between gap-3 text-sm text-amber-200"
            >
              <div className="flex items-center gap-2">
                <Wifi className="w-4 h-4 shrink-0 text-amber-400" />
                <span>
                  {isUpdatingNow || updateStatus?.state === 'restarting'
                    ? 'Server is restarting after update. Reconnecting automatically...'
                    : 'Local network connection interrupted. Automatically reconnecting and resyncing workspace...'}
                </span>
              </div>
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

          {activeTab === 'files' && (
            <FilesView
              files={files}
              hostShares={hostShares}
              hostHostname={hostDisplayName}
              isHostClient={isHostClient}
              uploads={uploads}
              maxFileSizeMb={security?.maxFileSizeMb ?? 10240}
              loading={!snapshot && connectionState !== 'connected'}
              onUploadFiles={uploadFiles}
              onPauseUpload={pauseUpload}
              onResumeUpload={resumeUpload}
              onCancelUpload={cancelUpload}
              onDownloadFile={downloadFile}
              onDeleteFile={deleteFile}
              onPreviewFile={(file) => setPreviewTarget({ kind: 'vault', file })}
              onPrintFile={openPrintForFile}
              onBrowseHostFilesystem={browseHostFilesystem}
              onLinkHostShare={linkHostShare}
              onUnlinkHostShare={unlinkHostShare}
              onBrowseHostShare={browseHostShare}
              onDownloadHostFile={downloadHostFile}
              onPreviewHostFile={(file, shareLabel) =>
                setPreviewTarget({ kind: 'host', file, shareLabel })
              }
              onPrintHostFile={openPrintForHostFile}
            />
          )}

          {activeTab === 'printers' && (
            <PrintersView
              printers={printers}
              printJobs={printJobs}
              osSpoolerAvailable={snapshot?.osSpoolerAvailable ?? false}
              osSpoolerMessage={snapshot?.osSpoolerMessage ?? 'Checking local spooler...'}
              networkInterfaces={networkInterfaces}
              pinRequired={security?.pinRequired ?? false}
              onRescan={rescanPrinters}
              onAddPrinter={addNetworkPrinter}
              onProbePrinter={probePrinter}
              onDeletePrinter={deletePrinter}
              onOpenPrintModal={openPrintForPrinter}
              onDownloadAgent={downloadAgentScript}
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
              hostHostname={snapshot?.hostHostname || 'localhost'}
              hostPlatform={snapshot?.hostPlatform || 'node'}
              security={security}
              onUpdatePin={updatePinConfig}
              onUpdateSettings={updateWorkspaceSettings}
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
              onDownloadUserGuide={downloadUserGuide}
            />
          )}
        </main>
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
    </div>
  );
}
