import React, { useState } from 'react';
import { Check, Laptop, Monitor, Printer, Wifi } from 'lucide-react';
import type { ConnectedDevice } from '../types.ts';
import type { ConnectionState } from '../hooks/useLanWorkspace.ts';
import { formatClockTime, formatRelativeTime } from '../utils/format.ts';

interface DevicesViewProps {
  devices: ConnectedDevice[];
  currentDeviceName: string;
  connectionState: ConnectionState;
  latencyMs: number | null;
  onRenameDevice: (nextName: string) => void;
}

export function DevicesView({
  devices,
  currentDeviceName,
  connectionState,
  latencyMs,
  onRenameDevice,
}: DevicesViewProps) {
  const [draftName, setDraftName] = useState(currentDeviceName);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftName.trim()) return;
    onRenameDevice(draftName.trim());
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2000);
  };

  return (
    <div className="space-y-6">
      {/* This Device Identity & Heartbeat Health */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-50">
              This Workstation Session
            </h2>
          </div>
          <p className="text-sm text-slate-300 tabular-nums">
            Connection:{' '}
            <span className="font-medium text-slate-50 capitalize">
              {connectionState}
            </span>
            {latencyMs !== null && (
              <>
                <span aria-hidden="true"> · </span>
                <span>Heartbeat RTT {latencyMs} ms</span>
              </>
            )}
            <span aria-hidden="true"> · </span>
            <span>Auto-reconnect enabled</span>
          </p>
        </div>

        <form onSubmit={handleSave} className="flex items-center gap-2.5">
          <label htmlFor="this-device-name" className="sr-only">
            This device display name
          </label>
          <input
            id="this-device-name"
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            maxLength={48}
            className="w-56 px-3.5 py-2 text-sm bg-[#081020] border border-[#1E3054] rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {savedNotice ? <Check className="w-4 h-4" /> : null}
            <span>{savedNotice ? 'Updated' : 'Rename Device'}</span>
          </button>
        </form>
      </div>

      {/* Live Connected LAN Peers */}
      <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1E3054] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-50">
            Active LAN Machines ({devices.length})
          </h3>
          <span className="text-xs text-slate-400">
            15-second keepalive heartbeat active
          </span>
        </div>

        {devices.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-400">
            Waiting for LAN heartbeat sync...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#1E3054] bg-[#081020]/70 text-xs font-medium text-slate-400">
                  <th className="py-3 px-5">Machine Name</th>
                  <th className="py-3 px-4">Role &amp; OS</th>
                  <th className="py-3 px-4">LAN IP Address</th>
                  <th className="py-3 px-4">Connected</th>
                  <th className="py-3 px-5 text-right">Last Heartbeat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E3054] text-sm">
                {devices.map((device) => (
                  <tr
                    key={device.clientId}
                    className="hover:bg-[#11203D]/60 transition-colors"
                  >
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-2.5">
                        {device.kind === 'print-bridge' ? (
                          <Printer className="w-4 h-4 text-blue-400 shrink-0" />
                        ) : device.osLabel === 'Windows' || device.osLabel === 'macOS' ? (
                          <Laptop className="w-4 h-4 text-slate-400 shrink-0" />
                        ) : (
                          <Monitor className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <span className="font-medium text-slate-100">
                          {device.deviceName}
                        </span>
                        {device.deviceName === currentDeviceName &&
                          device.kind === 'browser' && (
                            <span className="text-xs text-blue-400 font-medium">
                              (This device)
                            </span>
                          )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-300 whitespace-nowrap">
                      <span>
                        {device.kind === 'print-bridge'
                          ? `Print Bridge (${device.bridgedPrintersCount ?? 0} printers)`
                          : 'Web Client'}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>{device.osLabel}</span>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-200 whitespace-nowrap">
                      {device.ipAddress}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-400 tabular-nums whitespace-nowrap">
                      {formatRelativeTime(device.connectedAt)}
                    </td>
                    <td className="py-3.5 px-5 text-right text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {formatClockTime(device.lastHeartbeatAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
