import React from 'react';
import { FileImage, RefreshCw } from 'lucide-react';
import { useQueuedThumbnail } from '../hooks/useQueuedThumbnail.ts';

export function GridImageThumbnail({
  src,
  alt,
  extension,
  getAuthHeaders,
}: {
  src: string;
  alt: string;
  extension: string;
  getAuthHeaders?: () => Record<string, string>;
}) {
  const { containerRef, objectUrl, loading, errorMessage, retry } = useQueuedThumbnail({
    url: src,
    enabled: Boolean(src),
    getHeaders: getAuthHeaders,
    priority: 10,
  });

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full bg-[#081020] overflow-hidden"
    >
      {errorMessage ? (
        <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-3 bg-[#081020] text-slate-400">
          <FileImage className="w-8 h-8 text-blue-400/70" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            {extension || 'IMG'}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              retry();
            }}
            title={errorMessage}
            className="min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-blue-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      ) : (
        <>
          {(loading || !objectUrl) && (
            <div className="absolute inset-0 bg-[#101C36] animate-pulse flex items-center justify-center">
              <FileImage className="w-7 h-7 text-slate-600/70" />
            </div>
          )}
          {objectUrl && (
            <img
              src={objectUrl}
              alt={alt}
              decoding="async"
              draggable={false}
              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
            />
          )}
          <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#060B18]/75 via-[#060B18]/25 to-transparent pointer-events-none" />
        </>
      )}
    </div>
  );
}

export function ListImageThumbnail({
  src,
  alt,
  getAuthHeaders,
}: {
  src: string;
  alt: string;
  getAuthHeaders?: () => Record<string, string>;
}) {
  const { containerRef, objectUrl, errorMessage } = useQueuedThumbnail({
    url: src,
    enabled: Boolean(src),
    getHeaders: getAuthHeaders,
    priority: 12,
  });

  return (
    <div
      ref={containerRef}
      className="w-9 h-9 rounded-md overflow-hidden border border-[#1E3054] bg-[#081020] flex items-center justify-center shrink-0"
    >
      {objectUrl && !errorMessage ? (
        <img
          src={objectUrl}
          alt={alt}
          decoding="async"
          draggable={false}
          className="w-full h-full object-cover"
        />
      ) : (
        <FileImage className="w-4 h-4 text-blue-400 shrink-0" />
      )}
    </div>
  );
}
