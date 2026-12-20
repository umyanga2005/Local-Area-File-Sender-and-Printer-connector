import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AppUpdateStatus,
  ConnectedDevice,
  ConnectionDiagnosticsResult,
  HostFileEntry,
  HostFsPickerResult,
  HostShare,
  HostShareBrowseResult,
  MobileApkUpdateInfo,
  MobileAppStatus,
  NetworkInterfaceInfo,
  PrintJob,
  PrinterTarget,
  SecurityStatus,
  SharedFile,
  SharedTextItem,
  WindowsAgentExeStatus,
  WorkspaceSnapshot,
  WsServerMessage,
} from '../types.ts';
import { detectClientOs, getOrCreateDeviceName } from '../utils/format.ts';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'locked';

export interface BrowserProbeResult {
  checkedAt: string;
  origin: string;
  apiOk: boolean;
  webRootOk: boolean;
  statusCode: number;
  latencyMs: number;
  detail: string;
}

export interface UploadTask {
  id: string;
  label: string;
  totalBytes: number;
  uploadedBytes: number;
  progress: number;
  speedBps: number;
  resumed: boolean;
  status: 'uploading' | 'paused' | 'completed' | 'error';
  error?: string;
}

interface InternalUploadController {
  file: File;
  uploadId?: string;
  paused: boolean;
  cancelled: boolean;
  abortController: AbortController | null;
}

const DEFAULT_CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB chunks for up to 10 GB transfers

