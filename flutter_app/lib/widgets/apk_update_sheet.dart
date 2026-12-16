import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';

import '../constants/branding.dart';
import '../models/workspace_models.dart';
import '../services/apk_update_service.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';

Future<void> showApkUpdateSheet(
  BuildContext context,
  LanClientController controller,
) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.card,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
    ),
    builder: (_) => _ApkUpdateSheet(controller: controller),
  );
}

class _ApkUpdateSheet extends StatefulWidget {
  const _ApkUpdateSheet({required this.controller});

  final LanClientController controller;

  @override
  State<_ApkUpdateSheet> createState() => _ApkUpdateSheetState();
}

class _ApkUpdateSheetState extends State<_ApkUpdateSheet> {
  final ApkUpdateService _updater = ApkUpdateService();
  final TextEditingController _patCtrl = TextEditingController();

  bool _checking = false;
  bool _downloading = false;
  double _downloadProgress = 0;
  bool _showPatField = false;
  bool _hasSavedPat = false;
  MobileApkUpdateInfo? _info;
  String? _statusMessage;
  String? _error;

  @override
  void initState() {
    super.initState();
    _initAndCheck();
  }

  @override
  void dispose() {
    _patCtrl.dispose();
    super.dispose();
  }

  Future<void> _initAndCheck() async {
    final pat = await _updater.getSavedGitHubPat();
    if (!mounted) return;
    setState(() {
      _hasSavedPat = pat.isNotEmpty;
    });
    await _checkUpdates();
  }

  Future<void> _checkUpdates() async {
    setState(() {
      _checking = true;
      _error = null;
      _statusMessage = null;
    });
    try {
      final result = await _updater.checkForUpdates(
        hostApi: widget.controller.api,
      );
      if (!mounted) return;
      setState(() {
        _info = result;
        if (result.authRequired && !_hasSavedPat) {
          _showPatField = true;
        }
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
      });
    } finally {
      if (mounted) {
        setState(() => _checking = false);
      }
    }
  }

  Future<void> _savePat() async {
    final pat = _patCtrl.text.trim();
    await _updater.saveGitHubPat(pat);
    if (!mounted) return;
    _patCtrl.clear();
    setState(() {
      _hasSavedPat = pat.isNotEmpty;
      _showPatField = false;
    });
    await _checkUpdates();
  }

  Future<void> _clearPat() async {
    await _updater.saveGitHubPat('');
    if (!mounted) return;
    setState(() {
      _hasSavedPat = false;
      _statusMessage = 'Removed saved GitHub token from device.';
    });
    await _checkUpdates();
  }

