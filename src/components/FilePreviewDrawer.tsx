import React, { useEffect, useState } from 'react';
import { Download, Printer, X, FileText, Monitor } from 'lucide-react';
import type { SharedFile } from '../types.ts';
import { categoryLabel, formatBytes, formatClockTime } from '../utils/format.ts';

interface FilePreviewDrawerProps {
  file: SharedFile | null;
  onClose: () => void;
  fetchPreviewBlobUrl: (
    file: SharedFile
  ) => Promise<{ url: string; textContent?: string }>;
  onDownload: (file: SharedFile) => Promise<void>;
  onOpenPrintModal: (file: SharedFile) => void;
  onBrowserPrint: (file: SharedFile) => Promise<void>;
}

export function FilePreviewDrawer({
  file,
  onClose,
  fetchPreviewBlobUrl,
  onDownload,
  onOpenPrintModal,
  onBrowserPrint,
}: FilePreviewDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [textContent, setTextContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    let active = true;
    let createdUrl = '';

    setLoading(true);
    setBlobUrl('');
    setTextContent(null);
    setError(null);

    fetchPreviewBlobUrl(file)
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
  }, [file, fetchPreviewBlobUrl]);

  if (!file) return null;

  const mime = (file.mimeType || '').toLowerCase();
  const isImage = file.category === 'image';
  const isPdf = mime === 'application/pdf' || file.extension === 'pdf';
  const isAudio = mime.startsWith('audio/');
  const isVideo = mime.startsWith('video/');

  return (
    <div
      className="fixed inset-0 z-40 bg-[#020612]/75 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${file.originalName}`}
    >
      <div className="w-full max-w-2xl bg-[#0D182E] border-l border-[#1E3054] h-full flex flex-col">
        <div className="px-6 py-4 border-b border-[#1E3054] flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-50 truncate">
              {file.originalName}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
              {categoryLabel(file.category)}
              <span aria-hidden="true"> · </span>
              {formatBytes(file.sizeBytes)}
              <span aria-hidden="true"> · </span>
              From {file.uploadedByDevice}
              <span aria-hidden="true"> · </span>
              {formatClockTime(file.createdAt)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="p-2 text-slate-400 hover:text-slate-100 hover:bg-[#11203D] rounded-lg transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto bg-[#060B18] p-6 flex items-center justify-center">
          {loading ? (
            <div className="text-sm text-slate-400">Loading file preview...</div>
          ) : error ? (
            <div className="text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg px-4 py-3">
              {error}
            </div>
          ) : textContent !== null ? (
            <pre className="w-full h-full bg-[#081020] border border-[#1E3054] rounded-lg p-4 text-xs font-mono text-slate-200 overflow-auto whitespace-pre-wrap break-words">
              {textContent}
            </pre>
          ) : isImage && blobUrl ? (
            <img
              src={blobUrl}
              alt={file.originalName}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-full object-contain rounded-lg border border-[#1E3054] bg-[#081020]"
            />
          ) : isPdf && blobUrl ? (
            <iframe
              src={blobUrl}
              title={file.originalName}
              className="w-full h-full min-h-[480px] rounded-lg border border-[#1E3054] bg-white"
            />
          ) : isAudio && blobUrl ? (
            <div className="w-full max-w-md bg-[#0D182E] border border-[#1E3054] rounded-lg p-6">
              <p className="text-sm font-medium text-slate-100 mb-3 truncate">
                {file.originalName}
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
            <div className="text-center max-w-sm bg-[#0D182E] border border-[#1E3054] rounded-xl p-8">
              <FileText className="w-10 h-10 text-slate-500 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-100">
                Binary or specialized file format
              </p>
              <p className="text-xs text-slate-400 mt-1">
                Inline browser preview is not available for .{file.extension} files,
                but you can download or send directly to a printer.
              </p>
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-[#1E3054] bg-[#0D182E] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-mono text-slate-400 truncate max-w-[220px]">
            SHA256: {file.checksumSha256.slice(0, 16)}…
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void onBrowserPrint(file)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              <Monitor className="w-4 h-4" />
              <span>Browser Print</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenPrintModal(file)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              <span>LAN Print</span>
            </button>
            <button
              type="button"
              onClick={() => void onDownload(file)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Download</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
