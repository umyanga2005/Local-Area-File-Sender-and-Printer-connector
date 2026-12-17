import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileImage,
  Printer,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { HostFileEntry } from '../types.ts';
import { formatBytes } from '../utils/format.ts';

interface ImageLightboxModalProps {
  images: HostFileEntry[];
  currentIndex: number;
  shareLabel: string;
  getImageUrl: (file: HostFileEntry, inline?: boolean) => string;
  onDragStartFile?: (e: React.DragEvent, file: HostFileEntry) => void;
  onClose: () => void;
  onChangeIndex: (nextIndex: number) => void;
  onPrint: (file: HostFileEntry) => void;
  onDownload: (file: HostFileEntry) => Promise<void>;
}

export function ImageLightboxModal({
  images,
  currentIndex,
  shareLabel,
  getImageUrl,
  onDragStartFile,
  onClose,
  onChangeIndex,
  onPrint,
  onDownload,
}: ImageLightboxModalProps) {
  const [zoomed, setZoomed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const touchStartXRef = useRef<number | null>(null);

  const isOpen = currentIndex >= 0 && currentIndex < images.length;
  const activeFile = isOpen ? images[currentIndex] : null;
  const src = activeFile ? getImageUrl(activeFile, true) : '';

  useEffect(() => {
    setZoomed(false);
    setLoaded(false);
    setFailed(false);
  }, [src]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && images.length > 1) {
        e.preventDefault();
        onChangeIndex((currentIndex - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight' && images.length > 1) {
        e.preventDefault();
        onChangeIndex((currentIndex + 1) % images.length);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentIndex, images.length, isOpen, onChangeIndex, onClose]);

  if (!isOpen || !activeFile) return null;

  const goPrev = () => {
    if (images.length <= 1) return;
    onChangeIndex((currentIndex - 1 + images.length) % images.length);
  };

  const goNext = () => {
    if (images.length <= 1) return;
    onChangeIndex((currentIndex + 1) % images.length);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Image preview: ${activeFile.name}`}
      className="fixed inset-0 z-50 bg-[#020612]/95 flex flex-col select-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {/* Top Bar */}
      <div className="h-14 sm:h-16 px-3 sm:px-6 bg-[#081020]/95 border-b border-[#1E3054] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="text-sm sm:text-base font-semibold text-slate-50 truncate">
            {activeFile.name}
          </div>
          <div className="text-xs text-slate-400 tabular-nums truncate">
            <span>{shareLabel}</span>
            <span aria-hidden="true"> · </span>
            <span className="font-mono uppercase">{activeFile.extension}</span>
            <span aria-hidden="true"> · </span>
            <span className="font-mono">{formatBytes(activeFile.sizeBytes)}</span>
            {images.length > 1 && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="font-mono text-slate-300">
                  {currentIndex + 1} / {images.length}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            title={zoomed ? 'Fit to screen' : 'Actual size zoom'}
            className="min-h-[44px] min-w-[44px] sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {zoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
            <span className="hidden sm:inline">{zoomed ? 'Fit' : 'Zoom'}</span>
          </button>

          <button
            type="button"
            onClick={() => onPrint(activeFile)}
            title="Print image over LAN"
            className="min-h-[44px] min-w-[44px] sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Printer className="w-4 h-4" />
            <span className="hidden sm:inline">Print</span>
          </button>

          <button
            type="button"
            onClick={() => void onDownload(activeFile)}
            title="Download image"
            className="min-h-[44px] min-w-[44px] sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-100 bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Download</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close image preview"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-300 hover:text-white hover:bg-[#11203D] rounded-lg transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center Image Stage */}
      <div
        className={`relative flex-1 min-h-0 flex items-center justify-center p-3 sm:p-8 ${
          zoomed ? 'overflow-auto' : 'overflow-hidden'
        }`}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
        onTouchStart={(e) => {
          touchStartXRef.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const startX = touchStartXRef.current;
          touchStartXRef.current = null;
          if (startX === null || images.length <= 1) return;
          const endX = e.changedTouches[0]?.clientX ?? startX;
          const delta = endX - startX;
          if (delta > 56) goPrev();
          else if (delta < -56) goNext();
        }}
      >
        {images.length > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            aria-label="Previous image"
            className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-10 min-h-[46px] min-w-[46px] flex items-center justify-center rounded-full bg-[#0D182E]/90 border border-[#1E3054] text-slate-100 hover:bg-[#172A4F] transition-colors"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {!loaded && !failed && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="w-10 h-10 rounded-full border-2 border-blue-500/30 border-t-blue-400 animate-spin" />
          </div>
        )}

        {failed ? (
          <div className="rounded-xl border border-[#1E3054] bg-[#0D182E] px-8 py-10 text-center max-w-sm">
            <FileImage className="w-12 h-12 text-slate-500 mx-auto mb-3" />
            <div className="text-sm font-semibold text-slate-100 break-words">
              {activeFile.name}
            </div>
            <p className="text-xs text-slate-400 mt-1.5">
              This browser cannot render .{activeFile.extension} inline. Download the file to view it locally.
            </p>
            <button
              type="button"
              onClick={() => void onDownload(activeFile)}
              className="mt-4 min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>Download File</span>
            </button>
          </div>
        ) : (
          <img
            src={src}
            alt={activeFile.name}
            referrerPolicy="no-referrer"
            draggable={Boolean(onDragStartFile)}
            onDragStart={(e) => onDragStartFile?.(e, activeFile)}
            onLoad={() => setLoaded(true)}
            onError={() => {
              setLoaded(true);
              setFailed(true);
            }}
            onClick={(e) => {
              e.stopPropagation();
              setZoomed((z) => !z);
            }}
            className={`rounded-lg transition-opacity duration-150 ${
              loaded ? 'opacity-100' : 'opacity-0'
            } ${
              zoomed
                ? 'max-w-none max-h-none cursor-zoom-out'
                : 'max-w-full max-h-full object-contain cursor-zoom-in'
            }`}
          />
        )}

        {images.length > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            aria-label="Next image"
            className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-10 min-h-[46px] min-w-[46px] flex items-center justify-center rounded-full bg-[#0D182E]/90 border border-[#1E3054] text-slate-100 hover:bg-[#172A4F] transition-colors"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>
    </div>
  );
}
