import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Download,
  Eye,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Home,
  Printer,
  RefreshCw,
  Search,
  Unlink,
  X,
} from 'lucide-react';
import type {
  ConnectedDevice,
  FileCategory,
  HostFileEntry,
  HostFsPickerResult,
  HostShare,
  HostShareBrowseResult,
} from '../types.ts';
import {
  categoryLabel,
  formatBytes,
  formatRelativeTime,
  isPreviewableFile,
} from '../utils/format.ts';

interface HostFoldersBrowserProps {
  hostShares: HostShare[];
  devices?: ConnectedDevice[];
  hostHostname: string;
  isHostClient: boolean;
  onBrowseHostFilesystem: (dirPath?: string, agentId?: string) => Promise<HostFsPickerResult>;
  onLinkHostShare: (
    folderPath: string,
    label?: string,
    target?: {
      sourceKind: 'host' | 'remote-agent';
      agentClientId?: string;
      machineName?: string;
    }
  ) => Promise<HostShare>;
  onUnlinkHostShare: (shareId: string) => Promise<void>;
  onBrowseHostShare: (shareId: string, relativePath?: string) => Promise<HostShareBrowseResult>;
  onDownloadHostFile: (file: HostFileEntry) => Promise<void>;
  onPreviewHostFile: (file: HostFileEntry, shareLabel: string) => void;
  onPrintHostFile: (file: HostFileEntry) => void;
}

function renderCategoryIcon(category: FileCategory) {
  switch (category) {
    case 'image':
      return <FileImage className="w-4 h-4 text-blue-400 shrink-0" />;
    case 'document':
      return <FileText className="w-4 h-4 text-slate-400 shrink-0" />;
    case 'archive':
      return <FileArchive className="w-4 h-4 text-amber-400 shrink-0" />;
    case 'media':
      return <Film className="w-4 h-4 text-cyan-400 shrink-0" />;
    case 'executable':
      return <FileCode2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    default:
      return <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />;
  }
}

