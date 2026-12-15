import 'package:flutter/material.dart';

import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../utils/formatters.dart';
import '../widgets/print_job_sheet.dart';

class PrintersTab extends StatefulWidget {
  const PrintersTab({super.key, required this.controller});

  final LanClientController controller;

  @override
  State<PrintersTab> createState() => _PrintersTabState();
}

class _PrintersTabState extends State<PrintersTab> {
  bool _rescanning = false;

  Future<void> _rescanPrinters() async {
    final api = widget.controller.api;
    if (api == null || _rescanning) return;
    setState(() => _rescanning = true);
    try {
      await api.rescanPrinters();
      await widget.controller.refreshWorkspace();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Rescanned printers on Main Host.'),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Rescan failed: $e'),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _rescanning = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final snap = widget.controller.snapshot;
    final printers = snap?.printers ?? const <PrinterTarget>[];
    final jobs = snap?.printJobs ?? const <PrintJob>[];
    final hostName = widget.controller.effectiveHostTitle;

    return RefreshIndicator(
      onRefresh: widget.controller.refreshWorkspace,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
        children: [
          // Spooler Header Card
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
                    Container(
                      width: 40,
                      height: 40,
                      decoration: BoxDecoration(
                        color: AppColors.elevated,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: const Icon(
                        Icons.print_outlined,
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
                            'Shared Printers on $hostName',
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                              color: AppColors.textPrimary,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            (snap?.osSpoolerMessage.isNotEmpty ?? false)
                                ? snap!.osSpoolerMessage
                                : 'Submit print jobs from your phone over local Wi-Fi.',
                            style: const TextStyle(
                              fontSize: 12,
                              color: AppColors.textSecondary,
                            ),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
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
                      child: OutlinedButton.icon(
                        onPressed: _rescanning ? null : _rescanPrinters,
                        icon: Icon(
                          _rescanning ? Icons.sync : Icons.refresh,
                          size: 17,
                        ),
                        label: Text(
                          _rescanning ? 'Scanning...' : 'Rescan Drivers',
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: printers.isEmpty
                            ? null
                            : () => showPrintJobSheet(
                                  context: context,
                                  controller: widget.controller,
                                ),
                        icon: const Icon(Icons.send_outlined, size: 17),
                        label: const Text('New Print Job'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),

          const SizedBox(height: 16),
          Text(
            'Available LAN Printers (${printers.length})',
            style: const TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: AppColors.textPrimary,
            ),
          ),
          const SizedBox(height: 8),

          if (printers.isEmpty)
            Container(
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.border),
              ),
              child: const Text(
                'No printers detected on the Main Host yet. Connect a USB or IP printer on the host PC, then tap Rescan Drivers.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: AppColors.textSecondary),
              ),
            )
          else
            ...printers.map(
              (printer) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _PrinterCard(
                  printer: printer,
                  onPrint: () => showPrintJobSheet(
                    context: context,
                    controller: widget.controller,
                    initialPrinterId: printer.id,
                  ),
                ),
              ),
            ),

          const SizedBox(height: 14),
          Text(
            'Shared Print Queue (${jobs.length})',
            style: const TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: AppColors.textPrimary,
            ),
          ),
          const SizedBox(height: 8),

          if (jobs.isEmpty)
            Container(
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.border),
              ),
              child: const Text(
                'No print jobs submitted yet.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: AppColors.textSecondary),
              ),
            )
          else
            ...jobs.map(
              (job) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _PrintJobCard(job: job),
              ),
            ),
        ],
      ),
    );
  }
}

class _PrinterCard extends StatelessWidget {
  const _PrinterCard({required this.printer, required this.onPrint});

  final PrinterTarget printer;
  final VoidCallback onPrint;

  @override
  Widget build(BuildContext context) {
    final isOffline = printer.status == 'offline';
    final isBusy = printer.status == 'busy';
    final statusColor = isOffline
        ? AppColors.red
        : isBusy
            ? AppColors.amber
            : AppColors.emerald;
    final statusLabel = isOffline
        ? 'Offline'
        : isBusy
            ? 'Busy'
            : 'Ready';

    return Container(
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
              Expanded(
                child: Text(
                  printer.name,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                    color: AppColors.textPrimary,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                statusLabel,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: statusColor,
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            '${printerSourceLabel(printer.sourceType)} · ${printer.hostMachineName}${printer.isDefault ? ' · Default' : ''}',
            style: const TextStyle(
              fontSize: 12,
              color: AppColors.textSecondary,
            ),
          ),
          if (printer.driverDetail != null &&
              printer.driverDetail!.trim().isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(
              printer.driverDetail!,
              style: const TextStyle(
                fontSize: 11,
                color: AppColors.textMuted,
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ],
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              onPressed: isOffline ? null : onPrint,
              icon: const Icon(Icons.print_outlined, size: 16),
              label: const Text('Print to This Printer'),
            ),
          ),
        ],
      ),
    );
  }
}

class _PrintJobCard extends StatelessWidget {
  const _PrintJobCard({required this.job});

  final PrintJob job;

  @override
  Widget build(BuildContext context) {
    final Color statusColor;
    final String statusText;
    switch (job.status) {
      case 'completed':
        statusColor = AppColors.emerald;
        statusText = 'Completed';
        break;
      case 'failed':
        statusColor = AppColors.red;
        statusText = 'Failed';
        break;
      case 'spooling':
        statusColor = AppColors.amber;
        statusText = 'Spooling';
        break;
      default:
        statusColor = AppColors.primary;
        statusText = 'Queued';
    }

    return Container(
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
              Expanded(
                child: Text(
                  job.fileName,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                    color: AppColors.textPrimary,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(width: 8),
              Text(
                statusText,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: statusColor,
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            '${job.printerName} · ${job.copies}x · ${job.colorMode == 'monochrome' ? 'Mono' : 'Color'} · ${job.duplex}',
            style: const TextStyle(
              fontSize: 12,
              color: AppColors.textSecondary,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            'Sent by ${job.submittedBy} · ${formatClockTime(job.createdAt)}',
            style: const TextStyle(
              fontSize: 11,
              color: AppColors.textMuted,
            ),
          ),
          if (job.statusDetail.trim().isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              job.statusDetail,
              style: const TextStyle(
                fontSize: 11,
                color: AppColors.textSecondary,
              ),
            ),
          ],
        ],
      ),
    );
  }
}
