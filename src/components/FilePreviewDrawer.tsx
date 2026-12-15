import React, { useEffect, useState } from 'react';
import { Download, FileText, Monitor, Printer, X } from 'lucide-react';
import type { HostFileEntry, SharedFile } from '../types.ts';
import { categoryLabel, formatBytes, formatClockTime } from '../utils/format.ts';

export type PreviewTarget =
  | { kind: 'vault'; file: SharedFile }
  | { kind: 'host'; file: HostFileEntry; shareLabel: string };

interface FilePreviewDrawerProps {
  target: PreviewTarget | null;
  onClose: () => void;
  fetchPreviewBlobUrl: (
    file: SharedFile
  ) => Promise<{ url: string; textContent?: string }>;
  fetchHostPreviewBlobUrl: (
    file: HostFileEntry
  ) => Promise<{ url: string; textContent?: string }>;
  onDownloadVault: (file: SharedFile) => Promise<void>;
  onDownloadHost: (file: HostFileEntry) => Promise<void>;
  onOpenPrintModal: (target: PreviewTarget) => void;
  onBrowserPrint: (target: PreviewTarget) => Promise<void>;
}

export function FilePreviewDrawer({
  target,
  onClose,
  fetchPreviewBlobUrl,
  fetchHostPreviewBlobUrl,
  onDownloadVault,
  onDownloadHost,
  onOpenPrintModal,
  onBrowserPrint,
}: FilePreviewDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [textContent, setTextContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    let active = true;
    let createdUrl = '';

    setLoading(true);
    setBlobUrl('');
    setTextContent(null);
    setError(null);

    const loader =
      target.kind === 'vault'
        ? fetchPreviewBlobUrl(target.file)
        : fetchHostPreviewBlobUrl(target.file);

    loader
      .then((res) => {
        if (!active) {
          if (res.url) URL.revokeObjectURL(res.url);
          return;
        }
        createdUrl = res.url;
        setBlobUrl(res.url);
        setTextContent(res.textContent ?? null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Preview unavailable.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [target, fetchPreviewBlobUrl, fetchHostPreviewBlobUrl]);

  if (!target) return null;

  const fileName =
    target.kind === 'vault' ? target.file.originalName : target.file.name;
  const mime = (target.file.mimeType || '').toLowerCase();
  const ext = target.file.extension;
  const category = target.file.category;
  const sizeBytes = target.file.sizeBytes;
  const isImage = category === 'image';
  const isPdf = mime === 'application/pdf' || ext === 'pdf';
  const isAudio = mime.startsWith('audio/');
  const isVideo = mime.startsWith('video/');

  return (
    <div
      className="fixed inset-0 z-40 bg-[#020612]/75 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${fileName}`}
    >
      <div className="w-full max-w-2xl bg-[#0D182E] sm:border-l border-[#1E3054] h-full flex flex-col">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1E3054] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-slate-50 truncate">
              {fileName}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 tabular-nums truncate">
              {categoryLabel(category)}
              <span aria-hidden="true"> · </span>
              {formatBytes(sizeBytes)}
              <span aria-hidden="true"> · </span>
              {target.kind === 'vault'
                ? `From ${target.file.uploadedByDevice} · ${formatClockTime(target.file.createdAt)}`
                : `Host Folder: ${target.shareLabel} · Zero-copy`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-2 text-slate-400 hover:text-slate-100 hover:bg-[#11203D] rounded-lg transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto bg-[#060B18] p-3 sm:p-6 flex items-center justify-center">
          {loading ? (
            <div className="text-sm text-slate-400">Loading file preview...</div>
          ) : error ? (
            <div className="text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg px-4 py-3">
              {error}
            </div>
          ) : textContent !== null ? (
            <pre className="w-full h-full bg-[#081020] border border-[#1E3054] rounded-lg p-3 sm:p-4 text-xs font-mono text-slate-200 overflow-auto whitespace-pre-wrap break-words">
              {textContent}
            </pre>
          ) : isImage && blobUrl ? (
            <img
              src={blobUrl}
              alt={fileName}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-full object-contain rounded-lg border border-[#1E3054] bg-[#081020]"
            />
          ) : isPdf && blobUrl ? (
            <iframe
              src={blobUrl}
              title={fileName}
              className="w-full h-[60dvh] sm:h-full sm:min-h-[480px] rounded-lg border border-[#1E3054] bg-white"
            />
          ) : isAudio && blobUrl ? (
            <div className="w-full max-w-md bg-[#0D182E] border border-[#1E3054] rounded-lg p-5 sm:p-6">
              <p className="text-sm font-medium text-slate-100 mb-3 truncate">
                {fileName}
              </p>
              <audio controls src={blobUrl} className="w-full" />
            </div>
          ) : isVideo && blobUrl ? (
            <video
              controls
              src={blobUrl}
              className="max-w-full max-h-full rounded-lg border border-[#1E3054] bg-black"
            />
          ) : (
            <div className="text-center max-w-sm bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 sm:p-8">
              <FileText className="w-10 h-10 text-slate-500 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-100">
                Binary or specialized file format
              </p>
              <p className="text-xs text-slate-400 mt-1">
                Inline browser preview is not available for .{ext} files,
                but you can download or send directly to a printer.
              </p>
            </div>
          )}
        </div>

        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[#1E3054] bg-[#0D182E] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs font-mono text-slate-400 truncate max-w-full sm:max-w-[220px]">
            {target.kind === 'vault'
              ? `SHA256: ${target.file.checksumSha256.slice(0, 16)}…`
              : target.file.relativePath}
          </div>
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 sm:gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => void onBrowserPrint(target)}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              <Monitor className="w-4 h-4 shrink-0" />
              <span>Browser Print</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenPrintModal(target)}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>LAN Print</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void (target.kind === 'vault'
                  ? onDownloadVault(target.file)
                  : onDownloadHost(target.file))
              }
              className="col-span-2 sm:col-span-1 min-h-[44px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Download</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
