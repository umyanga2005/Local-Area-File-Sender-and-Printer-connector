import 'package:flutter/material.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';

Future<void> showPrintJobSheet({
  required BuildContext context,
  required LanClientController controller,
  String? initialVaultFileId,
  HostFileEntry? initialHostFile,
  String? initialPrinterId,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.card,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
    ),
    builder: (ctx) => _PrintJobSheetBody(
      controller: controller,
      initialVaultFileId: initialVaultFileId,
      initialHostFile: initialHostFile,
      initialPrinterId: initialPrinterId,
    ),
  );
}

class _PrintJobSheetBody extends StatefulWidget {
  const _PrintJobSheetBody({
    required this.controller,
    this.initialVaultFileId,
    this.initialHostFile,
    this.initialPrinterId,
  });

  final LanClientController controller;
  final String? initialVaultFileId;
  final HostFileEntry? initialHostFile;
  final String? initialPrinterId;

  @override
  State<_PrintJobSheetBody> createState() => _PrintJobSheetBodyState();
}

class _PrintJobSheetBodyState extends State<_PrintJobSheetBody> {
  late String _selectedFileId;
  late String _selectedPrinterId;
  int _copies = 1;
  String _orientation = 'portrait';
  String _duplex = 'simplex';
  String _colorMode = 'color';
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final files = widget.controller.snapshot?.files ?? const <SharedFile>[];
    final printers =
        widget.controller.snapshot?.printers ?? const <PrinterTarget>[];

    _selectedFileId = widget.initialVaultFileId ??
        (files.isNotEmpty ? files.first.id : '');

