import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';

Future<void> showMobileFilePreviewSheet({
  required BuildContext context,
  required LanClientController controller,
  required String fileName,
  required String mimeType,
  required String extension,
  required int sizeBytes,
  required Uri previewUri,
  required Future<void> Function() onDownloadAndOpen,
  required VoidCallback onOpenPrintSheet,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.card,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
    ),
    builder: (ctx) => _MobileFilePreviewBody(
      controller: controller,
      fileName: fileName,
      mimeType: mimeType,
      extension: extension,
      sizeBytes: sizeBytes,
      previewUri: previewUri,
      onDownloadAndOpen: onDownloadAndOpen,
      onOpenPrintSheet: () {
        Navigator.of(ctx).pop();
        onOpenPrintSheet();
      },
    ),
  );
}

class _MobileFilePreviewBody extends StatefulWidget {
  const _MobileFilePreviewBody({
    required this.controller,
    required this.fileName,
    required this.mimeType,
    required this.extension,
    required this.sizeBytes,
    required this.previewUri,
    required this.onDownloadAndOpen,
    required this.onOpenPrintSheet,
  });

  final LanClientController controller;
  final String fileName;
  final String mimeType;
  final String extension;
  final int sizeBytes;
  final Uri previewUri;
  final Future<void> Function() onDownloadAndOpen;
  final VoidCallback onOpenPrintSheet;

  @override
  State<_MobileFilePreviewBody> createState() => _MobileFilePreviewBodyState();
}

class _MobileFilePreviewBodyState extends State<_MobileFilePreviewBody> {
  bool _loading = true;
  Uint8List? _bytes;
  String? _error;

  bool get _isImage => widget.mimeType.toLowerCase().startsWith('image/');

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = widget.controller.api;
    if (api == null) return;
    try {
      final bytes = await api.fetchPreviewBytes(
        url: widget.previewUri,
        maxBytes: _isImage ? 15 * 1024 * 1024 : 512 * 1024,
      );
      if (mounted) {
        setState(() {
          _bytes = bytes;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: MediaQuery.of(context).size.height * 0.85,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 8, 12),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        widget.fileName,
                        style: const TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textPrimary,
                        ),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      const SizedBox(height: 2),
                      Text(
                        '${widget.extension.toUpperCase()} · ${formatBytes(widget.sizeBytes)}',
                        style: const TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.of(context).pop(),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
          ),
          const Divider(),
          Expanded(
            child: Container(
              width: double.infinity,
              color: AppColors.canvas,
              padding: const EdgeInsets.all(14),
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _error != null
                      ? Center(
                          child: Text(
                            _error!,
                            style: const TextStyle(color: AppColors.red),
                            textAlign: TextAlign.center,
                          ),
                        )
                      : _isImage && _bytes != null
                          ? InteractiveViewer(
                              child: Center(
                                child: Image.memory(
                                  _bytes!,
                                  fit: BoxFit.contain,
                                ),
                              ),
                            )
                          : _bytes != null
                              ? Container(
                                  padding: const EdgeInsets.all(12),
                                  decoration: BoxDecoration(
                                    color: AppColors.sidebar,
                                    borderRadius: BorderRadius.circular(10),
                                    border: Border.all(color: AppColors.border),
                                  ),
                                  child: SingleChildScrollView(
                                    child: SelectableText(
                                      utf8.decode(
                                        _bytes!,
                                        allowMalformed: true,
                                      ),
                                      style: const TextStyle(
                                        fontFamily: 'monospace',
                                        fontSize: 12,
                                        color: AppColors.textPrimary,
                                        height: 1.45,
                                      ),
                                    ),
                                  ),
                                )
                              : const SizedBox.shrink(),
            ),
          ),
          const Divider(),
          Padding(
            padding: const EdgeInsets.all(14),
            child: Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: widget.onOpenPrintSheet,
                    icon: const Icon(Icons.print_outlined, size: 18),
                    label: const Text('LAN Print'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.icon(
                    onPressed: () {
                      Navigator.of(context).pop();
                      widget.onDownloadAndOpen();
                    },
                    icon: const Icon(Icons.download_outlined, size: 18),
                    label: const Text('Save & Open'),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