async function readJsonSafe<T>(res: Response, fallbackError: string): Promise<T> {
  const raw = await res.text();
  const trimmed = raw.trim();
  if (!trimmed) {
    if (!res.ok) throw new Error(fallbackError);
    return {} as T;
  }
  if (trimmed.startsWith('<')) {
    throw new Error(
      'Server returned a web page instead of API data. Restart DragonGroup LocalBridge LAN on the host if you recently updated.'
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(res.ok ? 'Invalid response received from server.' : fallbackError);
  }
}

export function useLanWorkspace() {
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [deviceName, setDeviceNameState] = useState<string>(() => getOrCreateDeviceName());
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatus | null>(null);
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);
  const [diagnostics, setDiagnostics] = useState<ConnectionDiagnosticsResult | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState<boolean>(false);
  const [browserProbe, setBrowserProbe] = useState<BrowserProbeResult | null>(null);

  // Security-sensitive session token lives strictly in React memory (never localStorage)
  const tokenRef = useRef<string>('');
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const pingSentAtRef = useRef<number>(0);
  const deviceNameRef = useRef<string>(deviceName);
  const unmountedRef = useRef<boolean>(false);
  const uploadControllersRef = useRef<Map<string, InternalUploadController>>(new Map());

  useEffect(() => {
    deviceNameRef.current = deviceName;
  }, [deviceName]);

  const authHeaders = useCallback((): Record<string, string> => {
    return tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {};
  }, []);

  const fetchSecurityAndBootstrap = useCallback(async () => {
    try {
      const res = await fetch('/api/security/status', {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Unable to reach LAN server.');
      const sec = (await res.json()) as SecurityStatus;
      setSecurity(sec);
      if (sec.pinRequired && !sec.authenticated) {
        setConnectionState('locked');
        return false;
      }
      return true;
    } catch {
      // Transient LAN / restart interruptions are handled automatically by reconnecting state
      setConnectionState((prev) => (prev === 'locked' ? 'locked' : 'reconnecting'));
      return false;
    }
  }, [authHeaders]);

  const connectSocket = useCallback(() => {
    if (unmountedRef.current) return;
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) {
      wsRef.current.close();
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;
    setConnectionState((prev) => (prev === 'connected' ? 'reconnecting' : 'connecting'));

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptRef.current = 0;
      setReconnectAttempt(0);
      ws.send(
        JSON.stringify({
          type: 'hello',
          deviceName: deviceNameRef.current,
          osLabel: detectClientOs(),
          token: tokenRef.current || undefined,
        })
      );

      heartbeatTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          pingSentAtRef.current = performance.now();
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 10_000);
    };

    ws.onmessage = (event) => {
      let msg: WsServerMessage;
      try {
        msg = JSON.parse(event.data as string) as WsServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'pong') {
        if (pingSentAtRef.current > 0) {
          setLatencyMs(Math.max(1, Math.round(performance.now() - pingSentAtRef.current)));
        }
        return;
      }

      if (msg.type === 'error') {
        if (msg.message.toLowerCase().includes('authentication')) {
          setConnectionState('locked');
        } else {
          setBannerError(msg.message);
        }
        return;
      }

      if (msg.type === 'snapshot') {
        setSnapshot(msg.data);
        setSecurity(msg.data.security);
        if (msg.data.updateStatus) {
          setUpdateStatus(msg.data.updateStatus);
        }
        setConnectionState('connected');
        setBannerError(null);
        return;
      }

      if (msg.type === 'file:added') {
        setSnapshot((prev) => {
          if (!prev) return prev;
          if (prev.files.some((f) => f.id === msg.file.id)) return prev;
          return { ...prev, files: [msg.file, ...prev.files] };
        });
        return;
      }

      if (msg.type === 'file:deleted') {
        setSnapshot((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            files: prev.files.filter((f) => f.id !== msg.fileId),
          };
        });
        return;
      }

      if (msg.type === 'text:added') {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const existing = prev.textSnippets ?? [];
          if (existing.some((t) => t.id === msg.item.id)) return prev;
          return {
            ...prev,
            textSnippets: [msg.item, ...existing].slice(0, 200),
          };
        });
        return;
      }

      if (msg.type === 'text:deleted') {
        setSnapshot((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            textSnippets: (prev.textSnippets ?? []).filter(
              (t) => t.id !== msg.textId
            ),
          };
        });
        return;
      }

      if (msg.type === 'texts:cleared') {
        setSnapshot((prev) => (prev ? { ...prev, textSnippets: [] } : prev));
        return;
      }

      if (msg.type === 'devices:updated') {
        setSnapshot((prev) =>
          prev ? { ...prev, devices: msg.devices as ConnectedDevice[] } : prev
        );
        return;
      }

      if (msg.type === 'printers:updated') {
        setSnapshot((prev) =>
          prev ? { ...prev, printers: msg.printers as PrinterTarget[] } : prev
        );
        return;
      }

      if (msg.type === 'print:updated') {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const idx = prev.printJobs.findIndex((j) => j.id === msg.job.id);
          const nextJobs: PrintJob[] =
            idx >= 0
              ? prev.printJobs.map((j) => (j.id === msg.job.id ? msg.job : j))
              : [msg.job, ...prev.printJobs];
          return { ...prev, printJobs: nextJobs };
        });
        return;
      }

      if (msg.type === 'security:updated') {
        setSecurity(msg.security);
        setSnapshot((prev) => (prev ? { ...prev, security: msg.security } : prev));
        return;
      }

      if (msg.type === 'update:status') {
        setUpdateStatus(msg.status);
        setSnapshot((prev) => (prev ? { ...prev, updateStatus: msg.status } : prev));
        return;
      }

      if (msg.type === 'host-shares:updated') {
        setSnapshot((prev) =>
          prev ? { ...prev, hostShares: msg.hostShares } : prev
        );
      }
    };

    ws.onclose = () => {
      if (heartbeatTimerRef.current) {
        window.clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      if (unmountedRef.current) return;

      setConnectionState((prev) => (prev === 'locked' ? 'locked' : 'reconnecting'));
      const scheduleReconnect = () => {
        const attempt = reconnectAttemptRef.current + 1;
        reconnectAttemptRef.current = attempt;
        setReconnectAttempt(attempt);
        const delayMs = Math.min(1000 * Math.pow(1.6, Math.min(attempt, 5) - 1), 5000);
        reconnectTimerRef.current = window.setTimeout(async () => {
          if (unmountedRef.current) return;
          const canConnect = await fetchSecurityAndBootstrap();
          if (canConnect) {
            connectSocket();
          } else if (wsRef.current === ws) {
            scheduleReconnect();
          }
        }, delayMs);
      };
      scheduleReconnect();
    };
  }, [fetchSecurityAndBootstrap]);

  useEffect(() => {
    unmountedRef.current = false;
    const bootstrapWithRetry = async () => {
      if (unmountedRef.current) return;
      const ok = await fetchSecurityAndBootstrap();
      if (ok) {
        connectSocket();
      } else {
        reconnectTimerRef.current = window.setTimeout(() => {
          void bootstrapWithRetry();
        }, 2500);
      }
    };
    void bootstrapWithRetry();

    const onOnline = () => {
      void fetchSecurityAndBootstrap().then((ok) => {
        if (ok && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
          connectSocket();
        }
      });
    };
    window.addEventListener('online', onOnline);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('online', onOnline);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (heartbeatTimerRef.current) window.clearInterval(heartbeatTimerRef.current);
      wsRef.current?.close();
    };
  }, [connectSocket, fetchSecurityAndBootstrap]);

  const renameDevice = useCallback((nextName: string) => {
    const cleaned = nextName.trim().slice(0, 48);
    if (!cleaned) return;
    setDeviceNameState(cleaned);
    try {
      window.localStorage.setItem('localbridge_device_name', cleaned);
    } catch {
      // Ignore storage errors in restricted iframes
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'device:rename', deviceName: cleaned }));
    }
  }, []);

  const unlockWithPin = useCallback(
    async (pin: string, nextDeviceName?: string) => {
      if (nextDeviceName && nextDeviceName.trim()) {
        renameDevice(nextDeviceName);
      }
      const res = await fetch('/api/security/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = (await res.json()) as {
        token?: string;
        security?: SecurityStatus;
        error?: string;
      };
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Incorrect PIN.');
      }
      tokenRef.current = data.token;
      if (data.security) setSecurity(data.security);
      connectSocket();
    },
    [connectSocket, renameDevice]
  );

  const runChunkedUpload = useCallback(
    async (taskId: string) => {
      const ctrl = uploadControllersRef.current.get(taskId);
      if (!ctrl) return;
      const file = ctrl.file;

      setUploads((prev) =>
        prev.map((u) =>
          u.id === taskId ? { ...u, status: 'uploading', error: undefined } : u
        )
      );

      try {
        const fingerprint = `${file.name}::${file.size}::${file.lastModified}`;
        const initRes = await fetch('/api/uploads/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({
            fingerprint,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            totalBytes: file.size,
            chunkSize: DEFAULT_CHUNK_SIZE,
            deviceName: deviceNameRef.current,
          }),
        });

        const initData = (await initRes.json()) as {
          uploadId?: string;
          chunkSize?: number;
          totalChunks?: number;
          uploadedChunks?: number[];
          resumed?: boolean;
          error?: string;
        };

        if (!initRes.ok || !initData.uploadId) {
          throw new Error(initData.error || 'Could not initialize file upload.');
        }

        ctrl.uploadId = initData.uploadId;
        const chunkSize = initData.chunkSize || DEFAULT_CHUNK_SIZE;
        const totalChunks = initData.totalChunks || 1;
        const doneSet = new Set<number>(initData.uploadedChunks || []);

        const calcUploadedBytes = (): number => {
          let sum = 0;
          for (const idx of doneSet) {
            const start = idx * chunkSize;
            const end = Math.min(file.size, start + chunkSize);
            sum += Math.max(0, end - start);
          }
          return sum;
        };

        let uploadedBytes = calcUploadedBytes();
        setUploads((prev) =>
          prev.map((u) =>
            u.id === taskId
              ? {
                  ...u,
                  resumed: Boolean(initData.resumed && doneSet.size > 0),
                  uploadedBytes,
                  progress:
                    file.size === 0
                      ? 50
                      : Math.min(99, Math.round((uploadedBytes / file.size) * 100)),
                }
              : u
          )
        );

        for (let idx = 0; idx < totalChunks; idx++) {
          if (ctrl.cancelled || ctrl.paused) {
            return;
          }
          if (doneSet.has(idx)) continue;

          const start = idx * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const slice = file.slice(start, end);

          let chunkUploaded = false;
          let lastErr: Error | null = null;

          for (let attempt = 0; attempt < 4; attempt++) {
            if (ctrl.cancelled || ctrl.paused) return;
            const abortController = new AbortController();
            ctrl.abortController = abortController;
            const startedAt = performance.now();

            try {
              const chunkRes = await fetch(
                `/api/uploads/${encodeURIComponent(initData.uploadId)}/chunk?index=${idx}`,
                {
                  method: 'PUT',
                  headers: {
                    'Content-Type': 'application/octet-stream',
                    ...authHeaders(),
                  },
                  body: slice,
                  signal: abortController.signal,
                }
              );

              if (!chunkRes.ok) {
                const errPayload = (await chunkRes.json().catch(() => ({}))) as {
                  error?: string;
                };
                throw new Error(errPayload.error || `Chunk ${idx + 1} failed.`);
              }

              const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
              const speedBps = (end - start) / elapsedSec;
              doneSet.add(idx);
              uploadedBytes = calcUploadedBytes();
              const pct =
                file.size === 0
                  ? 99
                  : Math.min(99, Math.round((uploadedBytes / file.size) * 100));

              setUploads((prev) =>
                prev.map((u) =>
                  u.id === taskId
                    ? {
                        ...u,
                        uploadedBytes,
                        progress: pct,
                        speedBps,
                      }
                    : u
                )
              );
              chunkUploaded = true;
              break;
            } catch (err) {
              if (abortController.signal.aborted) {
                return;
              }
              lastErr = err instanceof Error ? err : new Error('Chunk transfer failed.');
              await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
          }

          if (!chunkUploaded) {
            throw lastErr || new Error('Upload interrupted.');
          }
        }

        if (ctrl.cancelled || ctrl.paused) return;

        const completeRes = await fetch(
          `/api/uploads/${encodeURIComponent(initData.uploadId)}/complete`,
          {
            method: 'POST',
            headers: authHeaders(),
          }
        );
        const completeData = (await completeRes.json().catch(() => ({}))) as {
          error?: string;
        };
        if (!completeRes.ok) {
          throw new Error(completeData.error || 'Could not finalize uploaded file.');
        }

        uploadControllersRef.current.delete(taskId);
        setUploads((prev) =>
          prev.map((u) =>
            u.id === taskId
              ? {
                  ...u,
                  uploadedBytes: file.size,
                  progress: 100,
                  status: 'completed',
                }
              : u
          )
        );
        window.setTimeout(() => {
          setUploads((prev) => prev.filter((u) => u.id !== taskId));
        }, 3500);
      } catch (err) {
        if (ctrl.cancelled || ctrl.paused) return;
        setUploads((prev) =>
          prev.map((u) =>
            u.id === taskId
              ? {
                  ...u,
                  status: 'error',
                  error: err instanceof Error ? err.message : 'Upload failed.',
                }
              : u
          )
        );
      }
    },
    [authHeaders]
  );

  const uploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const createdTasks: string[] = [];
      for (const file of files) {
        const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        uploadControllersRef.current.set(taskId, {
          file,
          paused: false,
          cancelled: false,
          abortController: null,
        });
        createdTasks.push(taskId);

        setUploads((prev) => [
          {
            id: taskId,
            label: file.name,
            totalBytes: file.size,
            uploadedBytes: 0,
            progress: 0,
            speedBps: 0,
            resumed: false,
            status: 'uploading',
          },
          ...prev,
        ]);
      }

      // Process files sequentially so 10 GB transfers maximize LAN bandwidth cleanly
      for (const taskId of createdTasks) {
        await runChunkedUpload(taskId);
      }
    },
    [runChunkedUpload]
  );

  const pauseUpload = useCallback((taskId: string) => {
    const ctrl = uploadControllersRef.current.get(taskId);
    if (!ctrl) return;
    ctrl.paused = true;
    ctrl.abortController?.abort();
    setUploads((prev) =>
      prev.map((u) =>
        u.id === taskId ? { ...u, status: 'paused', speedBps: 0 } : u
      )
    );
  }, []);

  const resumeUpload = useCallback(
    (taskId: string) => {
      const ctrl = uploadControllersRef.current.get(taskId);
      if (!ctrl) return;
      ctrl.paused = false;
      ctrl.cancelled = false;
      void runChunkedUpload(taskId);
    },
    [runChunkedUpload]
  );

  const cancelUpload = useCallback(
    async (taskId: string) => {
      const ctrl = uploadControllersRef.current.get(taskId);
      if (ctrl) {
        ctrl.cancelled = true;
        ctrl.abortController?.abort();
        if (ctrl.uploadId) {
          await fetch(`/api/uploads/${encodeURIComponent(ctrl.uploadId)}`, {
            method: 'DELETE',
            headers: authHeaders(),
          }).catch(() => {});
        }
        uploadControllersRef.current.delete(taskId);
      }
      setUploads((prev) => prev.filter((u) => u.id !== taskId));
    },
    [authHeaders]
  );

  const downloadFile = useCallback(
    async (file: SharedFile) => {
      const res = await fetch(`/api/files/${file.id}/download-ticket`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Could not authorize download.');
      const { ticket } = (await res.json()) as { ticket: string };
      const a = document.createElement('a');
      a.href = `/api/files/${file.id}/download?ticket=${encodeURIComponent(ticket)}`;
      a.download = file.originalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    [authHeaders]
  );

  const downloadVaultFilesZip = useCallback(
    async (fileIds: string[]) => {
      const res = await fetch('/api/files/download-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ fileIds }),
      });
      if (!res.ok) {
        const errData = await readJsonSafe<{ error?: string }>(
          res,
          'Could not create Vault ZIP archive.'
        ).catch(() => ({ error: 'Could not create Vault ZIP archive.' }));
        throw new Error(errData.error || 'Could not create Vault ZIP archive.');
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/i);
      const filename = match?.[1] || 'LocalBridge-Vault-Files.zip';
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    },
    [authHeaders]
  );

  const fetchPreviewBlobUrl = useCallback(
    async (file: SharedFile): Promise<{ url: string; textContent?: string }> => {
      const res = await fetch(`/api/files/${file.id}/download?inline=1`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Failed to load preview.');
      const mime = (file.mimeType || '').toLowerCase();
      const isText =
        mime.startsWith('text/') ||
        ['txt', 'md', 'csv', 'json', 'xml', 'yaml', 'yml', 'log', 'ini', 'conf'].includes(
          file.extension
        );
      if (isText) {
        const text = await res.text();
        return { url: '', textContent: text.slice(0, 120_000) };
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      return { url };
    },
    [authHeaders]
  );

  const deleteFile = useCallback(
    async (fileId: string) => {
      const res = await fetch(`/api/files/${fileId}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || 'Failed to delete file.');
      }
    },
    [authHeaders]
  );

  const shareTextSnippet = useCallback(
    async (text: string, title?: string): Promise<SharedTextItem> => {
      const res = await fetch('/api/texts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Name': deviceName,
          ...authHeaders(),
        },
        body: JSON.stringify({
          text,
          title: title?.trim() || undefined,
          deviceName,
        }),
      });
      const data = await readJsonSafe<{ item?: SharedTextItem; error?: string }>(
        res,
        'Failed to share text snippet.'
      );
      if (!res.ok || !data.item) {
        throw new Error(data.error || 'Failed to share text snippet.');
      }
      const createdItem = data.item;
      setSnapshot((prev) => {
        if (!prev) return prev;
        const existing = prev.textSnippets ?? [];
        if (existing.some((t) => t.id === createdItem.id)) return prev;
        return {
          ...prev,
          textSnippets: [createdItem, ...existing].slice(0, 200),
        };
      });
      return createdItem;
    },
    [authHeaders, deviceName]
  );

  const deleteTextSnippet = useCallback(
    async (textId: string) => {
      const res = await fetch(`/api/texts/${encodeURIComponent(textId)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!res.ok) {
        const d = await readJsonSafe<{ error?: string }>(
          res,
          'Failed to delete text snippet.'
        );
        throw new Error(d.error || 'Failed to delete text snippet.');
      }
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              textSnippets: (prev.textSnippets ?? []).filter((t) => t.id !== textId),
            }
          : prev
      );
    },
    [authHeaders]
  );

  const clearTextSnippets = useCallback(async () => {
    const res = await fetch('/api/texts', {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const d = await readJsonSafe<{ error?: string }>(
        res,
        'Failed to clear shared text feed.'
      );
      throw new Error(d.error || 'Failed to clear shared text feed.');
    }
    setSnapshot((prev) => (prev ? { ...prev, textSnippets: [] } : prev));
  }, [authHeaders]);

  const rescanPrinters = useCallback(async () => {
    const res = await fetch('/api/printers/rescan', {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error('Printer scan failed.');
    const data = (await res.json()) as {
      printers: PrinterTarget[];
      osSpoolerAvailable: boolean;
      osSpoolerMessage: string;
    };
    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            printers: data.printers,
            osSpoolerAvailable: data.osSpoolerAvailable,
            osSpoolerMessage: data.osSpoolerMessage,
          }
        : prev
    );
  }, [authHeaders]);

  const addNetworkPrinter = useCallback(
    async (payload: {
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
      duplex?: boolean;
      color?: boolean;
    }) => {
      const res = await fetch('/api/printers/network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { printers?: PrinterTarget[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not add printer.');
      if (data.printers) {
        setSnapshot((prev) => (prev ? { ...prev, printers: data.printers! } : prev));
      }
    },
    [authHeaders]
  );

  const probePrinter = useCallback(
    async (printerId: string) => {
      await fetch(`/api/printers/${encodeURIComponent(printerId)}/probe`, {
        method: 'POST',
        headers: authHeaders(),
      });
    },
    [authHeaders]
  );

  const deletePrinter = useCallback(
    async (printerId: string) => {
      const res = await fetch(`/api/printers/${encodeURIComponent(printerId)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Could not remove printer.');
    },
    [authHeaders]
  );

  const configurePrinterGateway = useCallback(
    async (
      printerId: string,
      payload: {
        regenerateToken?: boolean;
        rawEnabled?: boolean;
        rawPort?: number;
      }
    ): Promise<PrinterTarget | undefined> => {
      const res = await fetch(
        `/api/printers/${encodeURIComponent(printerId)}/gateway`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify(payload),
        }
      );
      const data = await readJsonSafe<{
        printer?: PrinterTarget;
        printers?: PrinterTarget[];
        error?: string;
      }>(res, 'Could not update printer gateway.');
      if (!res.ok) throw new Error(data.error || 'Could not update printer gateway.');
      if (data.printers) {
        setSnapshot((prev) =>
          prev ? { ...prev, printers: data.printers! } : prev
        );
      }
      return data.printer;
    },
    [authHeaders]
  );

  const downloadPrinterSetupScript = useCallback(
    async (
      printerId: string,
      osTarget: 'windows' | 'macos' | 'linux',
      hostAuthority?: string
    ) => {
      const params = new URLSearchParams({ os: osTarget });
      if (hostAuthority) params.set('host', hostAuthority);
      const res = await fetch(
        `/api/printers/${encodeURIComponent(printerId)}/setup-script?${params.toString()}`,
        { headers: authHeaders() }
      );
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Failed to download setup script.');
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/i);
      const fallbackExt =
        osTarget === 'windows' ? 'bat' : osTarget === 'macos' ? 'command' : 'sh';
      const filename = match?.[1] || `localbridge-printer-${osTarget}.${fallbackExt}`;
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    [authHeaders]
  );

  const submitPrintJob = useCallback(
    async (payload: {
      fileId?: string;
      hostShareId?: string;
      hostRelativePath?: string;
      printerId: string;
      copies: number;
      orientation: 'portrait' | 'landscape';
      duplex: 'simplex' | 'long-edge' | 'short-edge';
      colorMode: 'color' | 'monochrome';
    }) => {
      const res = await fetch('/api/print-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          ...payload,
          submittedBy: deviceNameRef.current,
        }),
      });
      const data = (await res.json()) as { job?: PrintJob; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to queue print job.');
      return data.job;
    },
    [authHeaders]
  );

  const browseHostFilesystem = useCallback(
    async (dirPath?: string, agentId?: string): Promise<HostFsPickerResult> => {
      const params = new URLSearchParams();
      if (dirPath) params.set('path', dirPath);
      if (agentId) params.set('agentId', agentId);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await fetch(`/api/host-fs/browse${qs}`, {
        headers: authHeaders(),
      });
      const data = await readJsonSafe<HostFsPickerResult & { error?: string }>(
        res,
        'Could not browse folder.'
      );
      if (!res.ok) throw new Error(data.error || 'Could not browse folder.');
      return data;
    },
    [authHeaders]
  );

  const linkHostShare = useCallback(
    async (
      folderPath: string,
      label?: string,
      target?: {
        sourceKind: 'host' | 'remote-agent';
        agentClientId?: string;
        machineName?: string;
      }
    ): Promise<HostShare> => {
      const res = await fetch('/api/host-shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          path: folderPath,
          label,
          deviceName: deviceNameRef.current,
          sourceKind: target?.sourceKind || 'host',
          agentClientId: target?.agentClientId,
          machineName: target?.machineName,
        }),
      });
      const data = await readJsonSafe<{
        share?: HostShare;
        hostShares?: HostShare[];
        error?: string;
      }>(res, 'Could not link folder.');
      if (!res.ok || !data.share) {
        throw new Error(data.error || 'Could not link folder.');
      }
      if (data.hostShares) {
        setSnapshot((prev) =>
          prev ? { ...prev, hostShares: data.hostShares! } : prev
        );
      }
      return data.share;
    },
    [authHeaders]
  );

  const unlinkHostShare = useCallback(
    async (shareId: string) => {
      const res = await fetch(`/api/host-shares/${encodeURIComponent(shareId)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await readJsonSafe<{ hostShares?: HostShare[]; error?: string }>(
        res,
        'Could not unlink folder.'
      );
      if (!res.ok) throw new Error(data.error || 'Could not unlink folder.');
      if (data.hostShares) {
        setSnapshot((prev) =>
          prev ? { ...prev, hostShares: data.hostShares! } : prev
        );
      }
    },
    [authHeaders]
  );

  const browseHostShare = useCallback(
    async (shareId: string, relativePath = ''): Promise<HostShareBrowseResult> => {
      const qs = relativePath ? `?path=${encodeURIComponent(relativePath)}` : '';
      const res = await fetch(
        `/api/host-shares/${encodeURIComponent(shareId)}/browse${qs}`,
        { headers: authHeaders() }
      );
      const data = await readJsonSafe<HostShareBrowseResult & { error?: string }>(
        res,
        'Could not list folder contents.'
      );
      if (!res.ok) throw new Error(data.error || 'Could not list folder contents.');
      return data;
    },
    [authHeaders]
  );

  const downloadHostFile = useCallback(
    async (file: HostFileEntry) => {
      const res = await fetch(
        `/api/host-shares/${encodeURIComponent(file.shareId)}/download-ticket`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ path: file.relativePath }),
        }
      );
      const data = await readJsonSafe<{ ticket?: string; error?: string }>(
        res,
        'Could not authorize host file download.'
      );
      if (!res.ok || !data.ticket) {
        throw new Error(data.error || 'Could not authorize host file download.');
      }
      const a = document.createElement('a');
      a.href = `/api/host-shares/${encodeURIComponent(file.shareId)}/download?path=${encodeURIComponent(file.relativePath)}&ticket=${encodeURIComponent(data.ticket)}`;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    [authHeaders]
  );

  const fetchHostPreviewBlobUrl = useCallback(
    async (file: HostFileEntry): Promise<{ url: string; textContent?: string }> => {
      const res = await fetch(
        `/api/host-shares/${encodeURIComponent(file.shareId)}/download?path=${encodeURIComponent(file.relativePath)}&inline=1`,
        { headers: authHeaders() }
      );
      if (!res.ok) throw new Error('Failed to load host file preview.');
      const mime = (file.mimeType || '').toLowerCase();
      const isText =
        mime.startsWith('text/') ||
        ['txt', 'md', 'csv', 'json', 'xml', 'yaml', 'yml', 'log', 'ini', 'conf'].includes(
          file.extension
        );
      if (isText) {
        const text = await res.text();
        return { url: '', textContent: text.slice(0, 120_000) };
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      return { url };
    },
    [authHeaders]
  );

  const downloadHostFilesZip = useCallback(
    async (shareId: string, paths: string[], shareLabel?: string) => {
      const res = await fetch(
        `/api/host-shares/${encodeURIComponent(shareId)}/download-zip`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ paths }),
        }
      );
      if (!res.ok) {
        const errData = await readJsonSafe<{ error?: string }>(
          res,
          'Could not create ZIP archive.'
        ).catch(() => ({ error: 'Could not create ZIP archive.' }));
        throw new Error(errData.error || 'Could not create ZIP archive.');
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/i);
      const safeFallback = (shareLabel || 'shared-folder')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const filename = match?.[1] || `${safeFallback || 'shared-folder'}-files.zip`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    },
    [authHeaders]
  );

  const downloadAgentScript = useCallback(async () => {
    const res = await fetch('/api/agent/script', { headers: authHeaders() });
    if (!res.ok) throw new Error('Failed to download Print Bridge script.');
    const text = await res.text();
    const blob = new Blob([text], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'localbridge-print-agent.mjs';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [authHeaders]);

  const downloadWindowsAgentSetup = useCallback(
    async (pairingToken?: string) => {
      const qs = pairingToken ? `?token=${encodeURIComponent(pairingToken)}` : '';
      const res = await fetch(`/api/agent/windows-setup${qs}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Failed to download Windows Print Agent auto-setup.');
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'localbridge-agent-setup-windows.bat';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    },
    [authHeaders]
  );

  const downloadAllWindowsPrintersScript = useCallback(
    async (hostAuthority?: string) => {
      const qs = hostAuthority ? `?host=${encodeURIComponent(hostAuthority)}` : '';
      const res = await fetch(`/api/printers/windows-setup-all${qs}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Failed to download all-printers Windows script.');
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/i);
      const filename = match?.[1] || 'DragonGroup-All-Shared-Printers-windows.bat';
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    },
    [authHeaders]
  );

  const generateAgentToken = useCallback(async (): Promise<string> => {
    const res = await fetch('/api/agent/token', {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = (await res.json()) as { token?: string; error?: string };
    if (!res.ok || !data.token) {
      throw new Error(data.error || 'Could not generate pairing token.');
    }
    return data.token;
  }, [authHeaders]);

  const downloadInstaller = useCallback(
    async (osTarget: 'linux' | 'macos' | 'windows') => {
      const res = await fetch(`/api/installers/${osTarget}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Failed to download installer.');
      const text = await res.text();
      const filename =
        osTarget === 'linux'
          ? 'install-linux.sh'
          : osTarget === 'macos'
            ? 'install-macos.command'
            : 'install-windows.bat';
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    [authHeaders]
  );

  const checkWindowsAgentExeStatus = useCallback(async (): Promise<WindowsAgentExeStatus> => {
    const res = await fetch('/api/agent/windows-exe-status', {
      headers: authHeaders(),
    });
    const data = await readJsonSafe<WindowsAgentExeStatus & { error?: string }>(
      res,
      'Could not check Windows Print Agent (.exe) availability.'
    );
    if (!res.ok) {
      throw new Error(
        data.error || 'Could not check Windows Print Agent (.exe) availability.'
      );
    }
    return data;
  }, [authHeaders]);

  const downloadWindowsAgentExe = useCallback(async () => {
    const res = await fetch('/api/agent/windows-exe', {
      headers: authHeaders(),
    });
    if (!res.ok) {
      const errData = await readJsonSafe<{ error?: string }>(
        res,
        'Windows Print Agent (.exe) could not be downloaded.'
      ).catch(() => ({ error: 'Windows Print Agent (.exe) could not be downloaded.' }));
      throw new Error(
        errData.error || 'Windows Print Agent (.exe) could not be downloaded.'
      );
    }
    const disp = res.headers.get('Content-Disposition') || '';
    const match = disp.match(/filename="([^"]+)"/i);
    const filename =
      match?.[1] || 'DragonGroup-LocalBridge-PrintAgent-1.2.5-win-x64-Setup.exe';
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, [authHeaders]);

  const downloadUserGuide = useCallback(
    async (docType: 'guide' | 'manual' | 'airprint' = 'guide') => {
      const qs =
        docType === 'airprint'
          ? 'doc=airprint&download=1'
          : docType === 'manual'
            ? 'doc=manual&download=1'
            : 'download=1';
      const res = await fetch(`/api/docs/guide?${qs}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Failed to download documentation.');
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        docType === 'airprint'
          ? 'APPLE_AIRPRINT_GUIDE.md'
          : docType === 'manual'
            ? 'USER_MANUAL.md'
            : 'USER_GUIDE.md';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    [authHeaders]
  );

  const fetchMobileAppStatus = useCallback(async (): Promise<MobileAppStatus> => {
    const res = await fetch('/api/mobile-app/status', {
      headers: authHeaders(),
    });
    const data = await readJsonSafe<MobileAppStatus & { error?: string }>(
      res,
      'Could not load Android app package status.'
    );
    if (!res.ok) {
      throw new Error(data.error || 'Could not load Android app package status.');
    }
    return data;
  }, [authHeaders]);

  const checkMobileApkUpdates = useCallback(
    async (currentVersion?: string): Promise<MobileApkUpdateInfo> => {
      const qs = currentVersion
        ? `?currentVersion=${encodeURIComponent(currentVersion)}`
        : '';
      const res = await fetch(`/api/mobile-app/update-check${qs}`, {
        headers: authHeaders(),
      });
      const data = await readJsonSafe<MobileApkUpdateInfo & { error?: string }>(
        res,
        'Could not check GitHub for Android APK updates.'
      );
      if (!res.ok) {
        throw new Error(data.error || 'Could not check GitHub for Android APK updates.');
      }
      return data;
    },
    [authHeaders]
  );

  const downloadRemoteApk = useCallback(async () => {
    const res = await fetch('/api/mobile-app/remote-apk', {
      headers: authHeaders(),
    });
    if (!res.ok) {
      const errData = await readJsonSafe<{ error?: string }>(
        res,
        'Could not download remote APK.'
      ).catch(() => ({ error: 'Could not download remote APK.' }));
      throw new Error(errData.error || 'Could not download remote APK.');
    }
    const disp = res.headers.get('Content-Disposition') || '';
    const match = disp.match(/filename="([^"]+)"/i);
    const filename = match?.[1] || 'DragonGroup-LocalBridge-LAN.apk';
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [authHeaders]);

  const downloadAndroidBundle = useCallback(async () => {
    const res = await fetch('/api/mobile-app/download', {
      headers: authHeaders(),
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'Failed to download Android app bundle.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'DragonGroup-LocalBridge-Android.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [authHeaders]);

  const downloadAndroidApk = useCallback(async () => {
    const res = await fetch('/api/mobile-app/apk', {
      headers: authHeaders(),
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'Compiled APK not found on host.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'DragonGroup-LocalBridge-LAN.apk';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [authHeaders]);

  const updatePinConfig = useCallback(
    async (enabled: boolean, pin?: string) => {
      const res = await fetch('/api/security/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ enabled, pin }),
      });
      const data = (await res.json()) as {
        token?: string;
        security?: SecurityStatus;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to update PIN settings.');
      tokenRef.current = data.token || '';
      if (data.security) setSecurity(data.security);
    },
    [authHeaders]
  );

  const updateWorkspaceSettings = useCallback(
    async (hostDisplayName: string, maxFileSizeMb: number) => {
      const res = await fetch('/api/security/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ hostDisplayName, maxFileSizeMb }),
      });
      const data = (await res.json()) as SecurityStatus & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to save settings.');
      setSecurity(data);
    },
    [authHeaders]
  );

  const toggleAutoSharePrinters = useCallback(
    async (enabled: boolean) => {
      const res = await fetch('/api/security/auto-share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ enabled }),
      });
      const data = await readJsonSafe<{
        security?: SecurityStatus;
        printers?: PrinterTarget[];
        mdnsActive?: boolean;
        mdnsHostname?: string;
        error?: string;
      }>(res, 'Could not update auto-share setting.');
      if (!res.ok) throw new Error(data.error || 'Could not update auto-share setting.');
      if (data.security) setSecurity(data.security);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              security: data.security || prev.security,
              printers: data.printers || prev.printers,
              mdnsActive: data.mdnsActive ?? prev.mdnsActive,
              mdnsHostname: data.mdnsHostname ?? prev.mdnsHostname,
            }
          : prev
      );
    },
    [authHeaders]
  );

  const updateFixedIpConfig = useCallback(
    async (payload: {
      fixedLocalIp?: string;
      fixedPort?: number;
      strictBindFixedIp?: boolean;
      clear?: boolean;
    }) => {
      const res = await fetch('/api/security/fixed-ip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(payload),
      });
      const data = await readJsonSafe<{
        security?: SecurityStatus;
        networkInterfaces?: NetworkInterfaceInfo[];
        error?: string;
      }>(res, 'Could not update Fixed Local IP configuration.');
      if (!res.ok) {
        throw new Error(data.error || 'Could not update Fixed Local IP configuration.');
      }
      if (data.security) setSecurity(data.security);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              security: data.security || prev.security,
              networkInterfaces: data.networkInterfaces || prev.networkInterfaces,
            }
          : prev
      );
      return data;
    },
    [authHeaders]
  );

  const downloadStaticIpScript = useCallback(
    async (opts: {
      osTarget: 'windows' | 'macos' | 'linux';
      ip?: string;
      netmask?: string;
      gateway?: string;
      iface?: string;
    }) => {
      const params = new URLSearchParams({ os: opts.osTarget });
      if (opts.ip) params.set('ip', opts.ip);
      if (opts.netmask) params.set('netmask', opts.netmask);
      if (opts.gateway) params.set('gateway', opts.gateway);
      if (opts.iface) params.set('iface', opts.iface);
      const res = await fetch(`/api/security/static-ip-script?${params.toString()}`, {
        headers: authHeaders(),
      });
      if (!res.ok) {
        const errData = await readJsonSafe<{ error?: string }>(
          res,
          'Could not generate static IP script.'
        ).catch(() => ({ error: 'Could not generate static IP script.' }));
        throw new Error(errData.error || 'Could not generate static IP script.');
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/i);
      const fallbackExt =
        opts.osTarget === 'windows' ? 'bat' : opts.osTarget === 'macos' ? 'command' : 'sh';
      const filename = match?.[1] || `localbridge-static-ip.${fallbackExt}`;
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    },
    [authHeaders]
  );

  const checkForUpdates = useCallback(async () => {
    const res = await fetch('/api/system/check-update', {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await readJsonSafe<{ status?: AppUpdateStatus; error?: string }>(
      res,
      'Could not check GitHub for updates.'
    );
    if (!res.ok) throw new Error(data.error || 'Could not check GitHub for updates.');
    if (data.status) setUpdateStatus(data.status);
    return data.status;
  }, [authHeaders]);

  const saveGitHubToken = useCallback(
    async (token: string) => {
      const res = await fetch('/api/system/github-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ token }),
      });
      const data = await readJsonSafe<{ status?: AppUpdateStatus; error?: string }>(
        res,
        'Could not save GitHub token.'
      );
      if (!res.ok) throw new Error(data.error || 'Could not save GitHub token.');
      if (data.status) setUpdateStatus(data.status);
      return data.status;
    },
    [authHeaders]
  );

  const applyUpdate = useCallback(async () => {
    const res = await fetch('/api/system/apply-update', {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await readJsonSafe<{
      ok?: boolean;
      status?: AppUpdateStatus;
      error?: string;
    }>(res, 'Could not start automatic update.');
    if (!res.ok) {
      throw new Error(data.error || 'Could not start automatic update.');
    }
    if (data.status) setUpdateStatus(data.status);
  }, [authHeaders]);

  const runConnectionDiagnostics = useCallback(async () => {
    setDiagnosticsLoading(true);
    try {
      const probeStarted = performance.now();
      const [diagRes, rootRes, healthRes] = await Promise.all([
        fetch('/api/diagnostics/connection', { headers: authHeaders() }),
        fetch('/', { cache: 'no-store' }).catch(() => null),
        fetch('/api/health', { cache: 'no-store' }).catch(() => null),
      ]);
      const probeLatency = Math.max(1, Math.round(performance.now() - probeStarted));

      const rootHtml = rootRes ? await rootRes.text().catch(() => '') : '';
      const webRootOk = Boolean(
        rootRes && rootRes.ok && /<(html|!doctype|div)/i.test(rootHtml)
      );
      const apiOk = Boolean(healthRes && healthRes.ok);
      setBrowserProbe({
        checkedAt: new Date().toISOString(),
        origin: window.location.origin,
        apiOk,
        webRootOk,
        statusCode: rootRes?.status ?? 0,
        latencyMs: probeLatency,
        detail: webRootOk
          ? `Browser verified GET / (HTTP ${rootRes?.status ?? 200} HTML) and /api/health in ${probeLatency}ms.`
          : `GET / returned HTTP ${rootRes?.status ?? 0} (${rootHtml.slice(0, 80) || 'no response'}).`,
      });

      const data = await readJsonSafe<ConnectionDiagnosticsResult & { error?: string }>(
        diagRes,
        'Could not load LAN connection diagnostics.'
      );
      if (!diagRes.ok) {
        throw new Error(data.error || 'Could not load LAN connection diagnostics.');
      }
      setDiagnostics(data);
      return data;
    } finally {
      setDiagnosticsLoading(false);
    }
  }, [authHeaders]);

  const retryConnectionNow = useCallback(async () => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptRef.current = 0;
    setReconnectAttempt(0);
    const ok = await fetchSecurityAndBootstrap();
    if (ok) {
      connectSocket();
    }
  }, [connectSocket, fetchSecurityAndBootstrap]);

  return {
    connectionState,
    reconnectAttempt,
    latencyMs,
    deviceName,
    renameDevice,
    snapshot,
    security,
    updateStatus,
    diagnostics,
    diagnosticsLoading,
    browserProbe,
    uploads,
    bannerError,
    clearBannerError: () => setBannerError(null),
    getAuthHeaders: authHeaders,
    unlockWithPin,
    retryConnectionNow,
    runConnectionDiagnostics,
    uploadFiles,
    pauseUpload,
    resumeUpload,
    cancelUpload,
    downloadFile,
    downloadVaultFilesZip,
    fetchPreviewBlobUrl,
    deleteFile,
    shareTextSnippet,
    deleteTextSnippet,
    clearTextSnippets,
    browseHostFilesystem,
    linkHostShare,
    unlinkHostShare,
    browseHostShare,
    downloadHostFile,
    downloadHostFilesZip,
    fetchHostPreviewBlobUrl,
    rescanPrinters,
    addNetworkPrinter,
    probePrinter,
    deletePrinter,
    configurePrinterGateway,
    downloadPrinterSetupScript,
    submitPrintJob,
    downloadAgentScript,
    downloadWindowsAgentSetup,
    checkWindowsAgentExeStatus,
    downloadWindowsAgentExe,
    downloadAllWindowsPrintersScript,
    generateAgentToken,
    downloadInstaller,
    downloadUserGuide,
    fetchMobileAppStatus,
    checkMobileApkUpdates,
    downloadRemoteApk,
    downloadAndroidBundle,
    downloadAndroidApk,
    updatePinConfig,
    updateWorkspaceSettings,
    toggleAutoSharePrinters,
    updateFixedIpConfig,
    downloadStaticIpScript,
    checkForUpdates,
    saveGitHubToken,
    applyUpdate,
  };
}
