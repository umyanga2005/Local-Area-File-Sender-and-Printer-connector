import React, { useState } from 'react';
import { Check, Copy, Lock, QrCode, Server, Shield, Smartphone, Unlock } from 'lucide-react';
import type { NetworkInterfaceInfo, SecurityStatus } from '../types.ts';

interface LanAccessViewProps {
  networkInterfaces: NetworkInterfaceInfo[];
  hostHostname: string;
  hostPlatform: string;
  security: SecurityStatus;
  onUpdatePin: (enabled: boolean, pin?: string) => Promise<void>;
  onUpdateSettings: (hostDisplayName: string, maxFileSizeMb: number) => Promise<void>;
  onOpenAndroidModal: () => void;
}

export function LanAccessView({
  networkInterfaces,
  hostHostname,
  hostPlatform,
  security,
  onUpdatePin,
  onUpdateSettings,
  onOpenAndroidModal,
}: LanAccessViewProps) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [newPin, setNewPin] = useState('');
  const [pinSaving, setPinSaving] = useState(false);
  const [pinMessage, setPinMessage] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);

  const [hostDisplayName, setHostDisplayName] = useState(security.hostDisplayName);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(String(security.maxFileSizeMb));
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);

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
            {networkInterfaces.map((iface) => (
              <div
                key={`${iface.name}-${iface.address}`}
                className="border border-[#1E3054] rounded-lg p-4 flex flex-col sm:flex-row items-start sm:items-center gap-4 bg-[#081020]"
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
                  <div className="text-xs text-slate-400">
                    Interface <span className="font-mono text-slate-200">{iface.name}</span>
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
            ))}
          </div>
        )}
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
