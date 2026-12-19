import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Download,
  Lock,
  Network,
  QrCode,
  RefreshCw,
  Server,
  Shield,
  Smartphone,
  Unlock,
} from 'lucide-react';
import type { BrowserProbeResult } from '../hooks/useLanWorkspace.ts';
import type {
  ConnectionDiagnosticsResult,
  FallbackLanUrlInfo,
  NetworkInterfaceInfo,
  SecurityStatus,
} from '../types.ts';

interface LanAccessViewProps {
  networkInterfaces: NetworkInterfaceInfo[];
  fallbackLanUrls?: FallbackLanUrlInfo[];
  hostHostname: string;
  hostPlatform: string;
  security: SecurityStatus;
  diagnostics: ConnectionDiagnosticsResult | null;
  diagnosticsLoading: boolean;
  browserProbe: BrowserProbeResult | null;
  onRunDiagnostics: () => Promise<ConnectionDiagnosticsResult>;
  onUpdatePin: (enabled: boolean, pin?: string) => Promise<void>;
  onUpdateSettings: (hostDisplayName: string, maxFileSizeMb: number) => Promise<void>;
  onUpdateFixedIp: (payload: {
    fixedLocalIp?: string;
    fixedPort?: number;
    strictBindFixedIp?: boolean;
    clear?: boolean;
  }) => Promise<unknown>;
  onDownloadStaticIpScript: (opts: {
    osTarget: 'windows' | 'macos' | 'linux';
    ip?: string;
    netmask?: string;
    gateway?: string;
    iface?: string;
  }) => Promise<void>;
  onOpenAndroidModal: () => void;
}