  Future<void> _downloadAndInstall() async {
    final currentInfo = _info;
    if (currentInfo == null || !currentInfo.apkAvailable) return;

    setState(() {
      _downloading = true;
      _downloadProgress = 0;
      _error = null;
      _statusMessage = 'Downloading ${currentInfo.apkFilename}...';
    });

    try {
      final openResult = await _updater.downloadAndInstallApk(
        info: currentInfo,
        hostApi: widget.controller.api,
        onProgress: (p) {
          if (mounted) {
            setState(() => _downloadProgress = p);
          }
        },
      );

      if (!mounted) return;
      setState(() {
        _statusMessage = openResult.type == ResultType.done
            ? 'Opened Android Installer for ${currentInfo.apkFilename}.'
            : 'APK downloaded (${openResult.message}). Tap Install when Android prompts.';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
      });
    } finally {
      if (mounted) {
        setState(() => _downloading = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isHostConnected = widget.controller.api != null;
    final info = _info;

    return Padding(
      padding: EdgeInsets.only(
        left: 16,
        right: 16,
        top: 16,
        bottom: MediaQuery.of(context).viewInsets.bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(
                  Icons.system_update_outlined,
                  color: AppColors.primary,
                  size: 22,
                ),
                const SizedBox(width: 10),
                const Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'GitHub App Updates (APK)',
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      Text(
                        'Installed v$kAppVersion · $kSystemBrandName',
                        style: TextStyle(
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
            const Divider(),
            const SizedBox(height: 10),

            // Mode & Status Panel
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: AppColors.sidebar,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    isHostConnected
                        ? 'Update Mode: Main Host Relay${_hasSavedPat ? ' + Direct PAT Fallback' : ''}'
                        : 'Update Mode: Direct GitHub (${_hasSavedPat ? 'PAT Saved' : 'Token Needed for Private Repo'})',
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: AppColors.primary,
                    ),
                  ),
                  const SizedBox(height: 6),
                  if (_checking)
                    const Row(
                      children: [
                        SizedBox(
                          width: 15,
                          height: 15,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                        SizedBox(width: 8),
                        Text(
                          'Checking private GitHub repository...',
                          style: TextStyle(
                            fontSize: 13,
                            color: AppColors.textSecondary,
                          ),
                        ),
                      ],
                    )
                  else if (info != null) ...[
                    Text(
                      info.detail,
                      style: TextStyle(
                        fontSize: 13,
                        color: info.authRequired
                            ? AppColors.amber
                            : AppColors.textPrimary,
                        height: 1.35,
                      ),
                    ),
                    if (info.apkAvailable) ...[
                      const SizedBox(height: 8),
                      Text(
                        '${info.apkFilename} · ${info.apkSizeBytes > 0 ? formatBytes(info.apkSizeBytes) : 'Release APK'}'
                        '${info.latestTag != null ? ' · ${info.latestTag}' : ''}',
                        style: const TextStyle(
                          fontSize: 12,
                          fontFamily: 'monospace',
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ],
                    if (info.releaseNotes != null &&
                        info.releaseNotes!.trim().isNotEmpty) ...[
                      const SizedBox(height: 8),
                      Text(
                        info.releaseNotes!,
                        maxLines: 4,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ],
                  ],
                ],
              ),
            ),

            if (_error != null) ...[
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: const Color(0xFF2B1016),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFF7F1D1D)),
                ),
                child: Text(
                  _error!,
                  style: const TextStyle(
                    fontSize: 12,
                    color: Color(0xFFFECACA),
                  ),
                ),
              ),
            ],

            if (_statusMessage != null && _error == null) ...[
              const SizedBox(height: 10),
              Text(
                _statusMessage!,
                style: const TextStyle(
                  fontSize: 12,
                  color: AppColors.emerald,
                ),
              ),
            ],

            if (_downloading) ...[
              const SizedBox(height: 12),
              LinearProgressIndicator(
                value: _downloadProgress > 0 ? _downloadProgress : null,
                backgroundColor: AppColors.sidebar,
                color: AppColors.primary,
                minHeight: 6,
                borderRadius: BorderRadius.circular(4),
              ),
              const SizedBox(height: 4),
              Text(
                _downloadProgress > 0
                    ? '${(_downloadProgress * 100).round()}% downloaded'
                    : 'Fetching APK...',
                style: const TextStyle(
                  fontSize: 11,
                  color: AppColors.textSecondary,
                ),
              ),
            ],

            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _checking || _downloading ? null : _checkUpdates,
                    icon: const Icon(Icons.refresh, size: 17),
                    label: const Text('Check Updates'),
                  ),
                ),
                if (info?.apkAvailable == true) ...[
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: _checking || _downloading
                          ? null
                          : _downloadAndInstall,
                      icon: const Icon(Icons.download_for_offline_outlined,
                          size: 17),
                      label: Text(_downloading ? 'Downloading...' : 'Install APK'),
                    ),
                  ),
                ],
              ],
            ),

            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                TextButton.icon(
                  onPressed: () =>
                      setState(() => _showPatField = !_showPatField),
                  icon: const Icon(Icons.vpn_key_outlined, size: 16),
                  label: Text(
                    _showPatField
                        ? 'Hide Direct PAT'
                        : (_hasSavedPat
                            ? 'Update Direct GitHub PAT'
                            : 'Optional: Direct GitHub PAT'),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
                if (_hasSavedPat)
                  TextButton(
                    onPressed: _clearPat,
                    child: const Text(
                      'Clear PAT',
                      style: TextStyle(fontSize: 12, color: Color(0xFFFCA5A5)),
                    ),
                  ),
              ],
            ),

            if (_showPatField) ...[
              const SizedBox(height: 6),
              TextField(
                controller: _patCtrl,
                obscureText: true,
                decoration: const InputDecoration(
                  labelText: 'GitHub PAT (read-only Contents)',
                  hintText: 'github_pat_... or ghp_...',
                ),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton(
                  onPressed: _savePat,
                  child: const Text('Save PAT & Check GitHub'),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
