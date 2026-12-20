import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { SharedTextItem } from '../types.ts';
import { copyTextToClipboard, formatRelativeTime } from '../utils/format.ts';

interface TextShareViewProps {
  snippets: SharedTextItem[];
  deviceName: string;
  loading: boolean;
  onShareText: (text: string, title?: string) => Promise<SharedTextItem>;
  onDeleteText: (textId: string) => Promise<void>;
  onClearAllTexts: () => Promise<void>;
}

const URL_SPLIT_RE = /(https?:\/\/[^\s<>'"]+)/gi;
const COLLAPSE_THRESHOLD_CHARS = 480;
const COLLAPSE_THRESHOLD_LINES = 8;

function renderSafeLinkedText(text: string): React.ReactNode {
  const parts = text.split(URL_SPLIT_RE);
  return parts.map((part, idx) => {
    if (part && /^https?:\/\//i.test(part)) {
      let safeHref: string | null = null;
      try {
        const parsed = new URL(part);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          safeHref = parsed.toString();
        }
      } catch {
        safeHref = null;
      }
      if (safeHref) {
        return (
          <a
            key={`url-${idx}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-400 hover:text-blue-300 underline decoration-blue-500/50 underline-offset-2 break-all inline-flex items-baseline gap-0.5"
          >
            <span>{part}</span>
            <ExternalLink className="w-3 h-3 inline shrink-0 self-center" aria-hidden="true" />
          </a>
        );
      }
    }
    return <React.Fragment key={`txt-${idx}`}>{part}</React.Fragment>;
  });
}

function isLongSnippet(text: string): boolean {
  if (text.length > COLLAPSE_THRESHOLD_CHARS) return true;
  return text.split('\n').length > COLLAPSE_THRESHOLD_LINES;
}

function getPreviewExcerpt(text: string): string {
  const lines = text.split('\n');
  const slicedLines = lines.slice(0, COLLAPSE_THRESHOLD_LINES).join('\n');
  if (slicedLines.length <= COLLAPSE_THRESHOLD_CHARS) {
    return slicedLines;
  }
  return slicedLines.slice(0, COLLAPSE_THRESHOLD_CHARS);
}

export const TextShareView: React.FC<TextShareViewProps> = ({
  snippets,
  deviceName,
  loading,
  onShareText,
  onDeleteText,
  onClearAllTexts,
}) => {
  const [title, setTitle] = useState('');
  const [draftText, setDraftText] = useState('');
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const filteredSnippets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return snippets;
    return snippets.filter(
      (item) =>
        item.text.toLowerCase().includes(q) ||
        (item.title || '').toLowerCase().includes(q) ||
        item.createdByDevice.toLowerCase().includes(q)
    );
  }, [snippets, search]);

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const handleSubmit = async (rawOverride?: string) => {
    const payload = rawOverride !== undefined ? rawOverride : draftText;
    if (!payload.trim() || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      await onShareText(payload, title);
      if (rawOverride === undefined) {
        setDraftText('');
        setTitle('');
      }
      showNotice('Text shared live across your LAN.');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to share text snippet.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasteAndShare = async () => {
    setActionError(null);
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      textareaRef.current?.focus();
      setActionError(
        'Browser blocked automatic clipboard read on HTTP. Paste with Ctrl+V / long-press into the box above and click Share to Network.'
      );
      return;
    }
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText.trim()) {
        setActionError('Your clipboard is empty.');
        return;
      }
      setDraftText(clipText);
      await handleSubmit(clipText);
      setDraftText('');
      setTitle('');
    } catch {
      textareaRef.current?.focus();
      setActionError(
        'Clipboard read requires permission or HTTPS. Paste directly into the text box with Ctrl+V and click Share to Network.'
      );
    }
  };

  const handleCopy = async (item: SharedTextItem) => {
    setActionError(null);
    const ok = await copyTextToClipboard(item.text);
    if (ok) {
      setCopiedId(item.id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === item.id ? null : curr));
      }, 1800);
    } else {
      setActionError(
        'Could not copy automatically in this browser. Select the text inside the snippet and press Ctrl+C.'
      );
    }
  };

  const handleDownloadTxt = (item: SharedTextItem) => {
    const safeTitle = (item.title || 'shared-snippet')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .slice(0, 60);
    const blob = new Blob([item.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeTitle || 'snippet'}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2500);
  };

  const handleDelete = async (textId: string) => {
    setActionError(null);
    setDeletingId(textId);
    try {
      await onDeleteText(textId);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to delete snippet.'
      );
    } finally {
      setDeletingId((curr) => (curr === textId ? null : curr));
    }
  };

  const handleClearAll = async () => {
    setActionError(null);
    setClearingAll(true);
    try {
      await onClearAllTexts();
      setConfirmClearAll(false);
      showNotice('Cleared all shared text history.');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to clear shared text feed.'
      );
    } finally {
      setClearingAll(false);
    }
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-6">
      {/* Header & Summary */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold text-slate-50 tracking-tight">
            LAN Text &amp; Clipboard Share
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Paste links, notes, passwords, or commands from{' '}
            <span className="text-slate-200 font-medium">{deviceName}</span> and copy them on any connected PC or phone in real time.
          </p>
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
          {snippets.length} {snippets.length === 1 ? 'snippet' : 'snippets'} synced
        </div>
      </div>

      {/* Composer Card */}
      <section className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={100}
            placeholder="Optional label (e.g. Wi-Fi Key, Invoice Link, Terminal Command)"
            className="flex-1 min-h-[40px] px-3.5 py-2 text-sm bg-[#060B18] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handlePasteAndShare()}
            className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-slate-100 bg-[#11203D] hover:bg-[#172A4F] border border-[#1E3054] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <ClipboardPaste className="w-4 h-4 text-blue-400" />
            <span>Paste &amp; Share</span>
          </button>
        </div>

        <textarea
          ref={textareaRef}
          rows={4}
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          maxLength={65536}
          placeholder="Type or paste any text, URL, or code snippet to share across the local network..."
          className="w-full px-3.5 py-3 text-sm font-mono bg-[#060B18] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 resize-y min-h-[108px]"
        />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-400 font-mono tabular-nums flex flex-wrap items-center gap-2">
            <span>{draftText.length.toLocaleString()} / 65,536 chars</span>
            <span aria-hidden="true">·</span>
            <span>Press Ctrl+Enter to send</span>
          </div>

          <div className="flex items-center justify-end gap-2 shrink-0">
            {draftText.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setDraftText('');
                  setTitle('');
                }}
                className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#081020] border border-[#1E3054] rounded-lg transition-colors whitespace-nowrap"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              disabled={!draftText.trim() || submitting}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-2 min-h-[38px] px-4 py-1.5 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{submitting ? 'Sharing...' : 'Share to Network'}</span>
            </button>
          </div>
        </div>

        {actionError && (
          <div
            role="alert"
            className="px-3.5 py-2.5 bg-red-950/60 border border-red-900/70 rounded-lg flex items-center justify-between gap-3 text-xs text-red-200"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-red-300 hover:text-white shrink-0"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {statusNotice && !actionError && (
          <div
            role="status"
            className="px-3.5 py-2 bg-emerald-950/40 border border-emerald-800/60 rounded-lg text-xs text-emerald-200"
          >
            {statusNotice}
          </div>
        )}
      </section>

      {/* Search & Clear Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search shared text, labels, or devices..."
            className="w-full min-h-[40px] pl-9 pr-3.5 py-2 text-sm bg-[#0D182E] border border-[#1E3054] rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        {snippets.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            {confirmClearAll ? (
              <>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => void handleClearAll()}
                  className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-600 rounded-lg transition-colors whitespace-nowrap"
                >
                  {clearingAll ? 'Clearing...' : 'Confirm Clear All'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#0D182E] border border-[#1E3054] rounded-lg transition-colors whitespace-nowrap"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:text-red-300 bg-[#0D182E] border border-[#1E3054] rounded-lg transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear History</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Live Feed */}
      {loading && snippets.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((skeleton) => (
            <div
              key={skeleton}
              className="h-28 bg-[#0D182E] border border-[#1E3054] rounded-xl animate-pulse"
            />
          ))}
        </div>
      ) : filteredSnippets.length === 0 ? (
        <div className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-8 text-center space-y-3">
          <ClipboardPaste className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="text-sm font-semibold text-slate-200">
            {search.trim()
              ? 'No matching shared text snippets'
              : 'No text shared on your network yet'}
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {search.trim()
              ? 'Try clearing your search query to view all synced clipboard snippets.'
              : 'Paste any link, note, or code block above to share it instantly with every PC and phone on your LAN.'}
          </p>
          {search.trim() ? (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-100 bg-[#11203D] border border-[#1E3054] hover:bg-[#172A4F] rounded-lg transition-colors"
            >
              Clear Search
            </button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredSnippets.map((item) => {
            const isCopied = copiedId === item.id;
            const longText = isLongSnippet(item.text);
            const isExpanded = expandedIds.has(item.id);
            const displayBody =
              longText && !isExpanded ? `${getPreviewExcerpt(item.text)}...` : item.text;

            return (
              <article
                key={item.id}
                className="bg-[#0D182E] border border-[#1E3054] rounded-xl p-4 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    {item.title && (
                      <h3 className="text-sm font-semibold text-slate-100 truncate">
                        {item.title}
                      </h3>
                    )}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                      <span className="font-medium text-slate-200">
                        {item.createdByDevice}
                      </span>
                      {item.createdByIp && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{item.createdByIp}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatRelativeTime(item.createdAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {item.text.length.toLocaleString()} chars
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopy(item)}
                      className={`inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                        isCopied
                          ? 'bg-emerald-600 text-white'
                          : 'bg-blue-600 hover:bg-blue-500 text-white'
                      }`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadTxt(item)}
                      title="Save as .txt file"
                      aria-label="Save snippet as .txt file"
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center px-2.5 text-xs text-slate-300 hover:text-white bg-[#081020] border border-[#1E3054] rounded-lg transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => void handleDelete(item.id)}
                      title="Delete snippet"
                      aria-label="Delete snippet"
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center px-2.5 text-xs text-slate-400 hover:text-red-300 bg-[#081020] border border-[#1E3054] rounded-lg transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="bg-[#060B18] border border-[#1E3054] rounded-lg px-3.5 py-3 overflow-x-auto">
                  <pre className="text-xs sm:text-sm font-mono text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
                    {renderSafeLinkedText(displayBody)}
                  </pre>
                  {longText && (
                    <button
                      type="button"
                      onClick={() => toggleExpanded(item.id)}
                      className="mt-2 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors"
                    >
                      {isExpanded ? 'Show less' : 'Show full text'}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
