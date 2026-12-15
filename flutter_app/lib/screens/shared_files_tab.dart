import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';
import '../widgets/file_preview_sheet.dart';
import '../widgets/print_job_sheet.dart';
import 'host_folders_view.dart';

class SharedFilesTab extends StatefulWidget {
  const SharedFilesTab({super.key, required this.controller});

  final LanClientController controller;

  @override
  State<SharedFilesTab> createState() => _SharedFilesTabState();
}

class _SharedFilesTabState extends State<SharedFilesTab> {
  bool _hostFoldersMode = false;
  String _search = '';
  String _category = 'all';

  Future<void> _pickAndUpload() async {
    final result = await FilePicker.platform.pickFiles(
      allowMultiple: true,
      withData: false,
    );
    if (result == null || result.files.isEmpty) return;

    final picked = <({String name, String path, int size})>[];
    for (final f in result.files) {
      if (f.path != null) {
        picked.add((name: f.name, path: f.path!, size: f.size));
      }
    }
    if (picked.isNotEmpty) {
      await widget.controller.uploadLocalFiles(picked);
    }
  }

  Future<void> _downloadAndOpen(SharedFile file) async {
    final api = widget.controller.api;
    if (api == null) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(
      SnackBar(
        content: Text('Downloading ${file.originalName}...'),
        behavior: SnackBarBehavior.floating,
      ),
    );
    try {
      final saved = await api.downloadToDevice(
        uri: api.buildVaultDownloadUri(file.id),
        fileName: file.originalName,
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

  Future<void> _deleteFile(SharedFile file) async {
    final api = widget.controller.api;
    if (api == null) return;
    try {
      await api.deleteVaultFile(file.id);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Delete failed: $e'),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final snap = widget.controller.snapshot;
    final files = snap?.files ?? const <SharedFile>[];
    final hostShares = snap?.hostShares ?? const <HostShare>[];
    final uploads = widget.controller.uploads;

    final filtered = files.where((f) {
      if (_category != 'all' && f.category != _category) return false;
      if (_search.isEmpty) return true;
      final q = _search.toLowerCase();
      return f.originalName.toLowerCase().contains(q) ||
          f.uploadedByDevice.toLowerCase().contains(q) ||
          f.extension.toLowerCase().contains(q);
    }).toList();

    return Column(
      children: [
        // Vault vs Host Folders Switcher
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Container(
            padding: const EdgeInsets.all(4),
            decoration: BoxDecoration(
              color: AppColors.card,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: AppColors.border),
            ),
            child: Row(
              children: [
                Expanded(
                  child: _SegmentButton(
                    active: !_hostFoldersMode,
                    icon: Icons.cloud_upload_outlined,
                    label: 'Vault (${files.length})',
                    onTap: () => setState(() => _hostFoldersMode = false),
                  ),
                ),
                const SizedBox(width: 4),
                Expanded(
                  child: _SegmentButton(
                    active: _hostFoldersMode,
                    icon: Icons.folder_shared_outlined,
                    label: 'Host Folders (${hostShares.length})',
                    onTap: () => setState(() => _hostFoldersMode = true),
                  ),
                ),
              ],
            ),
          ),
        ),
        Expanded(
          child: _hostFoldersMode
              ? HostFoldersView(controller: widget.controller)
              : RefreshIndicator(
                  onRefresh: widget.controller.refreshWorkspace,
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 28),
                    children: [
                      // Upload Banner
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
                            const Text(
                              'Share files from this phone',
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                                color: AppColors.textPrimary,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              'Resumable chunked uploads up to ${(widget.controller.security?.maxFileSizeMb ?? 10240) ~/ 1024} GB · Syncs immediately to ${widget.controller.effectiveHostTitle}',
                              style: const TextStyle(
                                fontSize: 12,
                                color: AppColors.textSecondary,
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: double.infinity,
                              child: FilledButton.icon(
                                onPressed: _pickAndUpload,
                                icon: const Icon(Icons.upload_file, size: 18),
                                label: const Text('Select & Upload Files'),
                              ),
                            ),
                          ],
                        ),
                      ),

                      // Active Uploads
                      if (uploads.isNotEmpty) ...[
                        const SizedBox(height: 12),
                        ...uploads.map(
                          (task) => Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: Container(
                              padding: const EdgeInsets.all(12),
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
                                      Expanded(
                                        child: Text(
                                          task.fileName,
                                          style: const TextStyle(
                                            fontSize: 13,
                                            fontWeight: FontWeight.w600,
                                            color: AppColors.textPrimary,
                                          ),
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Text(
                                        task.status == UploadTransferStatus.error
                                            ? 'Error'
                                            : '${task.progress}%',
                                        style: TextStyle(
                                          fontSize: 12,
                                          fontWeight: FontWeight.w600,
                                          color: task.status ==
                                                  UploadTransferStatus.error
                                              ? AppColors.red
                                              : AppColors.primary,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 6),
                                  LinearProgressIndicator(
                                    value: task.progress / 100.0,
                                    backgroundColor: AppColors.sidebar,
                                    color:
                                        task.status == UploadTransferStatus.error
                                            ? AppColors.red
                                            : task.status ==
                                                    UploadTransferStatus.completed
                                                ? AppColors.emerald
                                                : AppColors.primary,
                                    minHeight: 5,
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                  const SizedBox(height: 6),
                                  Row(
                                    children: [
                                      Expanded(
                                        child: Text(
                                          task.error ??
                                              '${formatBytes(task.uploadedBytes)} / ${formatBytes(task.totalBytes)}${task.speedBps > 0 ? ' · ${formatBytes(task.speedBps.round())}/s' : ''}',
                                          style: const TextStyle(
                                            fontSize: 11,
                                            color: AppColors.textSecondary,
                                          ),
                                        ),
                                      ),
                                      if (task.status ==
                                          UploadTransferStatus.uploading)
                                        TextButton(
                                          onPressed: () =>
                                              widget.controller.pauseUpload(
                                            task.id,
                                          ),
                                          child: const Text('Pause'),
                                        )
                                      else if (task.status ==
                                          UploadTransferStatus.paused)
                                        TextButton(
                                          onPressed: () =>
                                              widget.controller.resumeUpload(
                                            task.id,
                                          ),
                                          child: const Text('Resume'),
                                        ),
                                      if (task.status !=
                                          UploadTransferStatus.completed)
                                        TextButton(
                                          onPressed: () =>
                                              widget.controller.cancelUpload(
                                            task.id,
                                          ),
                                          child: const Text(
                                            'Cancel',
                                            style: TextStyle(
                                              color: AppColors.red,
                                            ),
                                          ),
                                        ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ],

                      const SizedBox(height: 12),

                      // Search + Category Filter
                      TextField(
                        onChanged: (v) => setState(() => _search = v.trim()),
                        decoration: const InputDecoration(
                          hintText: 'Search files or sender...',
                          prefixIcon: Icon(Icons.search, size: 18),
                        ),
                      ),
                      const SizedBox(height: 10),
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: const [
                            ('all', 'All'),
                            ('document', 'Docs'),
                            ('image', 'Images'),
                            ('archive', 'Archives'),
                            ('media', 'Media'),
                            ('executable', 'Installers'),
                          ].map((entry) {
                            final selected = _category == entry.$1;
                            return Padding(
                              padding: const EdgeInsets.only(right: 6),
                              child: ChoiceChip(
                                label: Text(entry.$2),
                                selected: selected,
                                onSelected: (_) =>
                                    setState(() => _category = entry.$1),
                                selectedColor: AppColors.primaryAction,
                                backgroundColor: AppColors.card,
                                side: const BorderSide(color: AppColors.border),
                              ),
                            );
                          }).toList(),
                        ),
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
                          child: Text(
                            files.isEmpty
                                ? 'No files shared yet. Tap "Select & Upload Files" above.'
                                : 'No files match your filter.',
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              fontSize: 13,
                              color: AppColors.textSecondary,
                            ),
                          ),
                        )
                      else
                        ...filtered.map((file) {
                          final previewable = isPreviewableInApp(
                            file.mimeType,
                            file.extension,
                          );
                          final api = widget.controller.api;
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
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment:
                                              CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              file.originalName,
                                              style: const TextStyle(
                                                fontSize: 14,
                                                fontWeight: FontWeight.w600,
                                                color: AppColors.textPrimary,
                                              ),
                                            ),
                                            const SizedBox(height: 4),
                                            Text(
                                              '${categoryLabel(file.category)} · ${file.extension.toUpperCase()} · ${formatBytes(file.sizeBytes)}',
                                              style: const TextStyle(
                                                fontSize: 12,
                                                color: AppColors.textSecondary,
                                              ),
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              '${file.uploadedByDevice} · ${formatRelativeTime(file.createdAt)}',
                                              style: const TextStyle(
                                                fontSize: 11,
                                                color: AppColors.textMuted,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      IconButton(
                                        onPressed: () => _deleteFile(file),
                                        icon: const Icon(
                                          Icons.delete_outline,
                                          color: AppColors.textSecondary,
                                          size: 20,
                                        ),
                                        tooltip: 'Remove file',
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
                                                showMobileFilePreviewSheet(
                                              context: context,
                                              controller: widget.controller,
                                              fileName: file.originalName,
                                              mimeType: file.mimeType,
                                              extension: file.extension,
                                              sizeBytes: file.sizeBytes,
                                              previewUri:
                                                  api.buildVaultDownloadUri(
                                                file.id,
                                                inline: true,
                                              ),
                                              onDownloadAndOpen: () =>
                                                  _downloadAndOpen(file),
                                              onOpenPrintSheet: () =>
                                                  showPrintJobSheet(
                                                context: context,
                                                controller: widget.controller,
                                                initialVaultFileId: file.id,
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
                                            initialVaultFileId: file.id,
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
        ),
      ],
    );
  }
}

class _SegmentButton extends StatelessWidget {
  const _SegmentButton({
    required this.active,
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final bool active;
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        height: 40,
        decoration: BoxDecoration(
          color: active ? AppColors.primaryAction : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(
              icon,
              size: 16,
              color: active ? Colors.white : AppColors.textSecondary,
            ),
            const SizedBox(width: 6),
            Flexible(
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: active ? Colors.white : AppColors.textSecondary,
                ),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
