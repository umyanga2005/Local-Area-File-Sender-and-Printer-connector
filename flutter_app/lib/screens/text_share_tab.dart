import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';

class TextShareTab extends StatefulWidget {
  const TextShareTab({super.key, required this.controller});

  final LanClientController controller;

  @override
  State<TextShareTab> createState() => _TextShareTabState();
}

class _TextShareTabState extends State<TextShareTab> {
  static const int _maxTextLength = 65536;
  static const int _collapseThresholdChars = 480;
  static const int _collapseThresholdLines = 8;

  final TextEditingController _titleCtrl = TextEditingController();
  final TextEditingController _textCtrl = TextEditingController();
  final TextEditingController _searchCtrl = TextEditingController();

  bool _submitting = false;
  bool _clearingAll = false;
  String? _deletingId;
  String? _copiedId;
  Timer? _copiedResetTimer;
  final Set<String> _expandedIds = <String>{};
  String _search = '';

  @override
  void dispose() {
    _copiedResetTimer?.cancel();
    _titleCtrl.dispose();
    _textCtrl.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  void _showSnack(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  Future<void> _submitText([String? overrideText]) async {
    final payload = overrideText ?? _textCtrl.text;
    if (payload.trim().isEmpty || _submitting) return;
    if (payload.length > _maxTextLength) {
      _showSnack('Text exceeds $_maxTextLength characters.');
      return;
    }

    setState(() => _submitting = true);
    try {
      await widget.controller.shareTextSnippet(
        payload,
        title: _titleCtrl.text,
      );
      if (overrideText == null) {
        _textCtrl.clear();
        _titleCtrl.clear();
      }
      _showSnack('Shared text live across your LAN.');
    } catch (e) {
      _showSnack('Share failed: $e');
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  Future<void> _pasteAndShare() async {
    if (_submitting) return;
    try {
      final clip = await Clipboard.getData(Clipboard.kTextPlain);
      final clipText = clip?.text ?? '';
      if (clipText.trim().isEmpty) {
        _showSnack('Your clipboard is empty.');
        return;
      }
      final trimmed = clipText.length > _maxTextLength
          ? clipText.substring(0, _maxTextLength)
          : clipText;
      _textCtrl.text = trimmed;
      await _submitText(trimmed);
      if (mounted) {
        _textCtrl.clear();
        _titleCtrl.clear();
      }
    } catch (e) {
      _showSnack('Could not read clipboard: $e');
    }
  }

  Future<void> _copyItem(SharedTextItem item) async {
    await Clipboard.setData(ClipboardData(text: item.text));
    _copiedResetTimer?.cancel();
    if (!mounted) return;
    setState(() => _copiedId = item.id);
    _copiedResetTimer = Timer(const Duration(seconds: 2), () {
      if (mounted && _copiedId == item.id) {
        setState(() => _copiedId = null);
      }
    });
    _showSnack('Copied snippet to clipboard.');
  }

  Future<void> _deleteItem(SharedTextItem item) async {
    if (_deletingId != null) return;
    setState(() => _deletingId = item.id);
    try {
      await widget.controller.deleteTextSnippet(item.id);
    } catch (e) {
      _showSnack('Delete failed: $e');
    } finally {
      if (mounted) {
        setState(() => _deletingId = null);
      }
    }
  }

  Future<void> _confirmAndClearAll() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.card,
        title: const Text(
          'Clear Shared Text History?',
          style: TextStyle(color: AppColors.textPrimary),
        ),
        content: const Text(
          'This removes all shared text snippets for every connected PC and phone on the network.',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFF991B1B),
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Clear All'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    setState(() => _clearingAll = true);
    try {
      await widget.controller.clearTextSnippets();
      _showSnack('Cleared shared text history.');
    } catch (e) {
      _showSnack('Clear failed: $e');
    } finally {
      if (mounted) {
        setState(() => _clearingAll = false);
      }
    }
  }

  bool _isLongSnippet(String text) {
    if (text.length > _collapseThresholdChars) return true;
    return text.split('\n').length > _collapseThresholdLines;
  }

  String _previewExcerpt(String text) {
    final lines = text.split('\n');
    final slicedLines = lines.take(_collapseThresholdLines).join('\n');
    if (slicedLines.length <= _collapseThresholdChars) {
      return slicedLines;
    }
    return slicedLines.substring(0, _collapseThresholdChars);
  }

  @override
  Widget build(BuildContext context) {
    final snap = widget.controller.snapshot;
    final snippets = snap?.textSnippets ?? const <SharedTextItem>[];

    final q = _search.trim().toLowerCase();
    final filtered = q.isEmpty
        ? snippets
        : snippets.where((item) {
            return item.text.toLowerCase().contains(q) ||
                (item.title ?? '').toLowerCase().contains(q) ||
                item.createdByDevice.toLowerCase().contains(q);
          }).toList();

    return RefreshIndicator(
      onRefresh: widget.controller.refreshWorkspace,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
        children: [
          // Composer Card
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.card,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'LAN Text & Clipboard Share',
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textPrimary,
                        ),
                      ),
                    ),
                    Text(
                      '${snippets.length} synced',
                      style: const TextStyle(
                        fontSize: 12,
                        color: AppColors.textSecondary,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  'Share links, codes, or notes from ${widget.controller.deviceName} with 1-tap Copy across your LAN.',
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.textSecondary,
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _titleCtrl,
                  maxLength: 100,
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    hintText: 'Optional label (e.g. Wi-Fi Key, Link, Note)',
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _textCtrl,
                  minLines: 3,
                  maxLines: 6,
                  maxLength: _maxTextLength,
                  onChanged: (_) => setState(() {}),
                  style: const TextStyle(
                    fontFamily: 'monospace',
                    fontSize: 13,
                    color: AppColors.textPrimary,
                  ),
                  decoration: const InputDecoration(
                    hintText: 'Paste or type text, URL, or snippet to share...',
                    alignLabelWithHint: true,
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  '${_textCtrl.text.length} / $_maxTextLength chars',
                  style: const TextStyle(
                    fontSize: 11,
                    color: AppColors.textMuted,
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: _submitting ? null : _pasteAndShare,
                        icon: const Icon(Icons.content_paste_go, size: 17),
                        label: const Text('Paste & Share'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed:
                            (_submitting || _textCtrl.text.trim().isEmpty)
                                ? null
                                : () => _submitText(),
                        icon: _submitting
                            ? const SizedBox(
                                width: 15,
                                height: 15,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.send_outlined, size: 17),
                        label: Text(_submitting ? 'Sharing...' : 'Share'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),

          const SizedBox(height: 12),

          // Search + Clear History Bar
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _searchCtrl,
                  onChanged: (v) => setState(() => _search = v),
                  decoration: InputDecoration(
                    hintText: 'Search shared text or device...',
                    prefixIcon: const Icon(Icons.search, size: 18),
                    suffixIcon: _search.isNotEmpty
                        ? IconButton(
                            onPressed: () {
                              _searchCtrl.clear();
                              setState(() => _search = '');
                            },
                            icon: const Icon(Icons.close, size: 16),
                          )
                        : null,
                  ),
                ),
              ),
              if (snippets.isNotEmpty) ...[
                const SizedBox(width: 8),
                OutlinedButton(
                  onPressed: _clearingAll ? null : _confirmAndClearAll,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(44, 48),
                    foregroundColor: AppColors.red,
                  ),
                  child: const Icon(Icons.delete_sweep_outlined, size: 20),
                ),
              ],
            ],
          ),

          const SizedBox(height: 12),

          if (filtered.isEmpty)
            Container(
              padding: const EdgeInsets.all(28),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.border),
              ),
              child: Column(
                children: [
                  const Icon(
                    Icons.content_paste_outlined,
                    size: 30,
                    color: AppColors.textMuted,
                  ),
                  const SizedBox(height: 10),
                  Text(
                    snippets.isEmpty
                        ? 'No text shared on your network yet'
                        : 'No matching shared snippets',
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    snippets.isEmpty
                        ? 'Tap "Paste & Share" or type above to send text to every PC and phone on your LAN.'
                        : 'Clear your search query to view all synced text snippets.',
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 12,
                      color: AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
            )
          else
            ...filtered.map((item) {
              final isCopied = _copiedId == item.id;
              final isDeleting = _deletingId == item.id;
              final longText = _isLongSnippet(item.text);
              final isExpanded = _expandedIds.contains(item.id);
              final bodyText =
                  longText && !isExpanded ? '${_previewExcerpt(item.text)}...' : item.text;

              return Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: AppColors.card,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                if (item.title != null && item.title!.isNotEmpty) ...[
                                  Text(
                                    item.title!,
                                    style: const TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w600,
                                      color: AppColors.textPrimary,
                                    ),
                                  ),
                                  const SizedBox(height: 3),
                                ],
                                Text(
                                  '${item.createdByDevice}${item.createdByIp.isNotEmpty ? ' · ${item.createdByIp}' : ''} · ${formatRelativeTime(item.createdAt)} · ${item.text.length} chars',
                                  style: const TextStyle(
                                    fontSize: 11.5,
                                    color: AppColors.textSecondary,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          IconButton(
                            onPressed: isDeleting ? null : () => _deleteItem(item),
                            icon: isDeleting
                                ? const SizedBox(
                                    width: 16,
                                    height: 16,
                                    child: CircularProgressIndicator(strokeWidth: 2),
                                  )
                                : const Icon(
                                    Icons.delete_outline,
                                    size: 20,
                                    color: AppColors.textSecondary,
                                  ),
                            tooltip: 'Delete snippet',
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: AppColors.canvas,
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: AppColors.border),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            SelectableText(
                              bodyText,
                              style: const TextStyle(
                                fontFamily: 'monospace',
                                fontSize: 12.5,
                                height: 1.45,
                                color: AppColors.textPrimary,
                              ),
                            ),
                            if (longText) ...[
                              const SizedBox(height: 6),
                              GestureDetector(
                                onTap: () {
                                  setState(() {
                                    if (isExpanded) {
                                      _expandedIds.remove(item.id);
                                    } else {
                                      _expandedIds.add(item.id);
                                    }
                                  });
                                },
                                child: Text(
                                  isExpanded ? 'Show less' : 'Show full text',
                                  style: const TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    color: AppColors.primary,
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                      const SizedBox(height: 10),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.icon(
                          onPressed: () => _copyItem(item),
                          style: isCopied
                              ? FilledButton.styleFrom(
                                  backgroundColor: const Color(0xFF059669),
                                )
                              : null,
                          icon: Icon(
                            isCopied ? Icons.check : Icons.copy_outlined,
                            size: 16,
                          ),
                          label: Text(isCopied ? 'Copied' : 'Copy Text'),
                        ),
                      ),
                    ],
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }
}
