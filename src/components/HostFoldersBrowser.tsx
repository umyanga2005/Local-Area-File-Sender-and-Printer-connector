import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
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
  GripVertical,
  HardDrive,
  Home,
  LayoutGrid,
  List,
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
import { ImageLightboxModal } from './ImageLightboxModal.tsx';
import { GridImageThumbnail, ListImageThumbnail } from './QueuedThumbnails.tsx';

type FolderFilterTab = 'all' | 'image' | 'document' | 'media' | 'archive' | 'other';

const FOLDER_FILTER_TABS: Array<{ id: FolderFilterTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'document', label: 'Documents' },
  { id: 'media', label: 'Media' },
  { id: 'archive', label: 'Archives' },
  { id: 'other', label: 'Other' },
];

interface HostFoldersBrowserProps {
  hostShares: HostShare[];
  devices?: ConnectedDevice[];
  hostHostname: string;
  isHostClient: boolean;
  getAuthHeaders?: () => Record<string, string>;
  onDownloadAgent?: () => Promise<void>;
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
  onDownloadHostFilesZip: (
    shareId: string,
    paths: string[],
    shareLabel?: string
  ) => Promise<void>;
  onPreviewHostFile: (file: HostFileEntry, shareLabel: string) => void;
  onPrintHostFile: (file: HostFileEntry) => void;
}

const VIEW_MODE_STORAGE_KEY = 'localbridge_host_view_mode';

