import type { FileCategory, PrinterSourceType } from '../types.ts';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 10 || exp === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exp]}`;
}

export function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function categoryLabel(category: FileCategory): string {
  switch (category) {
    case 'document':
      return 'Document';
    case 'image':
      return 'Image';
    case 'archive':
      return 'Archive';
    case 'media':
      return 'Media';
    case 'executable':
      return 'Installer';
    default:
      return 'File';
  }
}

export function printerSourceLabel(sourceType: PrinterSourceType): string {
  switch (sourceType) {
    case 'host-os-driver':
      return 'Host OS Driver';
    case 'remote-agent-driver':
      return 'Workstation USB Bridge';
    case 'network-raw-9100':
      return 'Network Raw 9100';
    case 'network-ipp':
      return 'Network IPP';
    case 'virtual-test':
      return 'Virtual Test Queue';
  }
}

export function detectClientOs(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad/i.test(ua)) return 'iOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Browser';
}

export function getOrCreateDeviceName(): string {
  if (typeof window === 'undefined') return 'LAN Workstation';
  const os = detectClientOs();
  const suffix = Math.floor(100 + Math.random() * 900);
  const generated = `${os}-${suffix}`;
  try {
    const key = 'localbridge_device_name';
    const saved = window.localStorage.getItem(key);
    if (saved && saved.trim()) return saved.trim();
    window.localStorage.setItem(key, generated);
  } catch {
    // Ignore storage access errors in restricted iframe contexts
  }
  return generated;
}

export function isPreviewableFile(mimeType: string, ext: string): boolean {
  const mime = (mimeType || '').toLowerCase();
  const e = (ext || '').toLowerCase();
  if (mime.startsWith('image/') || mime.startsWith('audio/') || mime.startsWith('video/')) {
    return true;
  }
  if (mime === 'application/pdf' || e === 'pdf') return true;
  if (
    mime.startsWith('text/') ||
    ['txt', 'md', 'csv', 'json', 'xml', 'yaml', 'yml', 'log', 'ini', 'conf'].includes(e)
  ) {
    return true;
  }
  return false;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to textarea copy for non-HTTPS LAN origins
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    textarea.remove();
  }
  return copied;
}