    final matchingPrinters = printers
        .where((p) => p.isDefault && p.status != 'offline')
        .toList();
    final preferredPrinter =
        matchingPrinters.isNotEmpty ? matchingPrinters.first : null;
    _selectedPrinterId = widget.initialPrinterId ??
        preferredPrinter?.id ??
        (printers.isNotEmpty ? printers.first.id : '');
  }

  Future<void> _submit() async {
    final api = widget.controller.api;
    if (api == null) return;
    final hasFile =
        widget.initialHostFile != null || _selectedFileId.isNotEmpty;
    if (!hasFile) {
      setState(() => _error = 'Upload or select a file to print.');
      return;
    }
    if (_selectedPrinterId.isEmpty) {
      setState(() => _error = 'Select a target printer.');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      await api.submitPrintJob(
        fileId: widget.initialHostFile == null ? _selectedFileId : null,
        hostShareId: widget.initialHostFile?.shareId,
        hostRelativePath: widget.initialHostFile?.relativePath,
        printerId: _selectedPrinterId,
        submittedBy: widget.controller.deviceName,
        copies: _copies,
        orientation: _orientation,
        duplex: _duplex,
        colorMode: _colorMode,
      );
      if (mounted) {
        Navigator.of(context).pop();
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Print job sent to Main Host queue.'),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _error = e.toString());
      }
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final files = widget.controller.snapshot?.files ?? const <SharedFile>[];
    final printers =
        widget.controller.snapshot?.printers ?? const <PrinterTarget>[];
    final hostFile = widget.initialHostFile;

    return Padding(
      padding: EdgeInsets.only(
        left: 16,
        right: 16,
        top: 14,
        bottom: MediaQuery.of(context).viewInsets.bottom + 18,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.print_outlined, color: AppColors.primary),
                const SizedBox(width: 10),
                const Expanded(
                  child: Text(
                    'Send Print Job Over LAN',
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      color: AppColors.textPrimary,
                    ),
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.of(context).pop(),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
            const Divider(),
            const SizedBox(height: 12),
            Text(
              hostFile != null ? 'Host Folder File (Zero-Copy)' : 'Shared File',
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: AppColors.textSecondary,
              ),
            ),
            const SizedBox(height: 6),
            if (hostFile != null)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.sidebar,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: AppColors.border),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      hostFile.name,
                      style: const TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${formatBytes(hostFile.sizeBytes)} · ${hostFile.relativePath}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: AppColors.textSecondary,
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              )
            else if (files.isEmpty)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.sidebar,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: AppColors.border),
                ),
                child: const Text(
                  'Upload a file in Shared Files first to submit a print job.',
                  style: TextStyle(fontSize: 13, color: AppColors.textSecondary),
                ),
              )
            else
              DropdownButtonFormField<String>(
                value: files.any((f) => f.id == _selectedFileId)
                    ? _selectedFileId
                    : files.first.id,
                isExpanded: true,
                decoration: const InputDecoration(),
                items: files
                    .map(
                      (f) => DropdownMenuItem(
                        value: f.id,
                        child: Text(
                          '${f.originalName} (${formatBytes(f.sizeBytes)})',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    )
                    .toList(),
                onChanged: (v) {
                  if (v != null) setState(() => _selectedFileId = v);
                },
              ),
            const SizedBox(height: 14),
            const Text(
              'Target Printer',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: AppColors.textSecondary,
              ),
            ),
            const SizedBox(height: 6),
            if (printers.isEmpty)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: const Color(0xFF281C08),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFF854D0E)),
                ),
                child: const Text(
                  'No host or bridged printers available yet.',
                  style: TextStyle(fontSize: 13, color: Color(0xFFFDE68A)),
                ),
              )
            else
              DropdownButtonFormField<String>(
                value: printers.any((p) => p.id == _selectedPrinterId)
                    ? _selectedPrinterId
                    : printers.first.id,
                isExpanded: true,
                decoration: const InputDecoration(),
                items: printers
                    .map(
                      (p) => DropdownMenuItem(
                        value: p.id,
                        child: Text(
                          '${p.name} (${p.status})',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    )
                    .toList(),
                onChanged: (v) {
                  if (v != null) setState(() => _selectedPrinterId = v);
                },
              ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Copies',
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Container(
                        height: 46,
                        decoration: BoxDecoration(
                          color: AppColors.sidebar,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: AppColors.border),
                        ),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            IconButton(
                              onPressed: _copies > 1
                                  ? () => setState(() => _copies--)
                                  : null,
                              icon: const Icon(Icons.remove, size: 18),
                            ),
                            Text(
                              '$_copies',
                              style: const TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            IconButton(
                              onPressed: _copies < 99
                                  ? () => setState(() => _copies++)
                                  : null,
                              icon: const Icon(Icons.add, size: 18),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Orientation',
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                      const SizedBox(height: 6),
                      DropdownButtonFormField<String>(
                        value: _orientation,
                        isExpanded: true,
                        decoration: const InputDecoration(),
                        items: const [
                          DropdownMenuItem(
                            value: 'portrait',
                            child: Text('Portrait'),
                          ),
                          DropdownMenuItem(
                            value: 'landscape',
                            child: Text('Landscape'),
                          ),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => _orientation = v);
                        },
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Two-Sided',
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                      const SizedBox(height: 6),
                      DropdownButtonFormField<String>(
                        value: _duplex,
                        isExpanded: true,
                        decoration: const InputDecoration(),
                        items: const [
                          DropdownMenuItem(
                            value: 'simplex',
                            child: Text('One-sided'),
                          ),
                          DropdownMenuItem(
                            value: 'long-edge',
                            child: Text('Long Edge'),
                          ),
                          DropdownMenuItem(
                            value: 'short-edge',
                            child: Text('Short Edge'),
                          ),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => _duplex = v);
                        },
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Color Mode',
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                      const SizedBox(height: 6),
                      DropdownButtonFormField<String>(
                        value: _colorMode,
                        isExpanded: true,
                        decoration: const InputDecoration(),
                        items: const [
                          DropdownMenuItem(
                            value: 'color',
                            child: Text('Color'),
                          ),
                          DropdownMenuItem(
                            value: 'monochrome',
                            child: Text('Mono'),
                          ),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => _colorMode = v);
                        },
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(
                _error!,
                style: const TextStyle(color: AppColors.red, fontSize: 12),
              ),
            ],
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed:
                    _submitting || printers.isEmpty || (hostFile == null && files.isEmpty)
                        ? null
                        : _submit,
                icon: const Icon(Icons.print_outlined, size: 18),
                label: Text(_submitting ? 'Sending...' : 'Send to Printer'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
