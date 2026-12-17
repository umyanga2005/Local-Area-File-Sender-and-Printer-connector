import 'package:flutter/material.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';

Future<void> showMobileImageLightbox({
  required BuildContext context,
  required LanClientController controller,
  required List<HostFileEntry> images,
  required int initialIndex,
  required Future<void> Function(HostFileEntry file) onDownloadAndOpen,
  required void Function(HostFileEntry file) onOpenPrintSheet,
}) {
  return Navigator.of(context).push<void>(
    MaterialPageRoute<void>(
      fullscreenDialog: true,
      builder: (ctx) => _MobileImageLightboxScreen(
        controller: controller,
        images: images,
        initialIndex: initialIndex,
        onDownloadAndOpen: onDownloadAndOpen,
        onOpenPrintSheet: onOpenPrintSheet,
      ),
    ),
  );
}

class _MobileImageLightboxScreen extends StatefulWidget {
  const _MobileImageLightboxScreen({
    required this.controller,
    required this.images,
    required this.initialIndex,
    required this.onDownloadAndOpen,
    required this.onOpenPrintSheet,
  });

  final LanClientController controller;
  final List<HostFileEntry> images;
  final int initialIndex;
  final Future<void> Function(HostFileEntry file) onDownloadAndOpen;
  final void Function(HostFileEntry file) onOpenPrintSheet;

  @override
  State<_MobileImageLightboxScreen> createState() =>
      _MobileImageLightboxScreenState();
}

class _MobileImageLightboxScreenState
    extends State<_MobileImageLightboxScreen> {
  late final PageController _pageController;
  late int _currentIndex;

  @override
  void initState() {
    super.initState();
    _currentIndex = widget.initialIndex.clamp(0, widget.images.length - 1);
    _pageController = PageController(initialPage: _currentIndex);
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final api = widget.controller.api;
    final activeFile = widget.images[_currentIndex];

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: AppColors.sidebar,
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(Icons.close),
          tooltip: 'Close',
        ),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              activeFile.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            Text(
              '${_currentIndex + 1} / ${widget.images.length} · ${activeFile.extension.toUpperCase()} · ${formatBytes(activeFile.sizeBytes)}',
              style: const TextStyle(
                fontSize: 11,
                color: AppColors.textSecondary,
              ),
            ),
          ],
        ),
      ),
      body: api == null
          ? const Center(
              child: Text(
                'Disconnected from LAN host.',
                style: TextStyle(color: AppColors.textSecondary),
              ),
            )
          : PageView.builder(
              controller: _pageController,
              itemCount: widget.images.length,
              onPageChanged: (index) => setState(() => _currentIndex = index),
              itemBuilder: (context, index) {
                final item = widget.images[index];
                final uri = api.buildHostDownloadUri(item, inline: true);
                return InteractiveViewer(
                  minScale: 1.0,
                  maxScale: 5.0,
                  child: Center(
                    child: Image.network(
                      uri.toString(),
                      headers: api.authHeadersMap,
                      fit: BoxFit.contain,
                      loadingBuilder: (context, child, loadingProgress) {
                        if (loadingProgress == null) return child;
                        return const Center(
                          child: CircularProgressIndicator(),
                        );
                      },
                      errorBuilder: (context, error, stackTrace) {
                        return Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(
                                Icons.image_not_supported_outlined,
                                size: 48,
                                color: AppColors.textMuted,
                              ),
                              const SizedBox(height: 12),
                              Text(
                                item.name,
                                textAlign: TextAlign.center,
                                style: const TextStyle(
                                  color: AppColors.textPrimary,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 6),
                              const Text(
                                'Preview unavailable in app. Tap Save & Open to view.',
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  color: AppColors.textSecondary,
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ),
                );
              },
            ),
      bottomNavigationBar: SafeArea(
        child: Container(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
          decoration: const BoxDecoration(
            color: AppColors.sidebar,
            border: Border(top: BorderSide(color: AppColors.border)),
          ),
          child: Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () {
                    Navigator.of(context).pop();
                    widget.onOpenPrintSheet(activeFile);
                  },
                  icon: const Icon(Icons.print_outlined, size: 18),
                  label: const Text('LAN Print'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton.icon(
                  onPressed: () {
                    Navigator.of(context).pop();
                    widget.onDownloadAndOpen(activeFile);
                  },
                  icon: const Icon(Icons.download_outlined, size: 18),
                  label: const Text('Save & Open'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
