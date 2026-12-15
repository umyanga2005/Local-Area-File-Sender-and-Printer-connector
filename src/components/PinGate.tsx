import React, { useState } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { SYSTEM_BRAND_NAME } from '../constants/branding.ts';

interface PinGateProps {
  hostDisplayName: string;
  initialDeviceName: string;
  onUnlock: (pin: string, deviceName: string) => Promise<void>;
}

export function PinGate({
  hostDisplayName,
  initialDeviceName,
  onUnlock,
}: PinGateProps) {
  const [pin, setPin] = useState('');
  const [deviceName, setDeviceName] = useState(initialDeviceName);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim()) {
      setError('Enter the LAN access PIN to continue.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onUnlock(pin.trim(), deviceName.trim() || initialDeviceName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unlock workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#060B18] flex items-center justify-center px-4 py-8 sm:px-6 sm:py-12">
      <div className="w-full max-w-md bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 sm:p-8">
        <div className="flex items-center gap-3.5 mb-6">
          <img
            src="/pwa-192x192.png"
            alt={SYSTEM_BRAND_NAME}
            referrerPolicy="no-referrer"
            className="w-12 h-12 rounded-xl border border-[#1E3054] object-cover shrink-0 bg-[#081020]"
          />
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-slate-50 truncate">
              {hostDisplayName || SYSTEM_BRAND_NAME}
            </h1>
            <p className="text-sm text-slate-400">
              PIN protection enabled on this local network
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="lan-device-name"
              className="block text-sm font-medium text-slate-300 mb-1.5"
            >
              This Device Name
            </label>
            <input
              id="lan-device-name"
              type="text"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              maxLength={48}
              placeholder="e.g., FrontDesk-PC"
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          <div>
            <label
              htmlFor="lan-access-pin"
              className="block text-sm font-medium text-slate-300 mb-1.5"
            >
              Workspace Access PIN
            </label>
            <input
              id="lan-access-pin"
              type="password"
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Enter LAN PIN"
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm font-mono bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-sm text-red-200 bg-red-950/60 border border-red-900/70 rounded-lg"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            <span>{submitting ? 'Verifying...' : 'Unlock Local Workspace'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-[#1E3054] flex items-center gap-2 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-slate-500 shrink-0" />
          <span>Session stays active on your local network until revoked.</span>
        </div>
      </div>
    </div>
  );
}
