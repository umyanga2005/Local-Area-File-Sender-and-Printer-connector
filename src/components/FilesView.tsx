import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Eye,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Film,
  HardDrive,
  Pause,
  Play,
  Printer,
  Search,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  ConnectedDevice,
  FileCategory,
  HostFileEntry,
  HostFsPickerResult,
  HostShare,
  HostShareBrowseResult,
  SharedFile,
} from '../types.ts';
import type { UploadTask } from '../hooks/useLanWorkspace.ts';
import {
  categoryLabel,
  formatBytes,
  formatRelativeTime,
  isPreviewableFile,
} from '../utils/format.ts';
import { HostFoldersBrowser } from './HostFoldersBrowser.tsx';

interface FilesViewProps {
  files: SharedFile[];
  hostShares: HostShare[];
  devices?: ConnectedDevice[];
  hostHostname: string;
  isHostClient: boolean;
  uploads: UploadTask[];
  maxFileSizeMb: number;
  loading: boolean;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onPauseUpload: (taskId: string) => void;
  onResumeUpload: (taskId: string) => void;
  onCancelUpload: (taskId: string) => Promise<void>;
  onDownloadFile: (file: SharedFile) => Promise<void>;
  onDeleteFile: (fileId: string) => Promise<void>;
  onPreviewFile: (file: SharedFile) => void;
  onPrintFile: (file: SharedFile) => void;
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

const CATEGORY_TABS: Array<{ id: 'all' | FileCategory; label: string }> = [
  { id: 'all', label: 'All Files' },
  { id: 'document', label: 'Documents' },
  { id: 'image', label: 'Images' },
  { id: 'archive', label: 'Archives' },
  { id: 'media', label: 'Media' },
  { id: 'executable', label: 'Installers' },
  { id: 'other', label: 'Other' },
];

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

export function FilesView({
  files,
  hostShares,
  devices = [],
  hostHostname,
  isHostClient,
  uploads,
  maxFileSizeMb,
  loading,
  onUploadFiles,
  onPauseUpload,
  onResumeUpload,
  onCancelUpload,
  onDownloadFile,
  onDeleteFile,
  onPreviewFile,
  onPrintFile,
  onBrowseHostFilesystem,
  onLinkHostShare,
  onUnlinkHostShare,
  onBrowseHostShare,
  onDownloadHostFile,
  onDownloadHostFilesZip,
  onPreviewHostFile,
  onPrintHostFile,
}: FilesViewProps) {
  const [sourceMode, setSourceMode] = useState<'vault' | 'host-folders'>('vault');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FileCategory>('all');
  const [isDragging, setIsDragging] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return files.filter((f) => {
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        f.originalName.toLowerCase().includes(q) ||
        f.uploadedByDevice.toLowerCase().includes(q) ||
        f.extension.toLowerCase().includes(q)
      );
    });
  }, [files, search, categoryFilter]);

  const totalStorageBytes = useMemo(
    () => files.reduce((sum, f) => sum + f.sizeBytes, 0),
    [files]
  );

  const maxLimitLabel =
    maxFileSizeMb >= 1024
      ? `${(maxFileSizeMb / 1024).toFixed(maxFileSizeMb % 1024 === 0 ? 0 : 1)} GB`
      : `${maxFileSizeMb} MB`;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void onUploadFiles(e.dataTransfer.files);
    }
  };

  const handleDelete = async (fileId: string) => {
    setActionError(null);
    try {
      await onDeleteFile(fileId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete file.');
    }
  };

  const handleDownload = async (file: SharedFile) => {
    setActionError(null);
    try {
      await onDownloadFile(file);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Mode Switcher: Uploaded Vault vs Zero-Copy Host Folders */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex w-full sm:w-auto items-center gap-1 p-1 bg-[#0D182E] border border-[#1E3054] rounded-lg">
          <button
            type="button"
            onClick={() => setSourceMode('vault')}
            className={`flex-1 sm:flex-initial min-h-[40px] inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'vault'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <UploadCloud className="w-3.5 h-3.5 shrink-0" />
            <span>Uploaded Vault</span>
            <span className="font-mono tabular-nums opacity-80">{files.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('host-folders')}
            className={`flex-1 sm:flex-initial min-h-[40px] inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'host-folders'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Shared Disk Folders</span>
            <span className="sm:hidden">Disk Folders</span>
            <span className="font-mono tabular-nums opacity-80">{hostShares.length}</span>
          </button>
        </div>

        <span className="text-xs text-slate-400">
          {sourceMode === 'vault'
            ? 'Files uploaded from LAN devices live in data/vault/'
            : 'Read-only stream directly from Host PC & Share PC folders'}
        </span>
      </div>

      {sourceMode === 'host-folders' ? (
        <HostFoldersBrowser
          hostShares={hostShares}
          devices={devices}
          hostHostname={hostHostname}
          isHostClient={isHostClient}
          onBrowseHostFilesystem={onBrowseHostFilesystem}
          onLinkHostShare={onLinkHostShare}
          onUnlinkHostShare={onUnlinkHostShare}
          onBrowseHostShare={onBrowseHostShare}
          onDownloadHostFile={onDownloadHostFile}
          onDownloadHostFilesZip={onDownloadHostFilesZip}
          onPreviewHostFile={onPreviewHostFile}
          onPrintHostFile={onPrintHostFile}
        />
      ) : (
        <>
          {/* Drag and Drop Upload Surface */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setIsDragging(false);
        }}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed transition-colors p-4 sm:p-6 lg:p-8 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 ${
          isDragging
            ? 'border-blue-500 bg-blue-950/40'
            : 'border-[#253B66] bg-[#0D182E] hover:border-blue-500/60'
        }`}
      >
        <div className="flex items-start gap-3 sm:gap-4">
          <div
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-lg flex items-center justify-center shrink-0 border ${
              isDragging
                ? 'bg-blue-600 text-white border-blue-500'
                : 'bg-[#11203D] text-blue-400 border-[#1E3054]'
            }`}
          >
            <UploadCloud className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-slate-50">
              Drop any file here to share across the LAN
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 mt-1 tabular-nums">
              Resumable 16 MB chunked transfers for all formats
              <span aria-hidden="true"> · </span>
              Up to {maxLimitLabel} per file
              <span aria-hidden="true"> · </span>
              Instant sync to all connected machines
            </p>
          </div>
        </div>

        <div className="shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void onUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <UploadCloud className="w-4 h-4" />
            <span>Select Files</span>
          </button>
        </div>
      </div>

      {/* Active Resumable Chunked Upload Progress */}
      {uploads.length > 0 && (
        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl divide-y divide-[#1E3054]">
          {uploads.map((task) => (
            <div key={task.id} className="px-4 sm:px-5 py-3.5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-medium text-slate-100 truncate">
                      {task.label}
                    </span>
                    {task.resumed && task.status === 'uploading' && (
                      <span className="text-xs text-blue-400 whitespace-nowrap">
                        · Resumed
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-300 shrink-0">
                    {task.status === 'error' ? (
                      <span className="text-red-400">{task.error}</span>
                    ) : task.status === 'completed' ? (
                      <span className="text-emerald-400">
                        {formatBytes(task.totalBytes)} · Synced to LAN
                      </span>
                    ) : task.status === 'paused' ? (
                      <span className="text-amber-400">
                        Paused · {formatBytes(task.uploadedBytes)} /{' '}
                        {formatBytes(task.totalBytes)} ({task.progress}%)
                      </span>
                    ) : (
                      <span>
                        {formatBytes(task.uploadedBytes)} / {formatBytes(task.totalBytes)}
                        {task.speedBps > 0 ? ` · ${formatBytes(task.speedBps)}/s` : ''}
                        {` · ${task.progress}%`}
                      </span>
                    )}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[#081020] rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      task.status === 'error'
                        ? 'bg-red-500'
                        : task.status === 'completed'
                          ? 'bg-emerald-500'
                          : task.status === 'paused'
                            ? 'bg-amber-500'
                            : 'bg-blue-500'
                    }`}
                    style={{ width: `${task.status === 'error' ? 100 : task.progress}%` }}
                  />
                </div>
              </div>

              {(task.status === 'uploading' || task.status === 'paused' || task.status === 'error') && (
                <div className="flex items-center justify-end gap-2 shrink-0">
                  {task.status === 'uploading' ? (
                    <button
                      type="button"
                      onClick={() => onPauseUpload(task.id)}
                      title="Pause transfer"
                      className="min-h-[40px] sm:min-h-[34px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onResumeUpload(task.id)}
                      title="Resume transfer"
                      className="min-h-[40px] sm:min-h-[34px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-950/60 border border-blue-800/70 hover:bg-blue-900/60 rounded-md whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Resume</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onCancelUpload(task.id)}
                    aria-label={`Cancel ${task.label}`}
                    title="Cancel transfer"
                    className="min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center text-slate-400 hover:text-red-400 hover:bg-red-950/50 rounded-md"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
        >
          {actionError}
        </div>
      )}

      {/* Search & Segmented Category Filter */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-1 p-1 bg-[#0D182E] border border-[#1E3054] rounded-lg overflow-x-auto">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                categoryFilter === tab.id
                  ? 'bg-[#172A4F] text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          <span className="text-xs text-slate-400 tabular-nums whitespace-nowrap shrink-0">
            {files.length} file{files.length === 1 ? '' : 's'}
            <span aria-hidden="true"> · </span>
            {formatBytes(totalStorageBytes)} stored
          </span>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files or sender..."
              aria-label="Search shared files"
              className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm bg-[#0D182E] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
      </div>

      {/* Shared Files Table */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden">
        {loading ? (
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
        ) : filteredFiles.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <FileIcon className="w-9 h-9 text-slate-600 mx-auto mb-3" />
            <h3 className="text-sm font-semibold text-slate-100">
              {files.length === 0 ? 'No files shared yet' : 'No matching files'}
            </h3>
            <p className="text-sm text-slate-400 mt-1 max-w-md mx-auto">
              {files.length === 0
                ? 'Drop any document, installer, archive, ISO, or video up to 10 GB above to make it available across your local network.'
                : 'Try clearing the search query or switching to All Files.'}
            </p>
            {files.length === 0 && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Upload First File</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mobile & Portrait Tablet Card Layout */}
            <div className="md:hidden divide-y divide-[#1E3054]">
              {filteredFiles.map((file) => {
                const previewable = isPreviewableFile(file.mimeType, file.extension);
                return (
                  <div key={file.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="mt-0.5">{renderCategoryIcon(file.category)}</div>
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-100 break-words">
                            {file.originalName}
                          </div>
                          <div className="text-xs text-slate-400 mt-1 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span>{categoryLabel(file.category)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono uppercase">{file.extension}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-slate-300">
                              {formatBytes(file.sizeBytes)}
                            </span>
                          </div>
                          <div className="text-xs text-slate-400 mt-0.5 truncate">
                            {file.uploadedByDevice} ({file.uploadedByIp}) ·{' '}
                            {formatRelativeTime(file.createdAt)}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDelete(file.id)}
                        aria-label={`Delete ${file.originalName}`}
                        title="Remove file"
                        className="min-h-[44px] min-w-[44px] -mr-2 -mt-1.5 flex items-center justify-center text-slate-400 hover:text-red-400 hover:bg-red-950/50 rounded-lg transition-colors shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {previewable && (
                        <button
                          type="button"
                          onClick={() => onPreviewFile(file)}
                          className="flex-1 min-w-[90px] min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Preview</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onPrintFile(file)}
                        className="flex-1 min-w-[90px] min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Print</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDownload(file)}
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
                    <th className="py-3 px-5">File</th>
                    <th className="py-3 px-4">Type &amp; Size</th>
                    <th className="py-3 px-4">Shared By</th>
                    <th className="py-3 px-4">Added</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E3054] text-sm">
                  {filteredFiles.map((file) => {
                    const previewable = isPreviewableFile(file.mimeType, file.extension);
                    return (
                      <tr
                        key={file.id}
                        className="hover:bg-[#11203D]/60 transition-colors"
                      >
                        <td className="py-3 px-5 max-w-[320px]">
                          <div className="flex items-center gap-3 min-w-0">
                            {renderCategoryIcon(file.category)}
                            <span className="font-medium text-slate-100 truncate">
                              {file.originalName}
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
                        <td className="py-3 px-4 text-xs text-slate-300 whitespace-nowrap">
                          <span>{file.uploadedByDevice}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono tabular-nums text-slate-400">
                            {file.uploadedByIp}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-400 tabular-nums whitespace-nowrap">
                          {formatRelativeTime(file.createdAt)}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {previewable && (
                              <button
                                type="button"
                                onClick={() => onPreviewFile(file)}
                                title="Preview file"
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Preview</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onPrintFile(file)}
                              title="Print over LAN"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>Print</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownload(file)}
                              title="Download file"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-200 bg-blue-950/70 border border-blue-800/60 hover:bg-blue-900/70 rounded-md transition-colors whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(file.id)}
                              aria-label={`Delete ${file.originalName}`}
                              title="Remove file"
                              className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-red-950/50 rounded-md transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
        </>
      )}
    </div>
  );
}
