import React, { useEffect, useState } from 'react';
import { Printer, X, Monitor, AlertCircle } from 'lucide-react';
import type { HostFileEntry, PrinterTarget, SharedFile } from '../types.ts';
import { formatBytes, printerSourceLabel } from '../utils/format.ts';

interface PrintJobModalProps {
  open: boolean;
  files: SharedFile[];
  printers: PrinterTarget[];
  initialFileId?: string;
  initialHostFile?: HostFileEntry | null;
  initialPrinterId?: string;
  onClose: () => void;
  onSubmitJob: (payload: {
    fileId?: string;
    hostShareId?: string;
    hostRelativePath?: string;
    printerId: string;
    copies: number;
    orientation: 'portrait' | 'landscape';
    duplex: 'simplex' | 'long-edge' | 'short-edge';
    colorMode: 'color' | 'monochrome';
  }) => Promise<unknown>;
  onBrowserPrintFile: (file: SharedFile) => Promise<void>;
  onBrowserPrintHostFile: (file: HostFileEntry) => Promise<void>;
}

export function PrintJobModal({
  open,
  files,
  printers,
  initialFileId,
  initialHostFile,
  initialPrinterId,
  onClose,
  onSubmitJob,
  onBrowserPrintFile,
  onBrowserPrintHostFile,
}: PrintJobModalProps) {
  const [fileId, setFileId] = useState(initialFileId || files[0]?.id || '');
  const [printerId, setPrinterId] = useState(
    initialPrinterId ||
      printers.find((p) => p.isDefault && p.status !== 'offline')?.id ||
      printers[0]?.id ||
      ''
  );
  const [copies, setCopies] = useState(1);
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [duplex, setDuplex] = useState<'simplex' | 'long-edge' | 'short-edge'>('simplex');
  const [colorMode, setColorMode] = useState<'color' | 'monochrome'>('color');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setFileId(initialFileId || files[0]?.id || '');
    setPrinterId(
      initialPrinterId ||
        printers.find((p) => p.isDefault && p.status !== 'offline')?.id ||
        printers[0]?.id ||
        ''
    );
    setCopies(1);
  }, [open, initialFileId, initialHostFile, initialPrinterId, files, printers]);

  if (!open) return null;

  const isHostMode = Boolean(initialHostFile);
  const selectedFile = files.find((f) => f.id === fileId);
  const selectedPrinter = printers.find((p) => p.id === printerId);
  const hasFileSelection = isHostMode || Boolean(fileId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasFileSelection) {
      setError('Select a file to print.');
      return;
    }
    if (!printerId) {
      setError('Select a LAN or driver-installed printer.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmitJob({
        ...(initialHostFile
          ? {
              hostShareId: initialHostFile.shareId,
              hostRelativePath: initialHostFile.relativePath,
            }
          : { fileId }),
        printerId,
        copies,
        orientation,
        duplex,
        colorMode,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to queue print job.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLocalBrowserPrint = async () => {
    setError(null);
    try {
      if (initialHostFile) {
        await onBrowserPrintHostFile(initialHostFile);
      } else if (selectedFile) {
        await onBrowserPrintFile(selectedFile);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Browser print preview failed for this file type.'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#020612]/75 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-modal-title"
    >
      <div className="w-full max-w-lg max-h-[90dvh] bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1E3054] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Printer className="w-5 h-5 text-blue-400 shrink-0" />
            <h2 id="print-modal-title" className="text-sm sm:text-base font-semibold text-slate-50 truncate">
              Send Print Job Over LAN
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close print dialog"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center -mr-1.5 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-[#11203D] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-5 overflow-y-auto">
          <div>
            <label
              htmlFor="print-file-select"
              className="block text-sm font-medium text-slate-300 mb-1.5"
            >
              {initialHostFile ? 'Host Folder File (Zero-Copy)' : 'Shared File'}
            </label>
            {initialHostFile ? (
              <div className="px-3.5 py-2.5 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100">
                <div className="font-medium truncate">{initialHostFile.name}</div>
                <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                  {formatBytes(initialHostFile.sizeBytes)} · {initialHostFile.relativePath}
                </div>
              </div>
            ) : files.length === 0 ? (
              <div className="px-3.5 py-2.5 text-sm text-slate-400 bg-[#081020] border border-[#1E3054] rounded-lg">
                Upload a file to Shared Files before queuing a print job.
              </div>
            ) : (
              <select
                id="print-file-select"
                value={fileId}
                onChange={(e) => setFileId(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.originalName} ({formatBytes(f.sizeBytes)})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label
              htmlFor="print-printer-select"
              className="block text-sm font-medium text-slate-300 mb-1.5"
            >
              Target Printer
            </label>
            {printers.length === 0 ? (
              <div className="px-3.5 py-3 text-sm text-amber-200 bg-amber-950/50 border border-amber-800/70 rounded-lg flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-400" />
                <span>
                  No server or bridged printers available yet. Add a Network IP printer,
                  connect a Workstation Print Bridge, or use Browser Print below.
                </span>
              </div>
            ) : (
              <>
                <select
                  id="print-printer-select"
                  value={printerId}
                  onChange={(e) => setPrinterId(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {printers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {printerSourceLabel(p.sourceType)} ({p.status})
                    </option>
                  ))}
                </select>
                {selectedPrinter && (
                  <p className="mt-1.5 text-xs text-slate-400">
                    {selectedPrinter.hostMachineName}
                    <span aria-hidden="true"> · </span>
                    {selectedPrinter.driverDetail || printerSourceLabel(selectedPrinter.sourceType)}
                  </p>
                )}
              </>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="print-copies"
                className="block text-sm font-medium text-slate-300 mb-1.5"
              >
                Copies
              </label>
              <input
                id="print-copies"
                type="number"
                min={1}
                max={99}
                value={copies}
                onChange={(e) =>
                  setCopies(Math.max(1, Math.min(99, Number(e.target.value) || 1)))
                }
                className="w-full px-3.5 py-2 text-sm font-mono tabular-nums bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label
                htmlFor="print-orientation"
                className="block text-sm font-medium text-slate-300 mb-1.5"
              >
                Orientation
              </label>
              <select
                id="print-orientation"
                value={orientation}
                onChange={(e) =>
                  setOrientation(e.target.value === 'landscape' ? 'landscape' : 'portrait')
                }
                className="w-full px-3.5 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="print-duplex"
                className="block text-sm font-medium text-slate-300 mb-1.5"
              >
                Two-Sided
              </label>
              <select
                id="print-duplex"
                value={duplex}
                onChange={(e) =>
                  setDuplex(
                    e.target.value === 'long-edge' || e.target.value === 'short-edge'
                      ? e.target.value
                      : 'simplex'
                  )
                }
                className="w-full px-3.5 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="simplex">One-sided</option>
                <option value="long-edge">Two-sided (Long Edge)</option>
                <option value="short-edge">Two-sided (Short Edge)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="print-color"
                className="block text-sm font-medium text-slate-300 mb-1.5"
              >
                Color Mode
              </label>
              <select
                id="print-color"
                value={colorMode}
                onChange={(e) =>
                  setColorMode(e.target.value === 'monochrome' ? 'monochrome' : 'color')
                }
                className="w-full px-3.5 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="color">Color</option>
                <option value="monochrome">Grayscale / Mono</option>
              </select>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
            >
              {error}
            </div>
          )}

          <div className="pt-3 border-t border-[#1E3054] flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5">
            <button
              type="button"
              disabled={!initialHostFile && !selectedFile}
              onClick={handleLocalBrowserPrint}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Monitor className="w-4 h-4" />
              <span>Browser Print</span>
            </button>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-300 hover:text-white rounded-lg hover:bg-[#11203D] transition-colors whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !hasFileSelection || !printerId}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                <span>{submitting ? 'Queuing...' : 'Send to Printer'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
