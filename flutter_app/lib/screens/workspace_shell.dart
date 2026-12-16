import 'package:flutter/material.dart';

import '../constants/branding.dart';
import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/apk_update_sheet.dart';
import 'printers_tab.dart';
import 'shared_files_tab.dart';

/// Client-only workspace shell containing strictly two tabs:
/// 1. Shared Files (Uploaded Vault + Read-Only Zero-Copy Host Folders)
/// 2. Printers & Queue
class WorkspaceShell extends StatefulWidget {
  const WorkspaceShell({super.key, required this.controller});

  final LanClientController controller;

  @override
  State<WorkspaceShell> createState() => _WorkspaceShellState();
}

class _WorkspaceShellState extends State<WorkspaceShell> {
  int _tabIndex = 0;

  void _openHostDetailsSheet() {
    final ctrl = widget.controller;
    final nameCtrl = TextEditingController(text: ctrl.deviceName);

    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: AppColors.card,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (ctx) => Padding(
        padding: EdgeInsets.only(
          left: 16,
          right: 16,
          top: 16,
          bottom: MediaQuery.of(ctx).viewInsets.bottom + 20,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: Image.asset(
                    'assets/brand_badge.png',
                    width: 34,
                    height: 34,
                    fit: BoxFit.cover,
                  ),
                ),
                const SizedBox(width: 10),
                const Expanded(
                  child: Text(
                    kSystemBrandName,
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      color: AppColors.textPrimary,
                    ),
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.of(ctx).pop(),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
            const Divider(),
            const SizedBox(height: 12),
            _InfoRow(label: 'Main Host', value: ctrl.effectiveHostTitle),
            _InfoRow(label: 'Host URL', value: ctrl.activeHostUrl ?? '--'),
            _InfoRow(
              label: 'Owner',
              value: ctrl.security?.ownerName ?? kSystemOwner,
            ),
            const _InfoRow(
              label: 'Access Mode',
              value: 'Client Only (Shared Files & Printers)',
            ),
            const SizedBox(height: 12),
            TextField(
              controller: nameCtrl,
              maxLength: 48,
              decoration: const InputDecoration(
                labelText: 'This Phone Name',
                counterText: '',
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () async {
                      await ctrl.setDeviceName(nameCtrl.text);
                      if (ctx.mounted) Navigator.of(ctx).pop();
                    },
                    child: const Text('Save Device Name'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.icon(
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFF991B1B),
                    ),
                    onPressed: () {
                      Navigator.of(ctx).pop();
                      ctrl.disconnectHost();
                    },
                    icon: const Icon(Icons.link_off, size: 17),
                    label: const Text('Disconnect'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: () {
                  Navigator.of(ctx).pop();
                  showApkUpdateSheet(context, ctrl);
                },
                icon: const Icon(Icons.system_update_outlined, size: 17),
                label: const Text('Check App Updates (GitHub · v$kAppVersion)'),
              ),
            ),
          ],
        ),
      ),
    ).whenComplete(nameCtrl.dispose);
  }

  @override
  Widget build(BuildContext context) {
    final ctrl = widget.controller;
    final snap = ctrl.snapshot;
    final isReconnecting = ctrl.phase == ConnectionPhase.reconnecting;
    final owner = ctrl.security?.ownerName ?? kSystemOwner;

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 14,
        title: Row(
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: Image.asset(
                'assets/brand_badge.png',
                width: 32,
                height: 32,
                fit: BoxFit.cover,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    ctrl.effectiveHostTitle,
                    style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                      color: AppColors.textPrimary,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    isReconnecting
                        ? 'Reconnecting · Owner: $owner'
                        : 'LAN Synced${ctrl.latencyMs != null ? ' · ${ctrl.latencyMs}ms' : ''} · Owner: $owner',
                    style: TextStyle(
                      fontSize: 11,
                      color: isReconnecting
                          ? AppColors.amber
                          : AppColors.textSecondary,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            onPressed: () => showApkUpdateSheet(context, ctrl),
            icon: const Icon(Icons.system_update_outlined),
            tooltip: 'Check APK updates on GitHub',
          ),
          IconButton(
            onPressed: _openHostDetailsSheet,
            icon: const Icon(Icons.tune),
            tooltip: 'Host connection & device name',
          ),
        ],
      ),
      body: IndexedStack(
        index: _tabIndex,
        children: [
          SharedFilesTab(controller: ctrl),
          PrintersTab(controller: ctrl),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (idx) => setState(() => _tabIndex = idx),
        destinations: [
          NavigationDestination(
            icon: const Icon(Icons.folder_copy_outlined),
            selectedIcon: const Icon(Icons.folder_copy, color: AppColors.primary),
            label: 'Shared Files (${snap?.files.length ?? 0})',
          ),
          NavigationDestination(
            icon: const Icon(Icons.print_outlined),
            selectedIcon: const Icon(Icons.print, color: AppColors.primary),
            label: 'Printers (${snap?.printers.length ?? 0})',
          ),
        ],
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 96,
            child: Text(
              label,
              style: const TextStyle(
                fontSize: 12,
                color: AppColors.textSecondary,
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