const IPV4_REGEX =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function LanAccessView({
  networkInterfaces,
  fallbackLanUrls = [],
  hostHostname,
  hostPlatform,
  security,
  diagnostics,
  diagnosticsLoading,
  browserProbe,
  onRunDiagnostics,
  onUpdatePin,
  onUpdateSettings,
  onUpdateFixedIp,
  onDownloadStaticIpScript,
  onOpenAndroidModal,
}: LanAccessViewProps) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [newPin, setNewPin] = useState('');
  const [pinSaving, setPinSaving] = useState(false);
  const [pinMessage, setPinMessage] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);

  const [hostDisplayName, setHostDisplayName] = useState(security.hostDisplayName);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(String(security.maxFileSizeMb));
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);

  const [fixedIpInput, setFixedIpInput] = useState(security.fixedLocalIp || '');
  const [fixedPortInput, setFixedPortInput] = useState(
    String(security.fixedPort ?? security.fixedIpStatus?.configuredPort ?? 3000)
  );
  const [strictBind, setStrictBind] = useState(Boolean(security.strictBindFixedIp));
  const [fixedIpSaving, setFixedIpSaving] = useState(false);
  const [fixedIpMessage, setFixedIpMessage] = useState<string | null>(null);
  const [fixedIpError, setFixedIpError] = useState<string | null>(null);
  const [scriptDownloading, setScriptDownloading] = useState<
    'windows' | 'macos' | 'linux' | null
  >(null);

  useEffect(() => {
    setFixedIpInput(security.fixedLocalIp || '');
    setFixedPortInput(
      String(security.fixedPort ?? security.fixedIpStatus?.configuredPort ?? 3000)
    );
    setStrictBind(Boolean(security.strictBindFixedIp));
  }, [
    security.fixedLocalIp,
    security.fixedPort,
    security.strictBindFixedIp,
    security.fixedIpStatus?.configuredPort,
  ]);

  useEffect(() => {
    if (!diagnostics && !diagnosticsLoading) {
      void onRunDiagnostics().catch(() => {});
    }
  }, [diagnostics, diagnosticsLoading, onRunDiagnostics]);

  const handleRunDiagnostics = async () => {
    setDiagError(null);
    try {
      await onRunDiagnostics();
    } catch (err) {
      setDiagError(
        err instanceof Error ? err.message : 'Could not run connection diagnostics.'
      );
    }
  };

  const copyText = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleEnablePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setPinMessage(null);
    if (newPin.trim().length < 4) {
      setPinError('Enter a PIN of at least 4 characters.');
      return;
    }
    setPinSaving(true);
    try {
      await onUpdatePin(true, newPin.trim());
      setNewPin('');
      setPinMessage('LAN Access PIN enabled and saved on host.');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Failed to enable PIN.');
    } finally {
      setPinSaving(false);
    }
  };

  const handleDisablePin = async () => {
    setPinError(null);
    setPinMessage(null);
    setPinSaving(true);
    try {
      await onUpdatePin(false);
      setPinMessage('PIN protection disabled — open LAN access active.');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Failed to disable PIN.');
    } finally {
      setPinSaving(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsSaving(true);
    setSettingsSaved(false);
    try {
      await onUpdateSettings(
        hostDisplayName.trim() || hostHostname,
        Math.max(10, Math.min(10240, Number(maxFileSizeMb) || 10240))
      );
      setSettingsSaved(true);
      window.setTimeout(() => setSettingsSaved(false), 2000);
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleSaveFixedIp = async (e: React.FormEvent) => {
    e.preventDefault();
    setFixedIpError(null);
    setFixedIpMessage(null);

    const trimmedIp = fixedIpInput.trim();
    if (trimmedIp && !IPV4_REGEX.test(trimmedIp)) {
      setFixedIpError('Enter a valid IPv4 address (for example 192.168.1.250).');
      return;
    }
    const parsedPort = Number(fixedPortInput);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setFixedIpError('Port must be an integer between 1024 and 65535.');
      return;
    }

    setFixedIpSaving(true);
    try {
      await onUpdateFixedIp({
        fixedLocalIp: trimmedIp || undefined,
        fixedPort: parsedPort,
        strictBindFixedIp: strictBind,
        clear: !trimmedIp && parsedPort === 3000 && !strictBind,
      });
      setFixedIpMessage(
        trimmedIp
          ? `Fixed Local IP saved (${trimmedIp}:${parsedPort}). QR codes, mDNS, and Print Bridge scripts now pin to this address.`
          : `Port ${parsedPort} saved in Auto interface mode.`
      );
    } catch (err) {
      setFixedIpError(
        err instanceof Error ? err.message : 'Could not save Fixed Local IP settings.'
      );
    } finally {
      setFixedIpSaving(false);
    }
  };

  const handleResetFixedIp = async () => {
    setFixedIpError(null);
    setFixedIpMessage(null);
    setFixedIpSaving(true);
    try {
      await onUpdateFixedIp({ clear: true });
      setFixedIpInput('');
      setFixedPortInput('3000');
      setStrictBind(false);
      setFixedIpMessage('Reset to automatic LAN interface detection on port 3000.');
    } catch (err) {
      setFixedIpError(
        err instanceof Error ? err.message : 'Could not reset Fixed Local IP settings.'
      );
    } finally {
      setFixedIpSaving(false);
    }
  };

  const fixedStatus = security.fixedIpStatus;
  const matchedInterfaceInfo =
    networkInterfaces.find(
      (i) => i.address === (fixedIpInput.trim() || fixedStatus?.configuredIp)
    ) || networkInterfaces[0];
  const effectiveHelperIp =
    fixedIpInput.trim() || fixedStatus?.configuredIp || fixedStatus?.currentPrimaryIp || '';
  const effectiveMac = fixedStatus?.macAddress || matchedInterfaceInfo?.macAddress;
  const effectiveNetmask =
    fixedStatus?.netmask || matchedInterfaceInfo?.netmask || '255.255.255.0';
  const effectiveGateway = fixedStatus?.gatewayHint || '';
  const effectiveIfaceName =
    fixedStatus?.matchedInterface || matchedInterfaceInfo?.name || '';

  const handleDownloadStaticScript = async (
    osTarget: 'windows' | 'macos' | 'linux'
  ) => {
    setFixedIpError(null);
    setScriptDownloading(osTarget);
    try {
      await onDownloadStaticIpScript({
        osTarget,
        ip: effectiveHelperIp || undefined,
        netmask: effectiveNetmask || undefined,
        gateway: effectiveGateway || undefined,
        iface: effectiveIfaceName || undefined,
      });
    } catch (err) {
      setFixedIpError(
        err instanceof Error ? err.message : 'Could not download static IP script.'
      );
    } finally {
      setScriptDownloading(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* LAN Discovery URLs & QR Codes */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <QrCode className="w-4 h-4 text-blue-400 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-50">
                Connect Other Machines on Your Local Network
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              Open any address below from another PC, laptop, or phone on the same Wi-Fi or
              Ethernet network. Zero internet connection required.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-xs font-mono text-slate-400 whitespace-nowrap">
              Host: {hostHostname} · {hostPlatform}
            </div>
            <button
              type="button"
              onClick={onOpenAndroidModal}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              <Smartphone className="w-3.5 h-3.5 text-blue-400" />
              <span>Get Android App</span>
            </button>
          </div>
        </div>

        {networkInterfaces.length === 0 ? (
          <div className="px-4 py-6 text-sm text-slate-300 bg-[#081020] border border-[#1E3054] rounded-lg">
            No active external IPv4 LAN interface detected. Current address:{' '}
            <span className="font-mono text-slate-100 break-all">{window.location.origin}</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {networkInterfaces.map((iface) => {
              const isPinned = Boolean(
                security.fixedLocalIp && iface.address === security.fixedLocalIp
              );
              return (
                <div
                  key={`${iface.name}-${iface.address}`}
                  className={`border rounded-lg p-4 flex flex-col sm:flex-row items-start sm:items-center gap-4 bg-[#081020] ${
                    isPinned ? 'border-emerald-500/60' : 'border-[#1E3054]'
                  }`}
                >
                  {iface.qrSvg && (
                    <div className="w-28 h-28 bg-white border border-[#1E3054] rounded-md p-1.5 shrink-0 flex items-center justify-center">
                      <img
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(iface.qrSvg)}`}
                        alt={`QR code for ${iface.url}`}
                        className="w-full h-full object-contain"
                      />
                    </div>
                  )}
                  <div className="min-w-0 w-full flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span>
                        Interface <span className="font-mono text-slate-200">{iface.name}</span>
                      </span>
                      {isPinned && (
                        <span className="font-medium text-emerald-400">
                          · Pinned Fixed IP
                        </span>
                      )}
                      {iface.macAddress && (
                        <span className="font-mono tabular-nums text-slate-500">
                          · MAC {iface.macAddress}
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-mono font-medium text-slate-50 break-all">
                      {iface.url}
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyText(iface.url)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap"
                    >
                      {copiedUrl === iface.url ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedUrl === iface.url ? 'Copied URL' : 'Copy LAN URL'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {(diagnostics?.fallbackLanUrls || fallbackLanUrls).length > 0 && (
          <div className="pt-4 border-t border-[#1E3054] space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
              <div className="text-xs font-medium text-slate-200">
                Fallback Host URLs (Auto-Retry Ready for Remote PCs &amp; Print Agents)
              </div>
              <div className="text-xs text-slate-400">
                Use an alternate address below if one Wi-Fi or Ethernet IP changes.
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {(diagnostics?.fallbackLanUrls || fallbackLanUrls).map((alt) => (
                <div
                  key={`fallback-${alt.name}-${alt.address}`}
                  className="bg-[#081020] border border-[#1E3054] rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-400">
                      <span className="font-mono text-slate-200">{alt.name}</span>
                      {alt.matchedPinned && (
                        <span className="text-emerald-400 font-medium"> · Primary Pinned</span>
                      )}
                    </div>
                    <div className="text-xs sm:text-sm font-mono tabular-nums text-slate-100 truncate">
                      {alt.url}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(alt.url)}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedUrl === alt.url ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedUrl === alt.url ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Built-in LAN Connection Diagnostics & Self-Test */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-blue-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-50">
                LAN Connection Diagnostics &amp; Self-Test
              </h3>
            </div>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              Verifies remote browser HTML serving (<code className="font-mono text-xs">/</code>),
              API health, strict IP binding, fallback interfaces, AirPrint/mDNS, and POD Cloud
              Bridge status.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {diagnostics && (
              <span
                className={`text-xs font-medium whitespace-nowrap ${
                  diagnostics.checks.some((c) => c.status === 'fail')
                    ? 'text-red-400'
                    : diagnostics.checks.some((c) => c.status === 'warn')
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }`}
              >
                {diagnostics.checks.some((c) => c.status === 'fail')
                  ? 'Issue Detected'
                  : diagnostics.checks.some((c) => c.status === 'warn')
                    ? 'Attention Needed'
                    : 'All Checks Passing'}
              </span>
            )}
            <button
              type="button"
              disabled={diagnosticsLoading}
              onClick={() => void handleRunDiagnostics()}
              className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${diagnosticsLoading ? 'animate-spin' : ''}`}
              />
              <span>{diagnosticsLoading ? 'Testing...' : 'Run Connection Test'}</span>
            </button>
          </div>
        </div>

        {diagError && (
          <div className="px-3.5 py-2.5 text-xs text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg">
            {diagError}
          </div>
        )}

        {browserProbe && (
          <div className="bg-[#081020] border border-[#1E3054] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <div className="font-medium text-slate-100">
                Browser Origin Probe ({browserProbe.origin})
              </div>
              <div className="text-slate-300 mt-0.5">{browserProbe.detail}</div>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums shrink-0 whitespace-nowrap">
              <span className={browserProbe.webRootOk ? 'text-emerald-400' : 'text-red-400'}>
                GET / {browserProbe.webRootOk ? 'Pass' : 'Fail'}
              </span>
              <span className="text-slate-600">·</span>
              <span className={browserProbe.apiOk ? 'text-emerald-400' : 'text-red-400'}>
                /api/health {browserProbe.apiOk ? 'Pass' : 'Fail'}
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-300">{browserProbe.latencyMs}ms</span>
            </div>
          </div>
        )}

        {diagnostics && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {diagnostics.checks.map((item) => (
                <div
                  key={item.id}
                  className="bg-[#081020] border border-[#1E3054] rounded-lg p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100">
                      {item.label}
                    </span>
                    <span
                      className={`text-xs font-mono font-medium shrink-0 ${
                        item.status === 'pass'
                          ? 'text-emerald-400'
                          : item.status === 'warn'
                            ? 'text-amber-400'
                            : 'text-red-400'
                      }`}
                    >
                      {item.status === 'pass'
                        ? 'Pass'
                        : item.status === 'warn'
                          ? 'Warn'
                          : 'Fail'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-300 break-words">{item.detail}</div>
                  {item.hint && (
                    <div className="text-[11px] text-amber-300/90 break-words">
                      {item.hint}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="bg-[#081020] border border-[#1E3054] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200">
                  Host Firewall Allow Rule (Port{' '}
                  <span className="font-mono tabular-nums">{diagnostics.port}</span>)
                </div>
                <div className="text-xs font-mono text-slate-300 mt-0.5 break-all">
                  {diagnostics.firewallCommand}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void copyText(diagnostics.firewallCommand)}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {copiedUrl === diagnostics.firewallCommand ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>
                  {copiedUrl === diagnostics.firewallCommand ? 'Copied Rule' : 'Copy Command'}
                </span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Fixed Local IP & Port Binding */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Network className="w-4 h-4 text-blue-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-50">
                Fixed Local IP &amp; Port Binding
              </h3>
            </div>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              Pin QR codes, mDNS discovery, and Print Bridge scripts to a static LAN address so
              other PCs and Android devices reconnect to the same URL across reboots.
            </p>
          </div>
          <div className="text-xs font-medium shrink-0 whitespace-nowrap">
            {fixedStatus?.configuredIp ? (
              fixedStatus.ipMismatch ? (
                <span className="text-amber-400">
                  IP Mismatch Warning ({fixedStatus.configuredIp})
                </span>
              ) : (
                <span className="text-emerald-400">
                  Active &amp; Matched
                  {fixedStatus.matchedInterface ? ` · ${fixedStatus.matchedInterface}` : ''}
                </span>
              )
            ) : (
              <span className="text-slate-400">Auto (Dynamic Interfaces)</span>
            )}
          </div>
        </div>

        {(fixedStatus?.ipMismatch || fixedStatus?.restartRequired || fixedStatus?.bindWarning) && (
          <div className="px-4 py-3 bg-amber-950/40 border border-amber-800/70 rounded-lg text-xs text-amber-200 space-y-1.5">
            {fixedStatus.ipMismatch && (
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Configured Fixed IP{' '}
                  <span className="font-mono text-amber-100">{fixedStatus.configuredIp}</span>{' '}
                  was not found on any active adapter on this machine
                  {fixedStatus.currentPrimaryIp
                    ? ` (current primary IP is ${fixedStatus.currentPrimaryIp}).`
                    : '.'}{' '}
                  Set a DHCP reservation in your router or run the OS static-IP script below.
                </span>
              </div>
            )}
            {fixedStatus.restartRequired && (
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Port or strict bind changed to{' '}
                  <span className="font-mono tabular-nums text-amber-100">
                    {fixedStatus.configuredPort}
                  </span>{' '}
                  (currently listening on{' '}
                  <span className="font-mono tabular-nums text-amber-100">
                    {fixedStatus.activeBindHost}:{fixedStatus.activePort}
                  </span>
                  ). Restart the host app for the new listener port/bind to take effect.
                </span>
              </div>
            )}
            {fixedStatus.bindWarning && <div>{fixedStatus.bindWarning}</div>}
          </div>
        )}

        <form onSubmit={handleSaveFixedIp} className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-300">
              Quick Presets &amp; Detected Host Adapters (click to fill)
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setFixedIpInput('192.168.1.250');
                  setFixedIpError(null);
                }}
                className={`min-h-[38px] px-3 py-1.5 text-xs font-mono tabular-nums rounded-lg border transition-colors whitespace-nowrap ${
                  fixedIpInput.trim() === '192.168.1.250'
                    ? 'bg-[#11203D] border-blue-500 text-blue-200'
                    : 'bg-[#081020] border-[#1E3054] text-slate-200 hover:bg-[#11203D] hover:text-slate-100'
                }`}
              >
                Preset · 192.168.1.250
              </button>
              {networkInterfaces.map((iface) => {
                const selected = fixedIpInput.trim() === iface.address;
                return (
                  <button
                    key={`pick-${iface.name}-${iface.address}`}
                    type="button"
                    onClick={() => {
                      setFixedIpInput(iface.address);
                      setFixedIpError(null);
                    }}
                    className={`min-h-[38px] px-3 py-1.5 text-xs font-mono tabular-nums rounded-lg border transition-colors whitespace-nowrap ${
                      selected
                        ? 'bg-[#11203D] border-blue-500 text-blue-200'
                        : 'bg-[#081020] border-[#1E3054] text-slate-300 hover:bg-[#11203D] hover:text-slate-100'
                    }`}
                  >
                    {iface.name} · {iface.address}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="fixed-local-ip"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Fixed Local IPv4 Address (leave empty for Auto)
              </label>
              <input
                id="fixed-local-ip"
                type="text"
                inputMode="decimal"
                value={fixedIpInput}
                onChange={(e) => setFixedIpInput(e.target.value)}
                placeholder="e.g., 192.168.1.250"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono tabular-nums bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label
                htmlFor="fixed-local-port"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Host Port (1024–65535)
              </label>
              <input
                id="fixed-local-port"
                type="number"
                min={1024}
                max={65535}
                value={fixedPortInput}
                onChange={(e) => setFixedPortInput(e.target.value)}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono tabular-nums bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={strictBind}
              onChange={(e) => setStrictBind(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-[#1E3054] bg-[#081020] text-blue-600 focus:ring-blue-500 shrink-0"
            />
            <span>
              Bind LAN HTTP server strictly to Fixed IP (automatically keeps{' '}
              <code className="font-mono text-xs text-slate-200">127.0.0.1</code> active for
              the Desktop Host window)
            </span>
          </label>

          {fixedIpError && (
            <div className="px-3.5 py-2 text-xs text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg">
              {fixedIpError}
            </div>
          )}
          {fixedIpMessage && (
            <div className="px-3.5 py-2 text-xs text-emerald-200 bg-emerald-950/50 border border-emerald-900/70 rounded-lg">
              {fixedIpMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={fixedIpSaving}
              onClick={() => void handleResetFixedIp()}
              className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Reset to Auto
            </button>
            <button
              type="submit"
              disabled={fixedIpSaving}
              className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {fixedIpSaving ? 'Saving...' : 'Save Fixed IP'}
            </button>
          </div>
        </form>

        {/* Router DHCP Reservation & OS Static-IP Script Helper */}
        <div className="bg-[#081020] border border-[#1E3054] rounded-lg p-4 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-100">
                Router DHCP Reservation &amp; OS Static IP Helper
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Use these adapter values to reserve this IP in your router, or download an OS
                script to assign a static IPv4 address directly on this host machine.
              </p>
            </div>
            {effectiveMac && (
              <button
                type="button"
                onClick={() => void copyText(effectiveMac)}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {copiedUrl === effectiveMac ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedUrl === effectiveMac ? 'Copied MAC' : 'Copy MAC'}</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <div className="text-slate-400">Adapter MAC Address</div>
              <div className="font-mono tabular-nums text-slate-100 mt-0.5 break-all">
                {effectiveMac || 'Not detected'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Subnet Mask</div>
              <div className="font-mono tabular-nums text-slate-100 mt-0.5">
                {effectiveNetmask}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Suggested Gateway</div>
              <div className="font-mono tabular-nums text-slate-100 mt-0.5">
                {effectiveGateway || 'Check router'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Target LAN Address</div>
              <div className="font-mono tabular-nums text-slate-100 mt-0.5 break-all">
                {effectiveHelperIp
                  ? `${effectiveHelperIp}:${fixedPortInput || '3000'}`
                  : `Auto:${fixedPortInput || '3000'}`}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#1E3054]">
            <span className="text-xs text-slate-400 mr-1">Download OS Static-IP Script:</span>
            <button
              type="button"
              disabled={scriptDownloading !== null}
              onClick={() => void handleDownloadStaticScript('windows')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-blue-400" />
              <span>
                {scriptDownloading === 'windows' ? 'Downloading...' : 'Windows (.bat)'}
              </span>
            </button>
            <button
              type="button"
              disabled={scriptDownloading !== null}
              onClick={() => void handleDownloadStaticScript('macos')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-blue-400" />
              <span>
                {scriptDownloading === 'macos' ? 'Downloading...' : 'macOS (.command)'}
              </span>
            </button>
            <button
              type="button"
              disabled={scriptDownloading !== null}
              onClick={() => void handleDownloadStaticScript('linux')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-blue-400" />
              <span>{scriptDownloading === 'linux' ? 'Downloading...' : 'Linux (.sh)'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Two-Column Settings: Optional PIN Protection + Workspace Preferences */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {security.pinRequired ? (
                  <Lock className="w-4 h-4 text-blue-400" />
                ) : (
                  <Unlock className="w-4 h-4 text-slate-400" />
                )}
                <h3 className="text-sm font-semibold text-slate-50">
                  Optional LAN Access PIN
                </h3>
              </div>
              <span
                className={`text-xs font-medium ${
                  security.pinRequired ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {security.pinRequired ? 'Protected' : 'Open LAN'}
              </span>
            </div>

            <p className="text-sm text-slate-300">
              Require a shared PIN before teammates on the network can view files, queue
              print jobs, or join device presence.
            </p>

            {security.pinConfiguredViaEnv ? (
              <div className="px-4 py-3 text-sm text-slate-200 bg-[#081020] border border-[#1E3054] rounded-lg flex items-start gap-2.5">
                <Shield className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
                <span>
                  Access PIN is enforced via the server{' '}
                  <code className="font-mono text-xs text-blue-300">LOCALBRIDGE_PIN</code>{' '}
                  environment variable. Edit <code className="font-mono text-xs">.env</code>{' '}
                  or environment secrets to change or remove it.
                </span>
              </div>
            ) : (
              <form onSubmit={handleEnablePin} className="space-y-3">
                <div>
                  <label
                    htmlFor="config-pin"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    {security.pinRequired ? 'Set New PIN' : 'Create Workspace PIN'}
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <input
                      id="config-pin"
                      type="password"
                      value={newPin}
                      onChange={(e) => setNewPin(e.target.value)}
                      placeholder="4–32 characters"
                      className="flex-1 min-h-[42px] px-3.5 py-2 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={pinSaving}
                      className="min-h-[42px] px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
                    >
                      {security.pinRequired ? 'Update PIN' : 'Enable PIN'}
                    </button>
                  </div>
                </div>

                {security.pinRequired && (
                  <button
                    type="button"
                    disabled={pinSaving}
                    onClick={() => void handleDisablePin()}
                    className="text-xs font-medium text-red-400 hover:text-red-300"
                  >
                    Disable PIN protection
                  </button>
                )}
              </form>
            )}

            {pinError && (
              <div className="px-3.5 py-2 text-xs text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg">
                {pinError}
              </div>
            )}
            {pinMessage && (
              <div className="px-3.5 py-2 text-xs text-emerald-200 bg-emerald-950/50 border border-emerald-900/70 rounded-lg">
                {pinMessage}
              </div>
            )}
          </div>
        </div>

        <form
          onSubmit={handleSaveSettings}
          className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 flex flex-col justify-between space-y-5"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-50">
                Host Storage &amp; Workspace Identity
              </h3>
            </div>

            <div>
              <label
                htmlFor="host-display-name"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Hub Display Name
              </label>
              <input
                id="host-display-name"
                type="text"
                value={hostDisplayName}
                onChange={(e) => setHostDisplayName(e.target.value)}
                maxLength={64}
                className="w-full px-3.5 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label
                htmlFor="max-upload-mb"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Max Single File Upload Size (MB — up to 10,240 MB / 10 GB)
              </label>
              <input
                id="max-upload-mb"
                type="number"
                min={10}
                max={10240}
                value={maxFileSizeMb}
                onChange={(e) => setMaxFileSizeMb(e.target.value)}
                className="w-full px-3.5 py-2 text-sm font-mono tabular-nums bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="pt-2 flex items-center justify-end gap-3">
            {settingsSaved && (
              <span className="text-xs font-medium text-emerald-400">Saved</span>
            )}
            <button
              type="submit"
              disabled={settingsSaving}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg whitespace-nowrap"
            >
              {settingsSaving ? 'Saving...' : 'Save Host Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