function readInitialViewMode(): 'grid' | 'list' {
  if (typeof window === 'undefined') return 'grid';
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return saved === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function isImageFile(file: HostFileEntry): boolean {
  return (
    file.category === 'image' ||
    (file.mimeType || '').toLowerCase().startsWith('image/')
  );
}

function buildHostMediaUrl(file: HostFileEntry, inline = false): string {
  const params = new URLSearchParams({ path: file.relativePath });
  if (inline) params.set('inline', '1');
  if (file.mediaToken) params.set('mt', file.mediaToken);
  return `/api/host-shares/${encodeURIComponent(file.shareId)}/download?${params.toString()}`;
}

function renderCategoryIcon(category: FileCategory, sizeClass = 'w-4 h-4') {
  switch (category) {
    case 'image':
      return <FileImage className={`${sizeClass} text-blue-400 shrink-0`} />;
    case 'document':
      return <FileText className={`${sizeClass} text-slate-300 shrink-0`} />;
    case 'archive':
      return <FileArchive className={`${sizeClass} text-amber-400 shrink-0`} />;
    case 'media':
      return <Film className={`${sizeClass} text-cyan-400 shrink-0`} />;
    case 'executable':
      return <FileCode2 className={`${sizeClass} text-emerald-400 shrink-0`} />;
    default:
      return <FileIcon className={`${sizeClass} text-slate-400 shrink-0`} />;
  }
}

export function HostFoldersBrowser({
  hostShares,
  devices = [],
  hostHostname,
  isHostClient,
  getAuthHeaders,
  onDownloadAgent,
  onBrowseHostFilesystem,
  onLinkHostShare,
  onUnlinkHostShare,
  onBrowseHostShare,
  onDownloadHostFile,
  onDownloadHostFilesZip,
  onPreviewHostFile,
  onPrintHostFile,
}: HostFoldersBrowserProps) {
  const [selectedShareId, setSelectedShareId] = useState<string | null>(null);
  const [currentRelPath, setCurrentRelPath] = useState<string>('');
  const [browseData, setBrowseData] = useState<HostShareBrowseResult | null>(null);
  const [loadingBrowse, setLoadingBrowse] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<FolderFilterTab>('all');
  const [actionError, setActionError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(readInitialViewMode);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [zippingDownload, setZippingDownload] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number>(-1);
  const [downloadingAgent, setDownloadingAgent] = useState(false);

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

  const updateViewMode = useCallback((mode: 'grid' | 'list') => {
    setViewMode(mode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }, []);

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
      setSelectedPaths(new Set());
      setLightboxIndex(-1);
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
      setSelectedPaths(new Set());
      setLightboxIndex(-1);
    }
  }, [hostShares, selectedShareId]);

  const openShare = (shareId: string) => {
    setSelectedShareId(shareId);
    setSearch('');
    setCategoryFilter('all');
    setSelectedPaths(new Set());
    setLightboxIndex(-1);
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
        setSelectedPaths(new Set());
        setLightboxIndex(-1);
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

  const activeAgentDevice = useMemo(() => {
    if (!activeShare || activeShare.sourceKind !== 'remote-agent') return null;
    const byId = activeShare.agentClientId
      ? devices.find((d) => d.clientId === activeShare.agentClientId)
      : undefined;
    if (byId) return byId;
    const targetMachine = (activeShare.machineName || activeShare.addedByDevice || '')
      .trim()
      .toLowerCase();
    return targetMachine
      ? devices.find(
          (d) =>
            d.kind === 'print-bridge' &&
            d.deviceName.trim().toLowerCase() === targetMachine
        ) || null
      : null;
  }, [activeShare, devices]);

  const activeAgentOutdated = Boolean(
    activeShare?.sourceKind === 'remote-agent' &&
      (activeShare.outdatedAgent || activeAgentDevice?.outdatedAgent)
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<FolderFilterTab, number> = {
      all: 0,
      image: 0,
      document: 0,
      media: 0,
      archive: 0,
      other: 0,
    };
    if (!browseData) return counts;
    for (const f of browseData.files) {
      counts.all += 1;
      if (isImageFile(f)) counts.image += 1;
      else if (f.category === 'document') counts.document += 1;
      else if (f.category === 'media') counts.media += 1;
      else if (f.category === 'archive') counts.archive += 1;
      else counts.other += 1;
    }
    return counts;
  }, [browseData]);

  const filteredFolders = useMemo(() => {
    if (!browseData) return [];
    const q = search.trim().toLowerCase();
    if (!q) return browseData.folders;
    return browseData.folders.filter((f) => f.name.toLowerCase().includes(q));
  }, [browseData, search]);

  const filteredFiles = useMemo(() => {
    if (!browseData) return [];
    const q = search.trim().toLowerCase();
    return browseData.files.filter((f) => {
      if (categoryFilter === 'image' && !isImageFile(f)) return false;
      if (categoryFilter === 'document' && f.category !== 'document') return false;
      if (categoryFilter === 'media' && f.category !== 'media') return false;
      if (categoryFilter === 'archive' && f.category !== 'archive') return false;
      if (
        categoryFilter === 'other' &&
        (isImageFile(f) ||
          f.category === 'document' ||
          f.category === 'media' ||
          f.category === 'archive')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.extension.toLowerCase().includes(q)
      );
    });
  }, [browseData, categoryFilter, search]);

  const imageFiles = useMemo(
    () => filteredFiles.filter(isImageFile),
    [filteredFiles]
  );

  const selectedFilesList = useMemo(() => {
    if (!browseData || selectedPaths.size === 0) return [];
    return browseData.files.filter((f) => selectedPaths.has(f.relativePath));
  }, [browseData, selectedPaths]);

  const selectedTotalBytes = useMemo(
    () => selectedFilesList.reduce((sum, f) => sum + f.sizeBytes, 0),
    [selectedFilesList]
  );

  const toggleFileSelection = useCallback((relativePath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relativePath)) {
        next.delete(relativePath);
      } else {
        next.add(relativePath);
      }
      return next;
    });
  }, []);

  const selectAllFiltered = useCallback(() => {
    setSelectedPaths(new Set(filteredFiles.map((f) => f.relativePath)));
  }, [filteredFiles]);

  const clearSelection = useCallback(() => {
    setSelectedPaths(new Set());
  }, []);

  const handleBulkDownload = async () => {
    if (!activeShare || selectedFilesList.length === 0) return;
    setActionError(null);
    if (selectedFilesList.length === 1) {
      try {
        await onDownloadHostFile(selectedFilesList[0]);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Download failed.');
      }
      return;
    }
    setZippingDownload(true);
    try {
      await onDownloadHostFilesZip(
        activeShare.id,
        selectedFilesList.map((f) => f.relativePath),
        activeShare.label
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to build ZIP archive.'
      );
    } finally {
      setZippingDownload(false);
    }
  };

  const openFileItem = (file: HostFileEntry) => {
    if (!activeShare) return;
    if (isImageFile(file)) {
      const idx = imageFiles.findIndex(
        (img) => img.relativePath === file.relativePath
      );
      if (idx >= 0) {
        setLightboxIndex(idx);
        return;
      }
    }
    if (isPreviewableFile(file.mimeType, file.extension)) {
      onPreviewHostFile(file, activeShare.label);
    } else {
      void onDownloadHostFile(file);
    }
  };

  const handleFileDragStart = useCallback(
    (e: React.DragEvent, file: HostFileEntry) => {
      if (
        activeShare?.sourceKind !== 'remote-agent' &&
        window.localbridgeDesktop?.startNativeFileDragSync?.({
          shareId: file.shareId,
          relativePath: file.relativePath,
        })
      ) {
        e.preventDefault();
        return;
      }

      if (!e.dataTransfer) return;
      const absUrl = new URL(
        buildHostMediaUrl(file, false),
        window.location.origin
      ).toString();
      const safeName = file.name.replace(/[:/\\]/g, '_');
      const mime = file.mimeType || 'application/octet-stream';

      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('application/x-localbridge-file', '1');
      e.dataTransfer.setData('DownloadURL', `${mime}:${safeName}:${absUrl}`);
      e.dataTransfer.setData('text/uri-list', absUrl);
      e.dataTransfer.setData('text/plain', absUrl);
    },
    [activeShare]
  );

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
              Browse, preview images inline, drag files to desktop or windows, download ZIP bundles, and direct-print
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
                  ? `Link a folder from ${hostHostname} (such as Downloads, Photos, ISOs, or Media) to browse thumbnails and stream files directly to every device on your network.`
                  : `Folders shared from ${hostHostname} will appear here for read-only browsing, inline image viewing, downloading, and printing.`}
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
                        {share.managedByAgent && <span> · Bridge --share</span>}
                        {share.exists === false && (
                          <span className="text-amber-400">
                            {' '}
                            ·{' '}
                            {share.sourceKind === 'remote-agent'
                              ? 'Share PC offline'
                              : 'Folder unavailable'}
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
          {/* Breadcrumb, Grid/List Toggle & Search Toolbar */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 sm:gap-4">
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <button
                type="button"
                onClick={() => {
                  setSelectedShareId(null);
                  setBrowseData(null);
                  setCurrentRelPath('');
                  setSearch('');
                  setSelectedPaths(new Set());
                  setLightboxIndex(-1);
                }}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-[#0D182E] border border-[#1E3054] hover:text-white rounded-lg transition-colors whitespace-nowrap"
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
                    className={`min-h-[38px] px-2.5 py-1 text-xs rounded-lg transition-colors truncate max-w-[160px] sm:max-w-[200px] ${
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

            <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
              {/* Grid / List View Segmented Toggle */}
              <div
                role="group"
                aria-label="Folder view layout"
                className="inline-flex items-center p-1 bg-[#0D182E] border border-[#1E3054] rounded-lg shrink-0"
              >
                <button
                  type="button"
                  onClick={() => updateViewMode('grid')}
                  aria-pressed={viewMode === 'grid'}
                  title="Grid view with large image thumbnails"
                  className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewMode === 'grid'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Grid</span>
                </button>
                <button
                  type="button"
                  onClick={() => updateViewMode('list')}
                  aria-pressed={viewMode === 'list'}
                  title="Compact list view"
                  className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewMode === 'list'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>List</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => void loadShareDir(activeShare.id, currentRelPath)}
                title="Refresh folder"
                aria-label="Refresh folder"
                className="min-h-[42px] min-w-[42px] flex items-center justify-center text-slate-300 bg-[#0D182E] border border-[#1E3054] hover:text-white rounded-lg transition-colors shrink-0"
              >
                <RefreshCw className={`w-4 h-4 ${loadingBrowse ? 'animate-spin' : ''}`} />
              </button>

              <div className="relative flex-1 sm:w-60 sm:flex-initial">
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

          {/* Outdated Share PC Agent Alert */}
          {activeAgentOutdated && (
            <div
              role="status"
              className="rounded-xl border border-amber-800/70 bg-amber-950/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0 text-xs sm:text-sm text-amber-100">
                  <span className="font-semibold">
                    {activeShare.machineName || 'Share PC'} is running an older Print Bridge script.
                  </span>{' '}
                  <span className="text-amber-200/80">
                    Update <span className="font-mono">localbridge-print-agent.mjs</span> on that PC to enable WebSocket fallback streaming for inline image thumbnails.
                  </span>
                </div>
              </div>
              {onDownloadAgent && (
                <button
                  type="button"
                  disabled={downloadingAgent}
                  onClick={async () => {
                    setDownloadingAgent(true);
                    try {
                      await onDownloadAgent();
                    } finally {
                      setDownloadingAgent(false);
                    }
                  }}
                  className="min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-100 bg-amber-900/60 border border-amber-700/70 hover:bg-amber-800/70 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{downloadingAgent ? 'Downloading...' : 'Download Updated Script'}</span>
                </button>
              )}
            </div>
          )}

          {/* Type Filter Tabs */}
          {browseData && browseData.files.length > 0 && (
            <div className="flex items-center gap-1 p-1 bg-[#0D182E] border border-[#1E3054] rounded-lg overflow-x-auto">
              {FOLDER_FILTER_TABS.map((tab) => {
                const count = categoryCounts[tab.id];
                const active = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setCategoryFilter(tab.id);
                      setLightboxIndex(-1);
                    }}
                    className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#172A4F] text-slate-50'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`font-mono tabular-nums text-[11px] ${
                        active ? 'text-blue-300' : 'text-slate-500'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Multi-Select & Drag Hint Row */}
          {selectedPaths.size > 0 ? (
            <div className="rounded-xl border border-blue-500/60 bg-[#0D182E] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs sm:text-sm text-slate-200 tabular-nums">
                <span className="font-semibold text-blue-300">
                  {selectedPaths.size} selected
                </span>
                <span aria-hidden="true"> · </span>
                <span className="font-mono text-slate-300">
                  {formatBytes(selectedTotalBytes)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedPaths.size < filteredFiles.length && (
                  <button
                    type="button"
                    onClick={selectAllFiltered}
                    className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                  >
                    Select All ({filteredFiles.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearSelection}
                  className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white rounded-lg hover:bg-[#11203D] transition-colors whitespace-nowrap"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={zippingDownload}
                  onClick={() => void handleBulkDownload()}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {zippingDownload
                      ? 'Building ZIP...'
                      : selectedFilesList.length === 1
                        ? 'Download File'
                        : `Download ZIP (${selectedFilesList.length})`}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            filteredFiles.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 px-0.5 tabular-nums">
                <span>
                  {filteredFolders.length > 0 &&
                    `${filteredFolders.length} folder${filteredFolders.length === 1 ? '' : 's'} · `}
                  {filteredFiles.length} file{filteredFiles.length === 1 ? '' : 's'}
                  {imageFiles.length > 0 && ` · ${imageFiles.length} image${imageFiles.length === 1 ? '' : 's'}`}
                </span>
                <span className="hidden md:inline text-slate-400">
                  Drag any file out to Desktop, folder, or another window · Select multiple for ZIP
                </span>
              </div>
            )
          )}

          {/* Folder Contents: Loading / Empty / Grid View / List View */}
          {loadingBrowse ? (
            viewMode === 'grid' ? (
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((tile) => (
                  <div
                    key={tile}
                    className="rounded-xl border border-[#1E3054] bg-[#0D182E] overflow-hidden animate-pulse"
                  >
                    <div className="aspect-[4/3] bg-[#11203D]" />
                    <div className="p-3 space-y-2">
                      <div className="h-3.5 bg-[#11203D] rounded w-3/4" />
                      <div className="h-3 bg-[#11203D] rounded w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl divide-y divide-[#1E3054]">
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
            )
          ) : filteredFolders.length === 0 && filteredFiles.length === 0 ? (
            <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl px-6 py-12 text-center">
              <Folder className="w-9 h-9 text-slate-600 mx-auto mb-3" />
              <h3 className="text-sm font-semibold text-slate-100">
                {search.trim() || categoryFilter !== 'all'
                  ? 'No matching items in this folder'
                  : 'This folder is empty'}
              </h3>
              <p className="text-sm text-slate-400 mt-1">
                {search.trim() || categoryFilter !== 'all'
                  ? 'Try clearing the search box or switching to All.'
                  : 'Files added to this folder on the source computer appear here automatically.'}
              </p>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="space-y-4">
              {/* Subfolders Grid */}
              {filteredFolders.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {filteredFolders.map((folder) => (
                    <button
                      key={folder.relativePath}
                      type="button"
                      onClick={() => void loadShareDir(activeShare.id, folder.relativePath)}
                      className="min-h-[60px] px-4 py-3 rounded-xl border border-[#1E3054] bg-[#0D182E] hover:bg-[#11203D] hover:border-blue-500/60 flex items-center justify-between gap-3 text-left transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Folder className="w-5 h-5 text-blue-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-100 truncate">
                            {folder.name}
                          </div>
                          <div className="text-xs text-slate-400 tabular-nums mt-0.5">
                            Folder · {formatRelativeTime(folder.modifiedAt)}
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                    </button>
                  ))}
                </div>
              )}

              {/* Files Grid with Large Inline Image Thumbnails & Drag-Out */}
              {filteredFiles.length > 0 && (
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
                  {filteredFiles.map((file) => {
                    const isImg = isImageFile(file);
                    const previewable = isPreviewableFile(file.mimeType, file.extension);
                    const isSelected = selectedPaths.has(file.relativePath);
                    const inlineUrl = buildHostMediaUrl(file, true);

                    return (
                      <div
                        key={file.relativePath}
                        draggable
                        onDragStart={(e) => handleFileDragStart(e, file)}
                        className={`group rounded-xl border overflow-hidden flex flex-col transition-colors ${
                          isSelected
                            ? 'bg-[#11203D] border-blue-500'
                            : 'bg-[#0D182E] border-[#1E3054] hover:border-blue-500/50'
                        }`}
                      >
                        {/* Large Thumbnail / Visual Surface */}
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => openFileItem(file)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openFileItem(file);
                            }
                          }}
                          title={
                            isImg
                              ? `Click to view ${file.name} full screen, or drag out to folder`
                              : previewable
                                ? `Click to preview ${file.name}, or drag out to folder`
                                : `Click to download ${file.name}, or drag out to folder`
                          }
                          className="relative aspect-[4/3] w-full bg-[#081020] border-b border-[#1E3054] cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-500"
                        >
                          {isImg ? (
                            <GridImageThumbnail
                              src={inlineUrl}
                              alt={file.name}
                              extension={file.extension}
                              getAuthHeaders={getAuthHeaders}
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-3">
                              {renderCategoryIcon(file.category, 'w-10 h-10')}
                              <span className="text-xs font-mono uppercase tracking-wider text-slate-400">
                                {file.extension}
                              </span>
                            </div>
                          )}

                          {/* Multi-Select Checkbox Overlay (Top-Left) */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFileSelection(file.relativePath);
                            }}
                            aria-label={
                              isSelected
                                ? `Deselect ${file.name}`
                                : `Select ${file.name}`
                            }
                            aria-pressed={isSelected}
                            className="absolute top-1.5 left-1.5 z-10 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg focus:outline-none"
                          >
                            <span
                              className={`w-5 h-5 rounded border flex items-center justify-center transition-colors ${
                                isSelected
                                  ? 'bg-blue-600 border-blue-400 text-white'
                                  : 'bg-[#060B18]/80 border-slate-500/80 text-transparent group-hover:border-slate-300'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                            </span>
                          </button>

                          {/* Subtle Drag Grip Cue (Top-Right, Desktop Hover) */}
                          <span
                            aria-hidden="true"
                            title="Drag file to folder or window"
                            className="hidden md:flex absolute top-2.5 right-2.5 z-10 w-6 h-6 items-center justify-center rounded bg-[#060B18]/75 text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </span>
                        </div>

                        {/* Metadata & Actions */}
                        <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                          <div className="min-w-0">
                            <div
                              onClick={() => openFileItem(file)}
                              className="text-xs sm:text-sm font-medium text-slate-100 line-clamp-2 break-words cursor-pointer hover:text-blue-300 transition-colors"
                              title={file.name}
                            >
                              {file.name}
                            </div>
                            <div className="text-[11px] sm:text-xs text-slate-400 mt-1 tabular-nums truncate">
                              <span className="font-mono uppercase">{file.extension}</span>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono text-slate-300">
                                {formatBytes(file.sizeBytes)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 pt-0.5">
                            {!isImg && previewable && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPreviewHostFile(file, activeShare.label);
                                }}
                                title="Preview file"
                                aria-label={`Preview ${file.name}`}
                                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center px-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors shrink-0"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onPrintHostFile(file);
                              }}
                              title="Print over LAN"
                              className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                            >
                              <Printer className="w-3.5 h-3.5 shrink-0" />
                              <span className="hidden sm:inline">Print</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onDownloadHostFile(file);
                              }}
                              title="Download file"
                              className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 px-2 py-1.5 text-xs font-medium text-blue-200 bg-blue-950/70 border border-blue-800/60 hover:bg-blue-900/70 rounded-lg transition-colors whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5 shrink-0" />
                              <span className="hidden sm:inline">Save</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* List View (Mobile Cards + Desktop Table) */
            <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden">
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
                  const isImg = isImageFile(file);
                  const isSelected = selectedPaths.has(file.relativePath);
                  return (
                    <div
                      key={file.relativePath}
                      draggable
                      onDragStart={(e) => handleFileDragStart(e, file)}
                      className={`p-4 space-y-3 ${isSelected ? 'bg-[#11203D]/70' : ''}`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => toggleFileSelection(file.relativePath)}
                          aria-label={
                            isSelected ? `Deselect ${file.name}` : `Select ${file.name}`
                          }
                          className="min-h-[36px] min-w-[36px] -ml-1.5 flex items-center justify-center shrink-0"
                        >
                          <span
                            className={`w-5 h-5 rounded border flex items-center justify-center ${
                              isSelected
                                ? 'bg-blue-600 border-blue-400 text-white'
                                : 'bg-[#081020] border-slate-600 text-transparent'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                          </span>
                        </button>
                        {isImg ? (
                          <button
                            type="button"
                            onClick={() => openFileItem(file)}
                            className="shrink-0"
                          >
                            <ListImageThumbnail
                              src={buildHostMediaUrl(file, true)}
                              alt={file.name}
                              getAuthHeaders={getAuthHeaders}
                            />
                          </button>
                        ) : (
                          <div className="mt-0.5">{renderCategoryIcon(file.category)}</div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div
                            onClick={() => openFileItem(file)}
                            className="text-sm font-medium text-slate-100 break-words cursor-pointer"
                          >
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
                            onClick={() => openFileItem(file)}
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
                      <th className="py-3 pl-4 pr-2 w-10">
                        {filteredFiles.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              selectedPaths.size === filteredFiles.length
                                ? clearSelection()
                                : selectAllFiltered()
                            }
                            aria-label="Toggle select all files"
                            className="w-5 h-5 rounded border border-slate-600 bg-[#081020] flex items-center justify-center text-white"
                          >
                            {selectedPaths.size === filteredFiles.length &&
                              filteredFiles.length > 0 && (
                                <Check className="w-3.5 h-3.5 text-blue-400 stroke-[2.5]" />
                              )}
                          </button>
                        )}
                      </th>
                      <th className="py-3 px-4">Name</th>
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
                        <td className="py-3 pl-4 pr-2" />
                        <td className="py-3 px-4 max-w-[340px]">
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
                      const isImg = isImageFile(file);
                      const isSelected = selectedPaths.has(file.relativePath);
                      return (
                        <tr
                          key={file.relativePath}
                          draggable
                          onDragStart={(e) => handleFileDragStart(e, file)}
                          className={`transition-colors ${
                            isSelected
                              ? 'bg-[#11203D]/80'
                              : 'hover:bg-[#11203D]/60'
                          }`}
                        >
                          <td className="py-3 pl-4 pr-2">
                            <button
                              type="button"
                              onClick={() => toggleFileSelection(file.relativePath)}
                              aria-label={
                                isSelected
                                  ? `Deselect ${file.name}`
                                  : `Select ${file.name}`
                              }
                              className={`w-5 h-5 rounded border flex items-center justify-center transition-colors ${
                                isSelected
                                  ? 'bg-blue-600 border-blue-400 text-white'
                                  : 'bg-[#081020] border-slate-600 text-transparent hover:border-slate-400'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                            </button>
                          </td>
                          <td className="py-3 px-4 max-w-[340px]">
                            <button
                              type="button"
                              onClick={() => openFileItem(file)}
                              className="flex items-center gap-3 min-w-0 text-left hover:text-blue-300 transition-colors"
                            >
                              {isImg ? (
                                <ListImageThumbnail
                                  src={buildHostMediaUrl(file, true)}
                                  alt={file.name}
                                  getAuthHeaders={getAuthHeaders}
                                />
                              ) : (
                                renderCategoryIcon(file.category)
                              )}
                              <span className="font-medium text-slate-100 truncate">
                                {file.name}
                              </span>
                            </button>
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
                                  onClick={() => openFileItem(file)}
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
            </div>
          )}
        </div>
      )}

      {/* Full-Screen Image Lightbox */}
      {activeShare && (
        <ImageLightboxModal
          images={imageFiles}
          currentIndex={lightboxIndex}
          shareLabel={activeShare.label}
          getImageUrl={buildHostMediaUrl}
          getAuthHeaders={getAuthHeaders}
          onDragStartFile={handleFileDragStart}
          onClose={() => setLightboxIndex(-1)}
          onChangeIndex={setLightboxIndex}
          onPrint={onPrintHostFile}
          onDownload={onDownloadHostFile}
        />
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