export function HostFoldersBrowser({
  hostShares,
  devices = [],
  hostHostname,
  isHostClient,
  onBrowseHostFilesystem,
  onLinkHostShare,
  onUnlinkHostShare,
  onBrowseHostShare,
  onDownloadHostFile,
  onPreviewHostFile,
  onPrintHostFile,
}: HostFoldersBrowserProps) {
  const [selectedShareId, setSelectedShareId] = useState<string | null>(null);
  const [currentRelPath, setCurrentRelPath] = useState<string>('');
  const [browseData, setBrowseData] = useState<HostShareBrowseResult | null>(null);
  const [loadingBrowse, setLoadingBrowse] = useState(false);
  const [search, setSearch] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  // Link Folder modal state
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [targetAgentId, setTargetAgentId] = useState<string>('');
  const [folderPathInput, setFolderPathInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [pickerVisible, setPickerVisible] = useState(false);
  const [pickerData, setPickerData] = useState<HostFsPickerResult | null>(null);
  const [loadingPicker, setLoadingPicker] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  const shareCapableAgents = useMemo(
    () => devices.filter((d) => d.kind === 'print-bridge'),
    [devices]
  );

  const activeShare = useMemo(
    () => hostShares.find((s) => s.id === selectedShareId) || null,
    [hostShares, selectedShareId]
  );

  const loadShareDir = useCallback(
    async (shareId: string, relPath = '') => {
      setLoadingBrowse(true);
      setActionError(null);
      try {
        const res = await onBrowseHostShare(shareId, relPath);
        setBrowseData(res);
        setCurrentRelPath(res.currentPath);
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : 'Failed to open host folder.'
        );
      } finally {
        setLoadingBrowse(false);
      }
    },
    [onBrowseHostShare]
  );

  useEffect(() => {
    if (selectedShareId && !hostShares.some((s) => s.id === selectedShareId)) {
      setSelectedShareId(null);
      setCurrentRelPath('');
      setBrowseData(null);
    }
  }, [hostShares, selectedShareId]);

  const openShare = (shareId: string) => {
    setSelectedShareId(shareId);
    setSearch('');
    void loadShareDir(shareId, '');
  };

  const handleUnlink = async (share: HostShare) => {
    setActionError(null);
    try {
      await onUnlinkHostShare(share.id);
      if (selectedShareId === share.id) {
        setSelectedShareId(null);
        setBrowseData(null);
        setCurrentRelPath('');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to unlink folder.');
    }
  };

  const loadPickerDir = async (dirPath?: string, agentIdOverride?: string) => {
    const activeAgentId =
      agentIdOverride !== undefined ? agentIdOverride : targetAgentId;
    setLoadingPicker(true);
    setPickerError(null);
    try {
      const data = await onBrowseHostFilesystem(
        dirPath,
        activeAgentId || undefined
      );
      setPickerData(data);
      setFolderPathInput(data.currentPath);
    } catch (err) {
      setPickerError(
        err instanceof Error ? err.message : 'Could not browse directory.'
      );
    } finally {
      setLoadingPicker(false);
    }
  };

  const openLinkModal = () => {
    setLinkModalOpen(true);
    setTargetAgentId('');
    setFolderPathInput('');
    setLabelInput('');
    setPickerVisible(true);
    setPickerError(null);
    void loadPickerDir(undefined, '');
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPathInput.trim()) {
      setPickerError('Enter or browse to a folder path on the selected PC.');
      return;
    }
    setLinking(true);
    setPickerError(null);
    try {
      const selectedAgent = targetAgentId
        ? shareCapableAgents.find((d) => d.clientId === targetAgentId)
        : undefined;
      const share = await onLinkHostShare(
        folderPathInput.trim(),
        labelInput.trim() || undefined,
        selectedAgent
          ? {
              sourceKind: 'remote-agent',
              agentClientId: selectedAgent.clientId,
              machineName: selectedAgent.deviceName,
            }
          : {
              sourceKind: 'host',
              machineName: hostHostname,
            }
      );
      setLinkModalOpen(false);
      openShare(share.id);
    } catch (err) {
      setPickerError(err instanceof Error ? err.message : 'Failed to link folder.');
    } finally {
      setLinking(false);
    }
  };

  const filteredFolders = useMemo(() => {
    if (!browseData) return [];
    const q = search.trim().toLowerCase();
    if (!q) return browseData.folders;
    return browseData.folders.filter((f) => f.name.toLowerCase().includes(q));
  }, [browseData, search]);

  const filteredFiles = useMemo(() => {
    if (!browseData) return [];
    const q = search.trim().toLowerCase();
    if (!q) return browseData.files;
    return browseData.files.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.extension.toLowerCase().includes(q)
    );
  }, [browseData, search]);

  return (
    <div className="space-y-6">
      {/* Zero-Copy Explanation & Link Action Card */}
      <div className="rounded-xl border border-[#1E3054] bg-[#0D182E] p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3 sm:gap-4 min-w-0">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-lg bg-[#11203D] border border-[#1E3054] text-blue-400 flex items-center justify-center shrink-0">
            <HardDrive className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-slate-50">
              Shared Disk Folders ({hostHostname} &amp; Connected Share PCs)
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Browse, preview, download, and direct-print folders from the host or any Print
              Bridge Share PC with zero duplicate copies
              <span aria-hidden="true"> · </span>
              Read-only for LAN devices
            </p>
          </div>
        </div>

        {isHostClient && (
          <button
            type="button"
            onClick={openLinkModal}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <FolderPlus className="w-4 h-4" />
            <span>Share Folder Path</span>
          </button>
        )}
      </div>

      {actionError && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
        >
          {actionError}
        </div>
      )}

      {/* Root View: Linked Host Folders List OR Subfolder Browser */}
      {!activeShare ? (
        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden">
          {hostShares.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <FolderOpen className="w-9 h-9 text-slate-600 mx-auto mb-3" />
              <h3 className="text-sm font-semibold text-slate-100">
                No host folders linked yet
              </h3>
              <p className="text-sm text-slate-400 mt-1 max-w-md mx-auto">
                {isHostClient
                  ? `Link a folder from ${hostHostname} (such as Downloads, ISOs, or Media) to stream files directly to every device on your network with zero duplicate copies.`
                  : `Folders shared from ${hostHostname} will appear here for read-only browsing, previewing, downloading, and printing.`}
              </p>
              {isHostClient && (
                <button
                  type="button"
                  onClick={openLinkModal}
                  className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                >
                  <FolderPlus className="w-4 h-4" />
                  <span>Link First Folder</span>
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#1E3054]">
              {hostShares.map((share) => (
                <div
                  key={share.id}
                  className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#11203D]/50 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => openShare(share.id)}
                    className="flex items-start gap-3.5 text-left min-w-0 flex-1"
                  >
                    <Folder className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-100 truncate">
                        {share.label}
                      </div>
                      <div className="text-xs font-mono text-slate-400 truncate mt-0.5">
                        {share.rootPath}
                      </div>
                      <div className="text-xs text-slate-400 mt-1 tabular-nums">
                        <span className="text-slate-200 font-medium">
                          {share.sourceKind === 'remote-agent'
                            ? `Share PC: ${share.machineName || share.addedByDevice}`
                            : `Host PC: ${share.machineName || hostHostname}`}
                        </span>
                        <span aria-hidden="true"> · </span>
                        Read-only stream
                        {share.managedByAgent && (
                          <span> · Bridge --share</span>
                        )}
                        {share.exists === false && (
                          <span className="text-amber-400">
                            {' '}
                            · {share.sourceKind === 'remote-agent' ? 'Share PC offline' : 'Folder unavailable'}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openShare(share.id)}
                      className="flex-1 sm:flex-initial min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-200 bg-blue-950/70 border border-blue-800/60 hover:bg-blue-900/70 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Browse</span>
                    </button>
                    {isHostClient && !share.managedByAgent && (
                      <button
                        type="button"
                        onClick={() => void handleUnlink(share)}
                        title="Unlink folder from app (keeps original files intact)"
                        className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#11203D] border border-[#1E3054] hover:text-red-300 hover:border-red-900/60 rounded-lg transition-colors whitespace-nowrap"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                        <span>Unlink</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Breadcrumb & Search Toolbar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <button
                type="button"
                onClick={() => {
                  setSelectedShareId(null);
                  setBrowseData(null);
                  setCurrentRelPath('');
                  setSearch('');
                }}
                className="min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-[#0D182E] border border-[#1E3054] hover:text-white rounded-md transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>All Host Folders</span>
              </button>

              {browseData?.breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.relativePath || 'root'}>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                  <button
                    type="button"
                    onClick={() => void loadShareDir(activeShare.id, crumb.relativePath)}
                    className={`min-h-[36px] px-2.5 py-1 text-xs rounded-md transition-colors truncate max-w-[160px] sm:max-w-[180px] ${
                      idx === browseData.breadcrumbs.length - 1
                        ? 'font-semibold text-blue-300 bg-[#11203D] border border-[#1E3054]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {crumb.label}
                  </button>
                </React.Fragment>
              ))}
            </div>

            <div className="flex items-center gap-2.5 w-full lg:w-auto">
              <button
                type="button"
                onClick={() => void loadShareDir(activeShare.id, currentRelPath)}
                title="Refresh folder"
                aria-label="Refresh folder"
                className="min-h-[42px] min-w-[42px] flex items-center justify-center text-slate-300 bg-[#0D182E] border border-[#1E3054] hover:text-white rounded-lg transition-colors shrink-0"
              >
                <RefreshCw className={`w-4 h-4 ${loadingBrowse ? 'animate-spin' : ''}`} />
              </button>
              <div className="relative flex-1 sm:w-64 sm:flex-initial">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search this folder..."
                  aria-label="Search current host folder"
                  className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm bg-[#0D182E] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              {isHostClient && !activeShare.managedByAgent && (
                <button
                  type="button"
                  onClick={() => void handleUnlink(activeShare)}
                  title="Unlink folder from app (keeps original files intact)"
                  className="min-h-[42px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#0D182E] border border-[#1E3054] hover:text-red-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Unlink</span>
                </button>
              )}
            </div>
          </div>

          {/* Folder Contents Table */}
          <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden">
            {loadingBrowse ? (
              <div className="divide-y divide-[#1E3054]">
                {[1, 2, 3].map((row) => (
                  <div
                    key={row}
                    className="px-6 py-4 flex items-center justify-between gap-4 animate-pulse"
                  >
                    <div className="h-4 bg-[#11203D] rounded w-1/3" />
                    <div className="h-4 bg-[#11203D] rounded w-1/4" />
                  </div>
                ))}
              </div>
            ) : filteredFolders.length === 0 && filteredFiles.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <Folder className="w-9 h-9 text-slate-600 mx-auto mb-3" />
                <h3 className="text-sm font-semibold text-slate-100">
                  {search.trim() ? 'No matching items in this folder' : 'This folder is empty'}
                </h3>
                <p className="text-sm text-slate-400 mt-1">
                  {search.trim()
                    ? 'Try clearing the search box.'
                    : 'Files added to this folder on the host computer appear here automatically.'}
                </p>
              </div>
            ) : (
              <>
                {/* Mobile & Portrait Tablet Cards */}
                <div className="md:hidden divide-y divide-[#1E3054]">
                  {filteredFolders.map((folder) => (
                    <button
                      key={folder.relativePath}
                      type="button"
                      onClick={() =>
                        void loadShareDir(activeShare.id, folder.relativePath)
                      }
                      className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#11203D]/60 transition-colors min-h-[56px]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Folder className="w-4 h-4 text-blue-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-100 truncate">
                            {folder.name}
                          </div>
                          <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                            Folder · {formatRelativeTime(folder.modifiedAt)}
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}

                  {filteredFiles.map((file) => {
                    const previewable = isPreviewableFile(file.mimeType, file.extension);
                    return (
                      <div key={file.relativePath} className="p-4 space-y-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className="mt-0.5">{renderCategoryIcon(file.category)}</div>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-100 break-words">
                              {file.name}
                            </div>
                            <div className="text-xs text-slate-400 mt-1 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span>{categoryLabel(file.category)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono uppercase">{file.extension}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-slate-300">
                                {formatBytes(file.sizeBytes)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{formatRelativeTime(file.modifiedAt)}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {previewable && (
                            <button
                              type="button"
                              onClick={() => onPreviewHostFile(file, activeShare.label)}
                              className="flex-1 min-w-[90px] min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Preview</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onPrintHostFile(file)}
                            className="flex-1 min-w-[90px] min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>Print</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDownloadHostFile(file)}
                            className="flex-1 min-w-[110px] min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-200 bg-blue-950/70 border border-blue-800/60 hover:bg-blue-900/70 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table Layout */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#1E3054] bg-[#081020]/70 text-xs font-medium text-slate-400">
                        <th className="py-3 px-5">Name</th>
                        <th className="py-3 px-4">Type &amp; Size</th>
                        <th className="py-3 px-4">Modified</th>
                        <th className="py-3 px-5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E3054] text-sm">
                      {filteredFolders.map((folder) => (
                        <tr
                          key={folder.relativePath}
                          className="hover:bg-[#11203D]/60 transition-colors"
                        >
                          <td className="py-3 px-5 max-w-[340px]">
                            <button
                              type="button"
                              onClick={() =>
                                void loadShareDir(activeShare.id, folder.relativePath)
                              }
                              className="flex items-center gap-3 min-w-0 text-left hover:text-blue-300 transition-colors"
                            >
                              <Folder className="w-4 h-4 text-blue-400 shrink-0" />
                              <span className="font-medium text-slate-100 truncate">
                                {folder.name}
                              </span>
                            </button>
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-400 whitespace-nowrap">
                            Folder
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-400 tabular-nums whitespace-nowrap">
                            {formatRelativeTime(folder.modifiedAt)}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                void loadShareDir(activeShare.id, folder.relativePath)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                            >
                              <span>Open</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}

                      {filteredFiles.map((file) => {
                        const previewable = isPreviewableFile(file.mimeType, file.extension);
                        return (
                          <tr
                            key={file.relativePath}
                            className="hover:bg-[#11203D]/60 transition-colors"
                          >
                            <td className="py-3 px-5 max-w-[340px]">
                              <div className="flex items-center gap-3 min-w-0">
                                {renderCategoryIcon(file.category)}
                                <span className="font-medium text-slate-100 truncate">
                                  {file.name}
                                </span>
                              </div>
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-300 tabular-nums whitespace-nowrap">
                              <span>{categoryLabel(file.category)}</span>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono uppercase">{file.extension}</span>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono">{formatBytes(file.sizeBytes)}</span>
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-400 tabular-nums whitespace-nowrap">
                              {formatRelativeTime(file.modifiedAt)}
                            </td>
                            <td className="py-3 px-5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {previewable && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onPreviewHostFile(file, activeShare.label)
                                    }
                                    title="Preview file"
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>Preview</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onPrintHostFile(file)}
                                  title="Print over LAN"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>Print</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void onDownloadHostFile(file)}
                                  title="Stream directly from host disk"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-200 bg-blue-950/70 border border-blue-800/60 hover:bg-blue-900/70 rounded-md transition-colors whitespace-nowrap"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>Download</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Link Host Folder Modal (Path Input + In-App Host Directory Browser) */}
      {linkModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#020612]/80 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="link-host-folder-title"
        >
          <div className="w-full max-w-xl max-h-[90dvh] bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1E3054] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <FolderPlus className="w-5 h-5 text-blue-400 shrink-0" />
                <h3
                  id="link-host-folder-title"
                  className="text-sm sm:text-base font-semibold text-slate-50 truncate"
                >
                  Share Folder Location (Zero-Copy)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setLinkModalOpen(false)}
                aria-label="Close modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center -mr-1.5 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-[#11203D]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleLinkSubmit} className="p-4 sm:p-6 space-y-4 overflow-y-auto">
              <div>
                <label
                  htmlFor="share-target-computer"
                  className="block text-sm font-medium text-slate-300 mb-1.5"
                >
                  Target Computer
                </label>
                <select
                  id="share-target-computer"
                  value={targetAgentId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setTargetAgentId(nextId);
                    setFolderPathInput('');
                    setPickerData(null);
                    setPickerVisible(true);
                    void loadPickerDir(undefined, nextId);
                  }}
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">This Host PC ({hostHostname})</option>
                  {shareCapableAgents.map((agent) => (
                    <option key={agent.clientId} value={agent.clientId}>
                      Share PC: {agent.deviceName} ({agent.osLabel} · {agent.ipAddress})
                    </option>
                  ))}
                </select>
                {shareCapableAgents.length === 0 && (
                  <p className="text-xs text-slate-400 mt-1.5">
                    To also browse or share folders from another Windows, macOS, or Linux PC,
                    run <span className="font-mono text-slate-300">localbridge-print-agent.mjs</span>{' '}
                    on that PC (optionally with <span className="font-mono text-slate-300">--share &quot;D:\Folder&quot;</span>).
                  </p>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="host-folder-path"
                    className="block text-sm font-medium text-slate-300"
                  >
                    Folder Path
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !pickerVisible;
                      setPickerVisible(next);
                      if (next && !pickerData) void loadPickerDir(folderPathInput || undefined);
                    }}
                    className="text-xs font-medium text-blue-400 hover:text-blue-300 py-1"
                  >
                    {pickerVisible ? 'Hide Browser' : 'Browse Disk'}
                  </button>
                </div>
                <input
                  id="host-folder-path"
                  type="text"
                  value={folderPathInput}
                  onChange={(e) => setFolderPathInput(e.target.value)}
                  placeholder="/home/user/Downloads or D:\Media"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {pickerVisible && (
                <div className="border border-[#1E3054] bg-[#081020] rounded-lg overflow-hidden">
                  <div className="px-3 py-2 border-b border-[#1E3054] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void loadPickerDir(pickerData?.homePath)}
                        title="Home Folder"
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded"
                      >
                        <Home className="w-3 h-3" />
                        <span>Home</span>
                      </button>
                      {pickerData?.parentPath && (
                        <button
                          type="button"
                          onClick={() => void loadPickerDir(pickerData.parentPath!)}
                          className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded"
                        >
                          <ArrowLeft className="w-3 h-3" />
                          <span>Up</span>
                        </button>
                      )}
                      {pickerData?.roots.map((root) => (
                        <button
                          key={root}
                          type="button"
                          onClick={() => void loadPickerDir(root)}
                          className="min-h-[34px] px-2.5 py-1 text-xs font-mono text-slate-300 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded"
                        >
                          {root}
                        </button>
                      ))}
                    </div>
                    <span className="text-xs font-mono text-slate-400 truncate max-w-full sm:max-w-[220px]">
                      {pickerData?.currentPath || ''}
                    </span>
                  </div>

                  <div className="max-h-48 overflow-y-auto divide-y divide-[#1E3054]/70">
                    {loadingPicker ? (
                      <div className="px-4 py-6 text-xs text-slate-400 text-center">
                        Reading directories...
                      </div>
                    ) : !pickerData || pickerData.directories.length === 0 ? (
                      <div className="px-4 py-6 text-xs text-slate-400 text-center">
                        No subfolders inside this directory. Click &quot;Link This Folder&quot;
                        below to share its files.
                      </div>
                    ) : (
                      pickerData.directories.map((dir) => (
                        <button
                          key={dir.fullPath}
                          type="button"
                          onClick={() => void loadPickerDir(dir.fullPath)}
                          className="w-full min-h-[42px] px-3.5 py-2 flex items-center justify-between gap-2 text-left text-xs text-slate-200 hover:bg-[#11203D] transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Folder className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                            <span className="truncate">{dir.name}</span>
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="host-folder-label"
                  className="block text-sm font-medium text-slate-300 mb-1.5"
                >
                  Display Name (optional)
                </label>
                <input
                  id="host-folder-label"
                  type="text"
                  value={labelInput}
                  onChange={(e) => setLabelInput(e.target.value)}
                  placeholder="Defaults to folder name"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {pickerError && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
                >
                  {pickerError}
                </div>
              )}

              <div className="pt-2 border-t border-[#1E3054] flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setLinkModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-300 hover:text-white rounded-lg hover:bg-[#11203D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={linking || !folderPathInput.trim()}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <FolderPlus className="w-4 h-4" />
                  <span>{linking ? 'Linking...' : 'Link This Folder'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
