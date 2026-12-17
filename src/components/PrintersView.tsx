import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Laptop,
  Network,
  Plus,
  Printer,
  RefreshCw,
  Share2,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ConnectedDevice,
  NetworkInterfaceInfo,
  PrintJob,
  PrinterTarget,
  WindowsAgentExeStatus,
} from '../types.ts';
import {
  formatBytes,
  formatClockTime,
  printerSourceLabel,
} from '../utils/format.ts';
import { SystemPrinterSetupModal } from './SystemPrinterSetupModal.tsx';

interface PrintersViewProps {
  printers: PrinterTarget[];
  printJobs: PrintJob[];
  devices?: ConnectedDevice[];
  hostPlatform?: string;
  hostHostname?: string;
  isHostClient?: boolean;
  autoSharePrinters?: boolean;
  mdnsActive?: boolean;
  mdnsHostname?: string;
  ippPort631Active?: boolean;
  osSpoolerAvailable: boolean;
  osSpoolerMessage: string;
  networkInterfaces: NetworkInterfaceInfo[];
  pinRequired: boolean;
  onRescan: () => Promise<void>;
  onToggleAutoShare?: (enabled: boolean) => Promise<void>;
  onAddPrinter: (payload: {
    name: string;
    sourceType:
      | 'network-raw-9100'
      | 'network-ipp'
      | 'virtual-test'
      | 'host-os-driver'
      | 'remote-agent-driver';
    osDriverName?: string;
    hostMachineName?: string;
    ipAddress?: string;
    port?: number;
    ippPath?: string;
  }) => Promise<void>;
  onProbePrinter: (printerId: string) => Promise<void>;
  onDeletePrinter: (printerId: string) => Promise<void>;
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
  onOpenPrintModal: (printerId?: string) => void;
  onDownloadAgent: () => Promise<void>;
  onDownloadWindowsAgentSetup?: (token?: string) => Promise<void>;
  onCheckWindowsAgentExeStatus?: () => Promise<WindowsAgentExeStatus>;
  onDownloadWindowsAgentExe?: () => Promise<void>;
  onDownloadAllWindowsPrinters?: (hostAuthority?: string) => Promise<void>;
  onDownloadAirPrintGuide?: () => Promise<void>;
  onGenerateAgentToken: () => Promise<string>;
}

function renderJobStatus(status: PrintJob['status']) {
  switch (status) {
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Completed</span>
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400">
          <XCircle className="w-3.5 h-3.5" />
          <span>Failed</span>
        </span>
      );
    case 'spooling':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
          <Activity className="w-3.5 h-3.5" />
          <span>Spooling</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
          <Clock className="w-3.5 h-3.5" />
          <span>Queued</span>
        </span>
      );
  }
}

