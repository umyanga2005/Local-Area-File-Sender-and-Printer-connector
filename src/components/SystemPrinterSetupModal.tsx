import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Network,
  Printer,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react';
import type { NetworkInterfaceInfo, PrinterTarget } from '../types.ts';

interface SystemPrinterSetupModalProps {
  printer: PrinterTarget | null;
  networkInterfaces: NetworkInterfaceInfo[];
  hostPlatform?: string;
  osSpoolerAvailable?: boolean;
  onClose: () => void;
  onConfigureGateway: (
    printerId: string,
    payload: {
      regenerateToken?: boolean;
      rawEnabled?: boolean;
      rawPort?: number;
    }
  ) => Promise<PrinterTarget | undefined>;
  onDownloadSetupScript: (
    printerId: string,
    osTarget: 'windows' | 'macos' | 'linux',
    hostAuthority?: string
  ) => Promise<void>;
  onDownloadAirPrintGuide?: () => Promise<void>;
}

function detectClientOs(): 'windows' | 'macos' | 'linux' {
  if (typeof navigator === 'undefined') return 'windows';
  const ua = `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'windows';
}

export function SystemPrinterSetupModal({
  printer,
  networkInterfaces,
  hostPlatform,
  osSpoolerAvailable,
  onClose,
  onConfigureGateway,
  onDownloadSetupScript,
  onDownloadAirPrintGuide,
}: SystemPrinterSetupModalProps) {
  const [selectedOs, setSelectedOs] = useState<'windows' | 'macos' | 'linux'>(() =>
    detectClientOs()
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rawPortInput, setRawPortInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!printer) return;
    setError(null);
    setSelectedOs(detectClientOs());
    setRawPortInput(
      printer.gateway?.rawPort ? String(printer.gateway.rawPort) : '9101'
    );
  }, [printer]);

  if (!printer || !printer.gateway) return null;

  const gateway = printer.gateway;
  const primaryLanOrigin =
    networkInterfaces[0]?.url ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.50:3000');

  let hostAuthority = '';
  let hostAddress = '192.168.1.50';
  try {
    const parsed = new URL(primaryLanOrigin);
    hostAuthority = parsed.host;
    hostAddress = parsed.hostname;
  } catch {
    hostAuthority = 'localhost:3000';
  }

  const ippHttpUrl = `${primaryLanOrigin}${gateway.ippPath}`;
  const ippSchemeUrl = `ipp://${hostAuthority}${gateway.ippPath}`;
  const rawEndpoint = gateway.rawPort ? `${hostAddress}:${gateway.rawPort}` : '';

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRegenerateToken = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfigureGateway(printer.id, { regenerateToken: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rotate printer token.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRaw = async (enable: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const parsedPort = Number(rawPortInput);
      await onConfigureGateway(printer.id, {
        rawEnabled: enable,
        rawPort:
          enable && Number.isInteger(parsedPort) && parsedPort >= 9101
            ? parsedPort
            : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update Raw TCP 9100 gateway.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadScript = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDownloadSetupScript(printer.id, selectedOs, hostAuthority);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download setup script.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#030610]/85 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Use Shared Printer in Other Apps"
    >
      <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#0D182E] border border-[#1E3054] rounded-xl shadow-2xl">
        <div className="px-5 py-4 border-b border-[#1E3054] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Printer className="w-5 h-5 text-blue-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-slate-50 truncate">
                Print From Acrobat Reader, Office &amp; Browsers
              </h2>
              <p className="text-xs text-slate-400 truncate">
                {printer.name} · {printer.hostMachineName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close system printer setup"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-100 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-xs text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
            >
              {error}
            </div>
          )}

          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            Register this printer once in your computer or phone&apos;s system print list. Once
            added, it appears directly inside <strong className="text-slate-100">Adobe Acrobat Reader</strong>,{' '}
            <strong className="text-slate-100">Chrome / Edge / Firefox</strong>, and{' '}
            <strong className="text-slate-100">Microsoft Office / LibreOffice</strong> when you press{' '}
            <span className="font-mono text-slate-200">Ctrl+P</span> or{' '}
            <span className="font-mono text-slate-200">Cmd+P</span>.
          </p>

          {/* 1. Authenticated IPP URL */}
          <div className="space-y-2.5 pt-2 border-t border-[#1E3054]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Private IPP Printer Address (Token-Protected)
                </h3>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRegenerateToken()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white bg-[#11203D] border border-[#1E3054] rounded-md transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>Rotate Secret Token</span>
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-[#081020] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
              <code className="text-xs font-mono text-blue-300 break-all flex-1">
                {ippHttpUrl}
              </code>
              <button
                type="button"
                onClick={() => void copyText('ipp-http', ippHttpUrl)}
                className="self-end sm:self-auto min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
              >
                {copiedKey === 'ipp-http' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'ipp-http' ? 'Copied' : 'Copy URL'}</span>
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Each printer uses its own secret token in the URL so OS print dialogs stay authenticated
              even when your workspace LAN PIN is enabled.
            </p>
          </div>

          {/* 2. 1-Click OS Setup Scripts */}
          <div className="space-y-3 pt-4 border-t border-[#1E3054]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  1-Click OS Printer Setup Script
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Run once on any client PC on your LAN to add &quot;DragonGroup - {printer.name}&quot;.
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-[#081020] border border-[#1E3054] rounded-lg shrink-0">
                {(['windows', 'macos', 'linux'] as const).map((os) => (
                  <button
                    key={os}
                    type="button"
                    onClick={() => setSelectedOs(os)}
                    className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      selectedOs === os
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {os === 'windows' ? 'Windows' : os === 'macos' ? 'macOS' : 'Linux'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#081020] border border-[#1E3054] rounded-lg p-3.5">
              <div className="text-xs text-slate-300 leading-relaxed">
                {selectedOs === 'windows' && (
                  <>
                    Downloads a <code className="font-mono text-slate-100">.bat</code> script that
                    registers <span className="font-mono text-slate-200">{ippHttpUrl}</span> using
                    Microsoft IPP Class Driver (or open{' '}
                    <strong className="text-slate-100">Windows Settings → Printers &amp; scanners → Add device → Add manually → Select a shared printer by name</strong>{' '}
                    and paste the URL above).
                  </>
                )}
                {selectedOs === 'macos' && (
                  <>
                    Downloads a <code className="font-mono text-slate-100">.command</code> script
                    that adds this IPP Everywhere queue to macOS Printers &amp; Scanners via{' '}
                    <code className="font-mono text-slate-200">lpadmin</code>.
                  </>
                )}
                {selectedOs === 'linux' && (
                  <>
                    Downloads a <code className="font-mono text-slate-100">.sh</code> script that
                    starts <code className="font-mono text-slate-200">cups</code> with{' '}
                    <code className="font-mono text-slate-200">sudo</code> if stopped and registers{' '}
                    <span className="font-mono text-slate-200">ipp://</span> (with automatic{' '}
                    <span className="font-mono text-slate-200">socket://</span> fallback if Raw 9100
                    is enabled).
                  </>
                )}
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDownloadScript()}
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>
                  Download{' '}
                  {selectedOs === 'windows'
                    ? '.bat'
                    : selectedOs === 'macos'
                      ? '.command'
                      : '.sh'}
                </span>
              </button>
            </div>

            {selectedOs === 'linux' && hostPlatform === 'linux' && osSpoolerAvailable === false && (
              <div className="bg-amber-950/35 border border-amber-800/60 rounded-lg px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="text-xs text-amber-200 leading-relaxed">
                  <strong className="font-semibold">Linux CUPS daemon is currently stopped or missing:</strong>{' '}
                  the script will attempt to start it, or run{' '}
                  <code className="font-mono text-amber-100">sudo apt install -y cups &amp;&amp; sudo systemctl enable --now cups</code>.
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      'cups-fix',
                      'sudo apt install -y cups && sudo systemctl enable --now cups'
                    )
                  }
                  className="self-end sm:self-auto min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-amber-100 bg-amber-900/50 border border-amber-700/70 hover:bg-amber-900/80 rounded-md whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'cups-fix' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === 'cups-fix' ? 'Copied' : 'Copy Fix'}</span>
                </button>
              </div>
            )}
          </div>

          {/* 3. Apple iPad & iPhone Native AirPrint */}
          <div className="space-y-2.5 pt-4 border-t border-[#1E3054]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Printer className="w-4 h-4 text-emerald-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Apple iPad &amp; iPhone (Native AirPrint)
                </h3>
              </div>
              {onDownloadAirPrintGuide && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void onDownloadAirPrintGuide().catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : 'Could not download Apple AirPrint guide.'
                      )
                    )
                  }
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Download iPad / iPhone Guide</span>
                </button>
              )}
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              On iPad or iPhone connected to the same Wi-Fi network, open any photo, PDF, Safari
              page, or Mail attachment, tap <strong className="text-slate-100">Share → Print</strong>,
              and choose{' '}
              <span className="font-mono text-emerald-300">
                DragonGroup - {printer.name}
              </span>{' '}
              directly. Apple UNIRAST (<code className="font-mono text-slate-200">image/urf</code>)
              jobs are converted automatically on the host—no iOS app install needed.
            </p>
          </div>

          {/* 4. Android / Mobile System Print Hint */}
          <div className="space-y-2 pt-4 border-t border-[#1E3054]">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-100">
                Android System Print (Chrome, Drive, PDF Viewers)
              </h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Ensure <strong className="text-slate-100">Android Settings → Printing → Default Print Service</strong>{' '}
              (or Mopria Print Service) is enabled on the same Wi-Fi to auto-discover{' '}
              <span className="font-mono text-slate-200">DragonGroup - {printer.name}</span>, or tap{' '}
              <strong className="text-slate-100">Add printer → Add by IP/URL</strong> and paste:
            </p>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-[#081020] border border-[#1E3054] rounded-lg px-3.5 py-2">
              <code className="text-xs font-mono text-slate-200 break-all flex-1">
                {ippSchemeUrl}
              </code>
              <button
                type="button"
                onClick={() => void copyText('ipp-scheme', ippSchemeUrl)}
                className="self-end sm:self-auto min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
              >
                {copiedKey === 'ipp-scheme' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'ipp-scheme' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          {/* 4. Optional Raw TCP 9100 Gateway Port */}
          <div className="space-y-3 pt-4 border-t border-[#1E3054]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <Network className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Raw TCP 9100 Gateway Port
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Exposes a dedicated raw socket port on the host for Standard TCP/IP Printer
                    Ports or Linux <code className="font-mono">socket://</code> queues.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="number"
                  min={9101}
                  max={65535}
                  aria-label="Raw TCP gateway port"
                  value={rawPortInput}
                  onChange={(e) => setRawPortInput(e.target.value)}
                  disabled={busy}
                  className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                {gateway.rawEnabled ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleRaw(false)}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-red-200 bg-red-950/60 border border-red-900/70 hover:bg-red-900/60 rounded-lg whitespace-nowrap"
                  >
                    Disable Port
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleRaw(true)}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg whitespace-nowrap"
                  >
                    Enable Port
                  </button>
                )}
              </div>
            </div>

            {gateway.rawEnabled && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#081020] border border-[#1E3054] rounded-lg px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={
                      gateway.rawActive ? 'text-emerald-400 font-medium' : 'text-amber-400 font-medium'
                    }
                  >
                    {gateway.rawActive ? 'Listening' : 'Inactive'}
                  </span>
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <code className="font-mono tabular-nums text-slate-200 truncate">
                    {rawEndpoint}
                  </code>
                </div>
                {gateway.rawError ? (
                  <span className="text-red-300">{gateway.rawError}</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void copyText('raw-ep', rawEndpoint)}
                    className="inline-flex items-center gap-1 text-slate-300 hover:text-white whitespace-nowrap"
                  >
                    {copiedKey === 'raw-ep' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === 'raw-ep' ? 'Copied' : 'Copy Address'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
