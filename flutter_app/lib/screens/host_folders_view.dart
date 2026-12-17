import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';
import '../widgets/file_preview_sheet.dart';
import '../widgets/image_lightbox_sheet.dart';
import '../widgets/print_job_sheet.dart';

/// Read-only Zero-Copy Host Folders browser for connected mobile clients.
/// Defaults to Grid View with large inline image thumbnails and full-screen lightbox.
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
  bool _isGridView = true;
  String _search = '';
  String? _error;

  bool _isImageFile(HostFileEntry file) {
    return file.category == 'image' ||
        file.mimeType.toLowerCase().startsWith('image/');
  }

  IconData _iconForCategory(String category) {
    switch (category) {
      case 'image':
        return Icons.image_outlined;
      case 'document':
        return Icons.description_outlined;
      case 'archive':
        return Icons.folder_zip_outlined;
      case 'media':
        return Icons.movie_outlined;
      case 'executable':
        return Icons.terminal_outlined;
      default:
        return Icons.insert_drive_file_outlined;
    }
  }

  Color _colorForCategory(String category) {
    switch (category) {
      case 'image':
        return AppColors.primary;
      case 'archive':
        return AppColors.amber;
      case 'media':
        return const Color(0xFF22D3EE);
      case 'executable':
        return AppColors.emerald;
      default:
        return AppColors.textSecondary;
    }
  }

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

  void _openFilePreviewOrLightbox(
    HostFileEntry file,
    List<HostFileEntry> imageFiles,
  ) {
    final api = widget.controller.api;
    if (api == null) return;

    if (_isImageFile(file) && imageFiles.isNotEmpty) {
      final idx = imageFiles.indexWhere(
        (img) => img.relativePath == file.relativePath,
      );
      showMobileImageLightbox(
        context: context,
        controller: widget.controller,
        images: imageFiles,
        initialIndex: idx >= 0 ? idx : 0,
        onDownloadAndOpen: _downloadAndOpen,
        onOpenPrintSheet: (target) => showPrintJobSheet(
          context: context,
          controller: widget.controller,
          initialHostFile: target,
        ),
      );
      return;
    }

    if (isPreviewableInApp(file.mimeType, file.extension)) {
      showMobileFilePreviewSheet(
        context: context,
        controller: widget.controller,
        fileName: file.name,
        mimeType: file.mimeType,
        extension: file.extension,
        sizeBytes: file.sizeBytes,
        previewUri: api.buildHostDownloadUri(file, inline: true),
        onDownloadAndOpen: () => _downloadAndOpen(file),
        onOpenPrintSheet: () => showPrintJobSheet(
          context: context,
          controller: widget.controller,
          initialHostFile: file,
        ),
      );
      return;
    }

    _downloadAndOpen(file);
  }

  Widget _buildGridThumbnail(HostFileEntry file) {
    final api = widget.controller.api;
    if (!_isImageFile(file) || api == null) {
      return Container(
        color: AppColors.sidebar,
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                _iconForCategory(file.category),
                size: 36,
                color: _colorForCategory(file.category),
              ),
              const SizedBox(height: 6),
              Text(
                file.extension.toUpperCase(),
                style: const TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: AppColors.textSecondary,
                ),
              ),
            ],
          ),
        ),
      );
    }

    final uri = api.buildHostDownloadUri(file, inline: true);
    return Container(
      color: AppColors.sidebar,
      child: Image.network(
        uri.toString(),
        headers: api.authHeadersMap,
        fit: BoxFit.cover,
        width: double.infinity,
        height: double.infinity,
        cacheWidth: 640,
        loadingBuilder: (context, child, loadingProgress) {
          if (loadingProgress == null) return child;
          return Container(
            color: AppColors.elevated,
            child: const Center(
              child: SizedBox(
                width: 22,
                height: 22,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          );
        },
        errorBuilder: (context, error, stackTrace) {
          return Container(
            color: AppColors.sidebar,
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(
                    Icons.image_outlined,
                    size: 34,
                    color: AppColors.primary,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    file.extension.toUpperCase(),
                    style: const TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 11,
                      color: AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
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
                        'Shared Disk Folders ($hostName & Share PCs)',
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      const SizedBox(height: 2),
                      const Text(
                        'Grid photo previews · Read-only direct disk streaming',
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
                    'No shared folders yet',
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  SizedBox(height: 6),
                  Text(
                    'Link a folder on the Main Host PC or Share PC to browse image thumbnails, download, and print files here.',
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
                                    ? '${share.sourceKind == 'remote-agent' ? 'Share PC: ${share.machineName ?? share.addedByDevice}' : 'Host PC: ${share.machineName ?? hostName}'} · ${formatRelativeTime(share.createdAt)}'
                                    : (share.sourceKind == 'remote-agent'
                                        ? 'Share PC currently offline'
                                        : 'Folder currently unavailable on host'),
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
    final imageFiles = files.where(_isImageFile).toList();
    final width = MediaQuery.of(context).size.width;
    final gridColumns = width >= 720 ? 4 : 2;

    return Column(
      children: [
        // Breadcrumbs, Grid/List Toggle & Search bar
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
                    onPressed: () => setState(() => _isGridView = !_isGridView),
                    icon: Icon(
                      _isGridView
                          ? Icons.view_list_outlined
                          : Icons.grid_view_outlined,
                    ),
                    tooltip: _isGridView ? 'Switch to list view' : 'Switch to grid view',
                  ),
                  const SizedBox(width: 6),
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
                  : _isGridView
                      ? CustomScrollView(
                          slivers: [
                            if (folders.isNotEmpty)
                              SliverPadding(
                                padding: EdgeInsets.fromLTRB(
                                  16,
                                  4,
                                  16,
                                  files.isEmpty ? 24 : 0,
                                ),
                                sliver: SliverList(
                                  delegate: SliverChildBuilderDelegate(
                                    (context, index) {
                                      final folder = folders[index];
                                      return Padding(
                                        padding:
                                            const EdgeInsets.only(bottom: 8),
                                        child: InkWell(
                                          onTap: () => _openShareDir(
                                            _selectedShareId!,
                                            folder.relativePath,
                                          ),
                                          borderRadius:
                                              BorderRadius.circular(12),
                                          child: Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 14,
                                              vertical: 12,
                                            ),
                                            decoration: BoxDecoration(
                                              color: AppColors.card,
                                              borderRadius:
                                                  BorderRadius.circular(12),
                                              border: Border.all(
                                                color: AppColors.border,
                                              ),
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
                                                        CrossAxisAlignment
                                                            .start,
                                                    children: [
                                                      Text(
                                                        folder.name,
                                                        style: const TextStyle(
                                                          fontSize: 14,
                                                          fontWeight:
                                                              FontWeight.w600,
                                                          color: AppColors
                                                              .textPrimary,
                                                        ),
                                                        maxLines: 1,
                                                        overflow: TextOverflow
                                                            .ellipsis,
                                                      ),
                                                      Text(
                                                        'Folder · ${formatRelativeTime(folder.modifiedAt)}',
                                                        style: const TextStyle(
                                                          fontSize: 11,
                                                          color: AppColors
                                                              .textSecondary,
                                                        ),
                                                      ),
                                                    ],
                                                  ),
                                                ),
                                                const Icon(
                                                  Icons.chevron_right,
                                                  color:
                                                      AppColors.textSecondary,
                                                ),
                                              ],
                                            ),
                                          ),
                                        ),
                                      );
                                    },
                                    childCount: folders.length,
                                  ),
                                ),
                              ),
                            if (folders.isNotEmpty && files.isNotEmpty)
                              const SliverToBoxAdapter(
                                child: SizedBox(height: 6),
                              ),
                            if (files.isNotEmpty)
                              SliverPadding(
                                padding: EdgeInsets.fromLTRB(
                                  16,
                                  folders.isEmpty ? 4 : 0,
                                  16,
                                  24,
                                ),
                                sliver: SliverGrid(
                                  gridDelegate:
                                      SliverGridDelegateWithFixedCrossAxisCount(
                                    crossAxisCount: gridColumns,
                                    crossAxisSpacing: 10,
                                    mainAxisSpacing: 10,
                                    childAspectRatio: 0.78,
                                  ),
                                  delegate: SliverChildBuilderDelegate(
                                    (context, index) {
                                      final file = files[index];
                                      return Container(
                                        decoration: BoxDecoration(
                                          color: AppColors.card,
                                          borderRadius:
                                              BorderRadius.circular(12),
                                          border: Border.all(
                                              color: AppColors.border),
                                        ),
                                        clipBehavior: Clip.antiAlias,
                                        child: Column(
                                          crossAxisAlignment:
                                              CrossAxisAlignment.stretch,
                                          children: [
                                            Expanded(
                                              child: InkWell(
                                                onTap: () =>
                                                    _openFilePreviewOrLightbox(
                                                  file,
                                                  imageFiles,
                                                ),
                                                child:
                                                    _buildGridThumbnail(file),
                                              ),
                                            ),
                                            Container(
                                              decoration: const BoxDecoration(
                                                border: Border(
                                                  top: BorderSide(
                                                    color: AppColors.border,
                                                  ),
                                                ),
                                              ),
                                              padding:
                                                  const EdgeInsets.fromLTRB(
                                                10,
                                                8,
                                                6,
                                                8,
                                              ),
                                              child: Column(
                                                crossAxisAlignment:
                                                    CrossAxisAlignment.start,
                                                children: [
                                                  InkWell(
                                                    onTap: () =>
                                                        _openFilePreviewOrLightbox(
                                                      file,
                                                      imageFiles,
                                                    ),
                                                    child: Text(
                                                      file.name,
                                                      maxLines: 1,
                                                      overflow:
                                                          TextOverflow.ellipsis,
                                                      style: const TextStyle(
                                                        fontSize: 12,
                                                        fontWeight:
                                                            FontWeight.w600,
                                                        color: AppColors
                                                            .textPrimary,
                                                      ),
                                                    ),
                                                  ),
                                                  const SizedBox(height: 2),
                                                  Row(
                                                    children: [
                                                      Expanded(
                                                        child: Text(
                                                          '${file.extension.toUpperCase()} · ${formatBytes(file.sizeBytes)}',
                                                          maxLines: 1,
                                                          overflow: TextOverflow
                                                              .ellipsis,
                                                          style:
                                                              const TextStyle(
                                                            fontSize: 10,
                                                            color: AppColors
                                                                .textSecondary,
                                                          ),
                                                        ),
                                                      ),
                                                      IconButton(
                                                        onPressed: () =>
                                                            showPrintJobSheet(
                                                          context: context,
                                                          controller:
                                                              widget.controller,
                                                          initialHostFile: file,
                                                        ),
                                                        icon: const Icon(
                                                          Icons.print_outlined,
                                                          size: 17,
                                                        ),
                                                        color: AppColors
                                                            .textSecondary,
                                                        tooltip: 'Print',
                                                        constraints:
                                                            const BoxConstraints(
                                                          minWidth: 36,
                                                          minHeight: 36,
                                                        ),
                                                        padding:
                                                            EdgeInsets.zero,
                                                      ),
                                                      IconButton(
                                                        onPressed: () =>
                                                            _downloadAndOpen(
                                                          file,
                                                        ),
                                                        icon: const Icon(
                                                          Icons
                                                              .download_outlined,
                                                          size: 18,
                                                        ),
                                                        color:
                                                            AppColors.primary,
                                                        tooltip: 'Save & Open',
                                                        constraints:
                                                            const BoxConstraints(
                                                          minWidth: 36,
                                                          minHeight: 36,
                                                        ),
                                                        padding:
                                                            EdgeInsets.zero,
                                                      ),
                                                    ],
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ],
                                        ),
                                      );
                                    },
                                    childCount: files.length,
                                  ),
                                ),
                              ),
                          ],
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
                                      border:
                                          Border.all(color: AppColors.border),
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
                                                  color:
                                                      AppColors.textSecondary,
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
                              final isImg = _isImageFile(file);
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
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Row(
                                        children: [
                                          if (isImg && api != null) ...[
                                            InkWell(
                                              onTap: () =>
                                                  _openFilePreviewOrLightbox(
                                                file,
                                                imageFiles,
                                              ),
                                              borderRadius:
                                                  BorderRadius.circular(8),
                                              child: ClipRRect(
                                                borderRadius:
                                                    BorderRadius.circular(8),
                                                child: SizedBox(
                                                  width: 48,
                                                  height: 48,
                                                  child:
                                                      _buildGridThumbnail(file),
                                                ),
                                              ),
                                            ),
                                            const SizedBox(width: 12),
                                          ],
                                          Expanded(
                                            child: Column(
                                              crossAxisAlignment:
                                                  CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  file.name,
                                                  style: const TextStyle(
                                                    fontSize: 14,
                                                    fontWeight: FontWeight.w600,
                                                    color:
                                                        AppColors.textPrimary,
                                                  ),
                                                ),
                                                const SizedBox(height: 4),
                                                Text(
                                                  '${categoryLabel(file.category)} · ${file.extension.toUpperCase()} · ${formatBytes(file.sizeBytes)} · ${formatRelativeTime(file.modifiedAt)}',
                                                  style: const TextStyle(
                                                    fontSize: 12,
                                                    color:
                                                        AppColors.textSecondary,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                        ],
                                      ),
                                      const SizedBox(height: 10),
                                      Row(
                                        children: [
                                          if (previewable && api != null) ...[
                                            Expanded(
                                              child: OutlinedButton.icon(
                                                onPressed: () =>
                                                    _openFilePreviewOrLightbox(
                                                  file,
                                                  imageFiles,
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
                                              onPressed: () =>
                                                  showPrintJobSheet(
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