export function PrintersView({
  printers,
  printJobs,
  devices = [],
  hostPlatform,
  hostHostname,
  isHostClient = false,
  autoSharePrinters = true,
  mdnsActive = false,
  mdnsHostname,
  ippPort631Active = false,
  osSpoolerAvailable,
  osSpoolerMessage,
  networkInterfaces,
  pinRequired,
  onRescan,
  onToggleAutoShare,
  onAddPrinter,
  onProbePrinter,
  onDeletePrinter,
  onConfigureGateway,
  onDownloadSetupScript,
  onOpenPrintModal,
  onDownloadAgent,
  onDownloadWindowsAgentSetup,
  onCheckWindowsAgentExeStatus,
  onDownloadWindowsAgentExe,
  onDownloadAllWindowsPrinters,
  onDownloadAirPrintGuide,
  onGenerateAgentToken,
}: PrintersViewProps) {
  const [scanning, setScanning] = useState(false);
  const [togglingAutoShare, setTogglingAutoShare] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [sourceType, setSourceType] = useState<
    | 'remote-agent-driver'
    | 'host-os-driver'
    | 'network-raw-9100'
    | 'network-ipp'
    | 'virtual-test'
  >('remote-agent-driver');
  const [name, setName] = useState('');
  const [osDriverName, setOsDriverName] = useState('');
  const [targetBridgeHost, setTargetBridgeHost] = useState('');
  const [ipAddress, setIpAddress] = useState('');
  const [port, setPort] = useState('9100');
  const [ippPath, setIppPath] = useState('/ipp/print');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agentToken, setAgentToken] = useState<string>('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedCupsCmd, setCopiedCupsCmd] = useState(false);
  const [setupPrinterId, setSetupPrinterId] = useState<string | null>(null);
  const [exeStatus, setExeStatus] = useState<WindowsAgentExeStatus | null>(null);
  const [checkingExe, setCheckingExe] = useState(false);
  const [downloadingExe, setDownloadingExe] = useState(false);

  useEffect(() => {
    if (!onCheckWindowsAgentExeStatus) return;
    let cancelled = false;
    setCheckingExe(true);
    void onCheckWindowsAgentExeStatus()
      .then((info) => {
        if (!cancelled) setExeStatus(info);
      })
      .catch(() => {
        // non-fatal status check
      })
      .finally(() => {
        if (!cancelled) setCheckingExe(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onCheckWindowsAgentExeStatus]);

  const bridgeDevices = devices.filter((d) => d.kind === 'print-bridge');
  const effectiveBridgeHost = targetBridgeHost || bridgeDevices[0]?.deviceName || '';

  const activeSetupPrinter = setupPrinterId
    ? printers.find((p) => p.id === setupPrinterId) || null
    : null;

  const primaryLanUrl =
    networkInterfaces[0]?.url ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.250:3000');

  let primaryHostAuthority: string | undefined;
  try {
    const parsedUrl = new URL(primaryLanUrl);
    if (!/^(localhost|127\.0\.0\.1)$/i.test(parsedUrl.hostname)) {
      primaryHostAuthority = parsedUrl.host;
    }
  } catch {
    primaryHostAuthority = undefined;
  }

  const agentCommand = agentToken
    ? `node localbridge-print-agent.mjs --server ${primaryLanUrl} --token ${agentToken}`
    : `node localbridge-print-agent.mjs --server ${primaryLanUrl}`;

  const handleRescan = async () => {
    setScanning(true);
    setError(null);
    try {
      await onRescan();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rescan failed.');
    } finally {
      setScanning(false);
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onAddPrinter({
        name: name.trim(),
        sourceType,
        osDriverName:
          sourceType === 'host-os-driver' || sourceType === 'remote-agent-driver'
            ? (osDriverName.trim() || name.trim())
            : undefined,
        hostMachineName:
          sourceType === 'remote-agent-driver'
            ? effectiveBridgeHost.trim()
            : undefined,
        ipAddress:
          sourceType === 'network-raw-9100' || sourceType === 'network-ipp'
            ? ipAddress.trim()
            : undefined,
        port:
          sourceType === 'network-raw-9100' || sourceType === 'network-ipp'
            ? Number(port) || undefined
            : undefined,
        ippPath: sourceType === 'network-ipp' ? ippPath.trim() : undefined,
      });
      setName('');
      setOsDriverName('');
      setTargetBridgeHost('');
      setIpAddress('');
      setShowAddForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register printer.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(agentCommand);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleCopyCupsFix = async () => {
    try {
      await navigator.clipboard.writeText(
        'sudo apt install -y cups && sudo systemctl enable --now cups'
      );
      setCopiedCupsCmd(true);
      window.setTimeout(() => setCopiedCupsCmd(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleCreateToken = async () => {
    setError(null);
    try {
      const token = await onGenerateAgentToken();
      setAgentToken(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create token.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Action & Spooler Summary */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-50">
              Host Print Spooler Status
            </h2>
            <span
              className={`text-xs font-medium ${
                osSpoolerAvailable ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              <span aria-hidden="true">· </span>
              {osSpoolerAvailable ? 'Active' : 'Bridge / IP Mode'}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-300">{osSpoolerMessage}</p>
          {!osSpoolerAvailable && hostPlatform === 'linux' && (
            <div className="inline-flex flex-wrap items-center gap-2 pt-1">
              <code className="text-xs font-mono text-amber-200 bg-[#081020] border border-amber-800/60 px-2.5 py-1 rounded">
                sudo apt install -y cups &amp;&amp; sudo systemctl enable --now cups
              </code>
              <button
                type="button"
                onClick={() => void handleCopyCupsFix()}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-amber-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded"
              >
                <Copy className="w-3 h-3" />
                <span>{copiedCupsCmd ? 'Copied' : 'Copy CUPS Fix'}</span>
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            <span>Auto-Scan: Every 15s</span>
            <span aria-hidden="true">·</span>
            <span className={mdnsActive ? 'text-emerald-400' : 'text-slate-400'}>
              {mdnsActive
                ? `mDNS / Bonjour Active${mdnsHostname ? ` (${mdnsHostname})` : ''}`
                : autoSharePrinters
                  ? 'mDNS / Bonjour Standby (UDP 5353)'
                  : 'Auto Network Discovery Paused'}
            </span>
            {mdnsActive && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-400">
                  AirPrint (iPad / iPhone) &amp; Android Ready
                </span>
              </>
            )}
            {ippPort631Active && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-blue-300 font-mono tabular-nums">IPP Port 631 Active</span>
              </>
            )}
            {isHostClient && onToggleAutoShare && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  disabled={togglingAutoShare}
                  onClick={async () => {
                    setTogglingAutoShare(true);
                    setError(null);
                    try {
                      await onToggleAutoShare(!autoSharePrinters);
                    } catch (err) {
                      setError(
                        err instanceof Error
                          ? err.message
                          : 'Could not update auto-share setting.'
                      );
                    } finally {
                      setTogglingAutoShare(false);
                    }
                  }}
                  className={`font-medium underline underline-offset-2 transition-colors ${
                    autoSharePrinters
                      ? 'text-blue-300 hover:text-blue-200'
                      : 'text-amber-300 hover:text-amber-200'
                  }`}
                >
                  {autoSharePrinters
                    ? 'Auto-Share New Printers: ON'
                    : 'Auto-Share New Printers: OFF'}
                </button>
              </>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Click <strong className="text-slate-200">Use in Apps</strong> on any shared printer to
            add it to PDF viewers, Office, or browsers via IPP or Raw 9100.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleRescan}
            disabled={scanning}
            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Scanning...' : 'Rescan Drivers'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Add System / Network Printer</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenPrintModal()}
            className="min-h-[44px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
          >
            <Printer className="w-4 h-4" />
            <span>New Print Job</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
        >
          {error}
        </div>
      )}

      {/* Add Network or Virtual Test Printer Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddSubmit}
          className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-50">
                Register Standalone System Driver, Network IP, or Test Printer
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                If a Windows or host driver printer installed via standalone setup is not auto-listed,
                bind it here by exact OS printer name.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-xs font-medium text-slate-400 hover:text-slate-100"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label
                htmlFor="printer-protocol"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Connection Type
              </label>
              <select
                id="printer-protocol"
                value={sourceType}
                onChange={(e) => {
                  const val = e.target.value as
                    | 'remote-agent-driver'
                    | 'host-os-driver'
                    | 'network-raw-9100'
                    | 'network-ipp'
                    | 'virtual-test';
                  setSourceType(val);
                  if (val === 'network-ipp') setPort('631');
                  else if (val === 'network-raw-9100') setPort('9100');
                }}
                className="w-full px-3 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="remote-agent-driver">
                  Windows / Workstation Driver (via Print Bridge)
                </option>
                <option value="host-os-driver">
                  This Host OS Driver ({hostHostname || 'CUPS / Spooler'})
                </option>
                <option value="network-raw-9100">Network Raw TCP (Port 9100)</option>
                <option value="network-ipp">Network IPP (Port 631)</option>
                <option value="virtual-test">Virtual Test Queue (Dry-Run)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="printer-name"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Printer Name
              </label>
              <input
                id="printer-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  sourceType === 'virtual-test'
                    ? 'Office Dry-Run Queue'
                    : sourceType === 'remote-agent-driver' || sourceType === 'host-os-driver'
                      ? 'Canon LBP2900 / XP-58'
                      : 'HP LaserJet Warehouse'
                }
                className="w-full px-3 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {(sourceType === 'remote-agent-driver' || sourceType === 'host-os-driver') && (
              <>
                <div>
                  <label
                    htmlFor="printer-driver-name"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Exact OS Driver / Queue Name
                  </label>
                  <input
                    id="printer-driver-name"
                    type="text"
                    value={osDriverName}
                    onChange={(e) => setOsDriverName(e.target.value)}
                    placeholder="Optional (defaults to Printer Name)"
                    className="w-full px-3 py-2 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                {sourceType === 'remote-agent-driver' && (
                  <div>
                    <label
                      htmlFor="printer-bridge-host"
                      className="block text-xs font-medium text-slate-300 mb-1.5"
                    >
                      Workstation / PC Name
                    </label>
                    <input
                      id="printer-bridge-host"
                      type="text"
                      required
                      list="bridge-pc-options"
                      value={targetBridgeHost || bridgeDevices[0]?.deviceName || ''}
                      onChange={(e) => setTargetBridgeHost(e.target.value)}
                      placeholder="DESKTOP-WIN11"
                      className="w-full px-3 py-2 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <datalist id="bridge-pc-options">
                      {bridgeDevices.map((d) => (
                        <option key={d.clientId} value={d.deviceName} />
                      ))}
                    </datalist>
                  </div>
                )}
              </>
            )}

            {(sourceType === 'network-raw-9100' || sourceType === 'network-ipp') && (
              <>
                <div>
                  <label
                    htmlFor="printer-ip"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    LAN IP or Hostname
                  </label>
                  <input
                    id="printer-ip"
                    type="text"
                    required
                    value={ipAddress}
                    onChange={(e) => setIpAddress(e.target.value)}
                    placeholder="192.168.1.210"
                    className="w-full px-3 py-2 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="printer-port"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    {sourceType === 'network-ipp' ? 'Port & Path' : 'TCP Port'}
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="printer-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                      className="w-24 px-3 py-2 text-sm font-mono tabular-nums bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {sourceType === 'network-ipp' && (
                      <input
                        type="text"
                        aria-label="IPP path"
                        value={ippPath}
                        onChange={(e) => setIppPath(e.target.value)}
                        placeholder="/ipp/print"
                        className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-3.5 py-2 text-sm font-medium text-slate-300 hover:bg-[#11203D] rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg"
            >
              {saving ? 'Checking & Saving...' : 'Save Printer'}
            </button>
          </div>
        </form>
      )}

      {/* Workstation USB Driver Print Bridge Banner */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5 sm:gap-6">
          <div className="space-y-2.5 max-w-2xl min-w-0">
            <div className="flex items-start sm:items-center gap-2">
              <Laptop className="w-4 h-4 text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
              <h3 className="text-sm font-semibold text-slate-50">
                Share USB &amp; Driver-Installed Printers From Any Workstation
              </h3>
            </div>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              Install <strong className="text-slate-100">DragonGroup LocalBridge Print Agent (.exe)</strong>{' '}
              on client Windows PCs—no <code className="font-mono text-xs text-blue-300">.bat</code>{' '}
              scripts or Node.js required. It runs silently in the Windows System Tray at startup,
              defaults to <span className="font-mono text-blue-300">192.168.1.250:3000</span>, and
              auto-shares local printers whenever the Host is online.
            </p>
            {exeStatus && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span
                  className={
                    exeStatus.exeAvailable
                      ? 'text-emerald-400 font-medium'
                      : 'text-amber-300 font-medium'
                  }
                >
                  {exeStatus.exeAvailable
                    ? `Windows .exe Ready${exeStatus.latestTag ? ` (${exeStatus.latestTag})` : ''}`
                    : 'Windows .exe Not Built Yet'}
                </span>
                <span className="text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-slate-400">
                  {exeStatus.exeAvailable && exeStatus.sizeBytes > 0
                    ? `${(exeStatus.sizeBytes / (1024 * 1024)).toFixed(1)} MB · ${
                        exeStatus.source === 'local-host'
                          ? 'Served from Main Host'
                          : exeStatus.source === 'github-release'
                            ? 'Relayed from GitHub Releases'
                            : 'Relayed from GitHub Actions'
                      }`
                    : exeStatus.detail}
                </span>
                {onCheckWindowsAgentExeStatus && (
                  <>
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      disabled={checkingExe}
                      onClick={() => {
                        setCheckingExe(true);
                        void onCheckWindowsAgentExeStatus()
                          .then((info) => setExeStatus(info))
                          .catch(() => {})
                          .finally(() => setCheckingExe(false));
                      }}
                      className="text-blue-300 hover:text-blue-200 underline underline-offset-2 disabled:opacity-50"
                    >
                      {checkingExe ? 'Checking...' : 'Recheck .exe'}
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="mt-2 flex flex-col sm:flex-row sm:items-center gap-2 bg-[#081020] border border-[#1E3054] rounded-lg px-3.5 py-2.5">
              <code className="text-xs font-mono text-slate-200 break-all flex-1">
                {agentCommand}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyCommand()}
                className="self-end sm:self-auto min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md whitespace-nowrap shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copiedCmd ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col gap-2.5 shrink-0">
            {onDownloadWindowsAgentExe && (
              <button
                type="button"
                disabled={downloadingExe}
                onClick={() => {
                  setError(null);
                  setDownloadingExe(true);
                  void onDownloadWindowsAgentExe()
                    .catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : 'Windows Print Agent (.exe) is not ready yet. Run windows-print-agent\\build-win-agent.bat or trigger GitHub Actions.'
                      )
                    )
                    .finally(() => setDownloadingExe(false));
                }}
                className="min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                <span>
                  {downloadingExe
                    ? 'Fetching Windows .exe...'
                    : 'Download Print Agent (.exe)'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void onDownloadAgent()}
              className="min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Download Bridge Script (.mjs)</span>
            </button>
            {onDownloadWindowsAgentSetup && (
              <button
                type="button"
                onClick={() =>
                  void onDownloadWindowsAgentSetup(agentToken || undefined).catch((err) =>
                    setError(
                      err instanceof Error
                        ? err.message
                        : 'Could not download Windows script setup.'
                    )
                  )
                }
                className="min-h-[40px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-300 bg-[#081020] border border-[#1E3054] hover:bg-[#11203D] rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Fallback Script Setup (.bat)</span>
              </button>
            )}
            {pinRequired && (
              <button
                type="button"
                onClick={() => void handleCreateToken()}
                className="min-h-[40px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-blue-200 bg-blue-950/60 border border-blue-800/70 hover:bg-blue-900/60 rounded-lg transition-colors whitespace-nowrap"
              >
                <span>
                  {agentToken ? 'Regenerate Pairing Token' : 'Generate Pairing Token'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Registered & Discovered Printers */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">
            Available LAN Printers ({printers.length})
          </h3>
          {printers.length > 0 && onDownloadAllWindowsPrinters && (
            <button
              type="button"
              onClick={() =>
                void onDownloadAllWindowsPrinters(primaryHostAuthority).catch((err) =>
                  setError(
                    err instanceof Error
                      ? err.message
                      : 'Could not download Windows printers installer.'
                  )
                )
              }
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-blue-400" />
              <span>Install All on Windows (.bat)</span>
            </button>
          )}
        </div>

        {printers.length === 0 ? (
          <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-10 text-center">
            <Printer className="w-9 h-9 text-slate-600 mx-auto mb-3" />
            <h4 className="text-sm font-semibold text-slate-100">
              No LAN or driver printers connected yet
            </h4>
            <p className="text-sm text-slate-400 mt-1 max-w-md mx-auto">
              Run DragonGroup LocalBridge LAN on a PC with installed printer drivers, attach a
              Workstation Print Bridge above, or add a Network IP / Virtual Test printer.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {printers.map((printer) => {
              const isManual =
                printer.id.startsWith('net:') ||
                printer.id.startsWith('virtual:') ||
                printer.id.startsWith('manual-os:') ||
                printer.id.startsWith('manual-agent:');
              const isIp =
                printer.sourceType === 'network-raw-9100' ||
                printer.sourceType === 'network-ipp';

              return (
                <div
                  key={printer.id}
                  className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-5 flex flex-col justify-between gap-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Printer className="w-4 h-4 text-blue-400 shrink-0" />
                        <h4 className="text-sm font-semibold text-slate-50 truncate">
                          {printer.name}
                        </h4>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">
                        {printerSourceLabel(printer.sourceType)}
                        <span aria-hidden="true"> · </span>
                        {printer.hostMachineName}
                        {printer.isDefault ? ' · System Default' : ''}
                      </p>
                      {printer.driverDetail && (
                        <p className="text-xs font-mono text-slate-400 mt-1 truncate">
                          {printer.driverDetail}
                        </p>
                      )}
                    </div>

                    <span
                      className={`text-xs font-medium shrink-0 ${
                        printer.status === 'ready'
                          ? 'text-emerald-400'
                          : printer.status === 'busy'
                            ? 'text-amber-400'
                            : 'text-red-400'
                      }`}
                    >
                      {printer.status === 'ready'
                        ? 'Ready'
                        : printer.status === 'busy'
                          ? 'Busy'
                          : 'Offline'}
                    </span>
                  </div>

                  <div className="pt-3 border-t border-[#1E3054] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSetupPrinterId(printer.id)}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Use in Apps</span>
                      </button>
                      {isIp && (
                        <button
                          type="button"
                          onClick={() => void onProbePrinter(printer.id)}
                          className="min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-[#11203D] rounded-md transition-colors whitespace-nowrap"
                        >
                          <Network className="w-3.5 h-3.5" />
                          <span>Test Reachability</span>
                        </button>
                      )}
                      {isManual && (
                        <button
                          type="button"
                          onClick={() => void onDeletePrinter(printer.id)}
                          aria-label={`Remove ${printer.name}`}
                          className="min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-red-400 hover:bg-red-950/50 rounded-md transition-colors whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenPrintModal(printer.id)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap ml-auto"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print File</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Shared Print Queue Table & Mobile Cards */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-100">
          Shared Print Queue ({printJobs.length})
        </h3>
        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden">
          {printJobs.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-slate-400">
              No print jobs submitted yet. Click <strong className="text-slate-200">Print</strong>{' '}
              on any shared file or printer above to spool a job over the LAN.
            </div>
          ) : (
            <>
              {/* Mobile & Portrait Tablet Print Queue Cards */}
              <div className="md:hidden divide-y divide-[#1E3054]">
                {printJobs.map((job) => (
                  <div key={job.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-100 break-words">
                          {job.fileName}
                        </div>
                        <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                          {formatBytes(job.fileSizeBytes)} · {job.submittedBy}
                        </div>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                        {formatClockTime(job.updatedAt)}
                      </span>
                    </div>

                    <div className="text-xs text-slate-300">
                      <span className="font-medium text-slate-200">{job.printerName}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="tabular-nums text-slate-400">
                        {job.copies} cop{job.copies === 1 ? 'y' : 'ies'} · {job.orientation} ·{' '}
                        {job.duplex}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      {renderJobStatus(job.status)}
                      {job.statusDetail && (
                        <span className="text-xs text-slate-400 truncate max-w-[60%]">
                          {job.statusDetail}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#1E3054] bg-[#081020]/70 text-xs font-medium text-slate-400">
                      <th className="py-3 px-5">Document</th>
                      <th className="py-3 px-4">Printer &amp; Options</th>
                      <th className="py-3 px-4">Submitted By</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-5 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E3054] text-sm">
                    {printJobs.map((job) => (
                      <tr key={job.id} className="hover:bg-[#11203D]/60 transition-colors">
                        <td className="py-3 px-5 max-w-[260px]">
                          <div className="font-medium text-slate-100 truncate">
                            {job.fileName}
                          </div>
                          <div className="text-xs font-mono tabular-nums text-slate-400">
                            {formatBytes(job.fileSizeBytes)}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-sm text-slate-200 font-medium">
                            {job.printerName}
                          </div>
                          <div className="text-xs text-slate-400 tabular-nums">
                            {job.copies} cop{job.copies === 1 ? 'y' : 'ies'}
                            <span aria-hidden="true"> · </span>
                            {job.orientation}
                            <span aria-hidden="true"> · </span>
                            {job.duplex}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-300 whitespace-nowrap">
                          {job.submittedBy}
                        </td>
                        <td className="py-3 px-4 max-w-[280px]">
                          {renderJobStatus(job.status)}
                          <div className="text-xs text-slate-400 mt-0.5 truncate">
                            {job.statusDetail}
                          </div>
                        </td>
                        <td className="py-3 px-5 text-right text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {formatClockTime(job.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
      <SystemPrinterSetupModal
        printer={activeSetupPrinter}
        networkInterfaces={networkInterfaces}
        hostPlatform={hostPlatform}
        osSpoolerAvailable={osSpoolerAvailable}
        onClose={() => setSetupPrinterId(null)}
        onConfigureGateway={onConfigureGateway}
        onDownloadSetupScript={onDownloadSetupScript}
        onDownloadAirPrintGuide={onDownloadAirPrintGuide}
      />
    </div>
  );
}
