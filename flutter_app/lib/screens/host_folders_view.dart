import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';
import '../widgets/file_preview_sheet.dart';
import '../widgets/print_job_sheet.dart';

/// Read-only Zero-Copy Host Folders browser for connected mobile clients.
/// Host folder link/unlink controls are intentionally excluded on mobile.
class HostFoldersView extends StatefulWidget {
  const HostFoldersView({super.key, required this.controller});

  final LanClientController controller;

  @override
  State<HostFoldersView> createState() => _HostFoldersViewState();
}

class _HostFoldersViewState extends State<HostFoldersView> {
  String? _selectedShareId;
  String _currentRelPath = '';
  HostShareBrowseResult? _browseResult;
  bool _loading = false;
  String _search = '';
  String? _error;

  Future<void> _openShareDir(String shareId, String relPath) async {
    final api = widget.controller.api;
    if (api == null) return;
    setState(() {
      _selectedShareId = shareId;
      _loading = true;
      _error = null;
    });
    try {
      final res = await api.browseHostShare(shareId, relativePath: relPath);
      if (mounted) {
        setState(() {
          _browseResult = res;
          _currentRelPath = res.currentPath;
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

  Future<void> _downloadAndOpen(HostFileEntry file) async {
    final api = widget.controller.api;
    if (api == null) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(
      SnackBar(
        content: Text('Downloading ${file.name}...'),
        behavior: SnackBarBehavior.floating,
      ),
    );
    try {
      final saved = await api.downloadToDevice(
        uri: api.buildHostDownloadUri(file),
        fileName: file.name,
      );
      await OpenFilex.open(saved.path);
    } catch (e) {
      messenger.showSnackBar(
        SnackBar(
          content: Text('Download failed: $e'),
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final shares = widget.controller.snapshot?.hostShares ?? const <HostShare>[];
    final hostName = widget.controller.effectiveHostTitle;

    if (_selectedShareId != null &&
        !shares.any((s) => s.id == _selectedShareId)) {
      _selectedShareId = null;
      _browseResult = null;
      _currentRelPath = '';
    }

    if (_selectedShareId == null) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        children: [
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.card,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.border),
            ),
            child: Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: AppColors.elevated,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: const Icon(
                    Icons.storage_outlined,
                    color: AppColors.primary,
                    size: 20,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Zero-Copy Host Folders on $hostName',
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      const SizedBox(height: 2),
                      const Text(
                        'Read-only direct disk streaming · Manage links from Main Host PC',
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          if (shares.isEmpty)
            Container(
              padding: const EdgeInsets.all(28),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.border),
              ),
              child: const Column(
                children: [
                  Icon(
                    Icons.folder_off_outlined,
                    size: 38,
                    color: AppColors.textMuted,
                  ),
                  SizedBox(height: 10),
                  Text(
                    'No host folders shared yet',
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  SizedBox(height: 6),
                  Text(
                    'Link a folder on the Main Host PC to browse, preview, download, and print its files here.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 13,
                      color: AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
            )
          else
            ...shares.map(
              (share) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: InkWell(
                  onTap: () => _openShareDir(share.id, ''),
                  borderRadius: BorderRadius.circular(12),
                  child: Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: AppColors.card,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.folder_outlined,
                          color: AppColors.primary,
                          size: 26,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                share.label,
                                style: const TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w600,
                                  color: AppColors.textPrimary,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                share.rootPath,
                                style: const TextStyle(
                                  fontFamily: 'monospace',
                                  fontSize: 11,
                                  color: AppColors.textSecondary,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                              const SizedBox(height: 2),
                              Text(
                                share.exists
                                    ? 'Read-only stream · ${formatRelativeTime(share.createdAt)}'
                                    : 'Folder currently unavailable on host',
                                style: TextStyle(
                                  fontSize: 11,
                                  color: share.exists
                                      ? AppColors.textSecondary
                                      : AppColors.amber,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const Icon(
                          Icons.chevron_right,
                          color: AppColors.textSecondary,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
        ],
      );
    }

    final folders = (_browseResult?.folders ?? const <HostFolderEntry>[])
        .where(
          (f) =>
              _search.isEmpty ||
              f.name.toLowerCase().contains(_search.toLowerCase()),
        )
        .toList();
    final files = (_browseResult?.files ?? const <HostFileEntry>[])
        .where(
          (f) =>
              _search.isEmpty ||
              f.name.toLowerCase().contains(_search.toLowerCase()) ||
              f.extension.toLowerCase().contains(_search.toLowerCase()),
        )
        .toList();

    return Column(
      children: [
        // Breadcrumbs & Search bar
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    OutlinedButton.icon(
                      onPressed: () => setState(() {
                        _selectedShareId = null;
                        _browseResult = null;
                        _currentRelPath = '';
                        _search = '';
                      }),
                      icon: const Icon(Icons.arrow_back, size: 16),
                      label: const Text('All Folders'),
                    ),
                    ...(_browseResult?.breadcrumbs ?? const <HostBreadcrumb>[])
                        .map(
                      (crumb) => Row(
                        children: [
                          const Padding(
                            padding: EdgeInsets.symmetric(horizontal: 4),
                            child: Icon(
                              Icons.chevron_right,
                              size: 16,
                              color: AppColors.textMuted,
                            ),
                          ),
                          ActionChip(
                            label: Text(crumb.label),
                            onPressed: () => _openShareDir(
                              _selectedShareId!,
                              crumb.relativePath,
                            ),
                            backgroundColor: AppColors.elevated,
                            side: const BorderSide(color: AppColors.border),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      onChanged: (v) => setState(() => _search = v.trim()),
                      decoration: const InputDecoration(
                        hintText: 'Search this folder...',
                        prefixIcon: Icon(Icons.search, size: 18),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.outlined(
                    onPressed: () =>
                        _openShareDir(_selectedShareId!, _currentRelPath),
                    icon: const Icon(Icons.refresh),
                    tooltip: 'Refresh folder',
                  ),
                ],
              ),
            ],
          ),
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Text(
              _error!,
              style: const TextStyle(color: AppColors.red, fontSize: 13),
            ),
          ),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : folders.isEmpty && files.isEmpty
                  ? const Center(
                      child: Text(
                        'This folder is empty.',
                        style: TextStyle(color: AppColors.textSecondary),
                      ),
                    )
                  : ListView(
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                      children: [
                        ...folders.map(
                          (folder) => Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: InkWell(
                              onTap: () => _openShareDir(
                                _selectedShareId!,
                                folder.relativePath,
                              ),
                              borderRadius: BorderRadius.circular(12),
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 14,
                                  vertical: 12,
                                ),
                                decoration: BoxDecoration(
                                  color: AppColors.card,
                                  borderRadius: BorderRadius.circular(12),
                                  border: Border.all(color: AppColors.border),
                                ),
                                child: Row(
                                  children: [
                                    const Icon(
                                      Icons.folder_outlined,
                                      color: AppColors.primary,
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            folder.name,
                                            style: const TextStyle(
                                              fontSize: 14,
                                              fontWeight: FontWeight.w600,
                                              color: AppColors.textPrimary,
                                            ),
                                          ),
                                          Text(
                                            'Folder · ${formatRelativeTime(folder.modifiedAt)}',
                                            style: const TextStyle(
                                              fontSize: 11,
                                              color: AppColors.textSecondary,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const Icon(
                                      Icons.chevron_right,
                                      color: AppColors.textSecondary,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                        ...files.map((file) {
                          final previewable = isPreviewableInApp(
                            file.mimeType,
                            file.extension,
                          );
                          final api = widget.controller.api;
                          return Padding(
                            padding: const EdgeInsets.only(bottom: 8),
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
                                  Text(
                                    file.name,
                                    style: const TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w600,
                                      color: AppColors.textPrimary,
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    '${categoryLabel(file.category)} · ${file.extension.toUpperCase()} · ${formatBytes(file.sizeBytes)} · ${formatRelativeTime(file.modifiedAt)}',
                                    style: const TextStyle(
                                      fontSize: 12,
                                      color: AppColors.textSecondary,
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  Row(
                                    children: [
                                      if (previewable && api != null) ...[
                                        Expanded(
                                          child: OutlinedButton.icon(
                                            onPressed: () =>
                                                showMobileFilePreviewSheet(
                                              context: context,
                                              controller: widget.controller,
                                              fileName: file.name,
                                              mimeType: file.mimeType,
                                              extension: file.extension,
                                              sizeBytes: file.sizeBytes,
                                              previewUri: api.buildHostDownloadUri(
                                                file,
                                                inline: true,
                                              ),
                                              onDownloadAndOpen: () =>
                                                  _downloadAndOpen(file),
                                              onOpenPrintSheet: () =>
                                                  showPrintJobSheet(
                                                context: context,
                                                controller: widget.controller,
                                                initialHostFile: file,
                                              ),
                                            ),
                                            icon: const Icon(
                                              Icons.visibility_outlined,
                                              size: 16,
                                            ),
                                            label: const Text('Preview'),
                                          ),
                                        ),
                                        const SizedBox(width: 8),
                                      ],
                                      Expanded(
                                        child: OutlinedButton.icon(
                                          onPressed: () => showPrintJobSheet(
                                            context: context,
                                            controller: widget.controller,
                                            initialHostFile: file,
                                          ),
                                          icon: const Icon(
                                            Icons.print_outlined,
                                            size: 16,
                                          ),
                                          label: const Text('Print'),
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: FilledButton.icon(
                                          onPressed: () =>
                                              _downloadAndOpen(file),
                                          icon: const Icon(
                                            Icons.download_outlined,
                                            size: 16,
                                          ),
                                          label: const Text('Open'),
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          );
                        }),
                      ],
                    ),
        ),
      ],
    );
  }
}
