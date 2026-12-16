import 'package:flutter/material.dart';

import '../constants/branding.dart';
import '../models/workspace_models.dart';
import '../state/lan_client_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/apk_update_sheet.dart';
import 'qr_scanner_screen.dart';

class ConnectHostScreen extends StatefulWidget {
  const ConnectHostScreen({super.key, required this.controller});

  final LanClientController controller;

  @override
  State<ConnectHostScreen> createState() => _ConnectHostScreenState();
}

class _ConnectHostScreenState extends State<ConnectHostScreen> {
  final TextEditingController _ipController = TextEditingController();
  final TextEditingController _portController =
      TextEditingController(text: kDefaultHubPort.toString());

  @override
  void initState() {
    super.initState();
    if (widget.controller.recentHosts.isNotEmpty) {
      final uri = Uri.tryParse(widget.controller.recentHosts.first);
      if (uri != null && uri.host.isNotEmpty) {
        _ipController.text = uri.host;
        if (uri.hasPort) {
          _portController.text = uri.port.toString();
        }
      }
    }
  }

  @override
  void dispose() {
    _ipController.dispose();
    _portController.dispose();
    super.dispose();
  }

  Future<void> _connectManual() async {
    final raw = _ipController.text.trim();
    if (raw.isEmpty) return;

    final port = int.tryParse(_portController.text.trim()) ?? kDefaultHubPort;
    final hasScheme = raw.startsWith('http://') || raw.startsWith('https://');
    final hasExplicitPort = RegExp(r':\d{2,5}$').hasMatch(raw);

    final target = hasScheme || hasExplicitPort ? raw : '$raw:$port';
    await widget.controller.connectToHost(target);
  }

  Future<void> _scanQr() async {
    final scannedUrl = await Navigator.of(context).push<String>(
      MaterialPageRoute(builder: (_) => const QrScannerScreen()),
    );
    if (scannedUrl != null && mounted) {
      await widget.controller.connectToHost(scannedUrl);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ctrl = widget.controller;
    final connecting = ctrl.phase == ConnectionPhase.connecting;

    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 20, 16, 28),
          children: [
            // Branding & Client-Only Role Header
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: AppColors.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Container(
                        width: 48,
                        height: 48,
                        decoration: BoxDecoration(
                          color: AppColors.elevated,
                          borderRadius: BorderRadius.circular(11),
                          border: Border.all(color: AppColors.border),
                        ),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(10),
                          child: Image.asset(
                            'assets/brand_badge.png',
                            width: 48,
                            height: 48,
                            fit: BoxFit.cover,
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      const Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              kSystemBrandName,
                              style: TextStyle(
                                fontSize: 17,
                                fontWeight: FontWeight.w700,
                                color: AppColors.textPrimary,
                              ),
                            ),
                            SizedBox(height: 2),
                            Text(
                              'Owner: $kSystemOwner · Mobile Client',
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
                  const SizedBox(height: 12),
                  const Text(
                    'Connect to your Main Host PC over local Wi-Fi to share files, browse linked host folders (read-only), and submit LAN print jobs.',
                    style: TextStyle(
                      fontSize: 13,
                      color: AppColors.textSecondary,
                      height: 1.4,
                    ),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 16),

            if (ctrl.errorMessage != null) ...[
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: const Color(0xFF2B1016),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFF7F1D1D)),
                ),
                child: Text(
                  ctrl.errorMessage!,
                  style: const TextStyle(
                    color: Color(0xFFFECACA),
                    fontSize: 13,
                  ),
                ),
              ),
              const SizedBox(height: 16),
            ],

            // Quick Discovery Actions: Scan LAN & Scan QR
            Row(
              children: [
                Expanded(
                  child: FilledButton.icon(
                    onPressed: connecting || ctrl.scanningLan
                        ? null
                        : () => ctrl.scanLanForHosts(),
                    icon: Icon(
                      ctrl.scanningLan ? Icons.radar : Icons.wifi_find_outlined,
                      size: 18,
                    ),
                    label: Text(ctrl.scanningLan ? 'Scanning...' : 'Scan Wi-Fi LAN'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: connecting ? null : _scanQr,
                    icon: const Icon(Icons.qr_code_scanner, size: 18),
                    label: const Text('Scan QR'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: connecting
                    ? null
                    : () => showApkUpdateSheet(context, ctrl),
                icon: const Icon(Icons.system_update_outlined, size: 18),
                label: const Text('Check App Updates (GitHub · v$kAppVersion)'),
              ),
            ),

            if (ctrl.scanningLan) ...[
              const SizedBox(height: 12),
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
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'Probing local subnet (${(ctrl.lanScanProgress * 100).round()}%)...',
                          style: const TextStyle(
                            fontSize: 12,
                            color: AppColors.textSecondary,
                          ),
                        ),
                        TextButton(
                          onPressed: ctrl.cancelLanScan,
                          child: const Text('Stop'),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    LinearProgressIndicator(
                      value: ctrl.lanScanProgress,
                      backgroundColor: AppColors.sidebar,
                      color: AppColors.primary,
                      minHeight: 5,
                      borderRadius: BorderRadius.circular(4),
                    ),
                  ],
                ),
              ),
            ],

            // Discovered Hosts List
            if (ctrl.discoveredHosts.isNotEmpty) ...[
              const SizedBox(height: 18),
              Text(
                'Discovered Main Host PCs (${ctrl.discoveredHosts.length})',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppColors.textPrimary,
                ),
              ),
              const SizedBox(height: 8),
              ...ctrl.discoveredHosts.map(
                (host) => Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: _HostCard(
                    host: host,
                    busy: connecting,
                    onTap: () => ctrl.connectToHost(host.url),
                  ),
                ),
              ),
            ],

            const SizedBox(height: 18),

            // Manual IP / URL Entry Card
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Enter Main Host IP Address',
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Type the LAN IPv4 address shown on your Main Host computer.',
                    style: TextStyle(
                      fontSize: 12,
                      color: AppColors.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        flex: 3,
                        child: TextField(
                          controller: _ipController,
                          keyboardType: TextInputType.url,
                          textInputAction: TextInputAction.go,
                          onSubmitted: (_) => _connectManual(),
                          decoration: const InputDecoration(
                            labelText: 'Host IP or URL',
                            hintText: '192.168.1.50',
                          ),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        flex: 1,
                        child: TextField(
                          controller: _portController,
                          keyboardType: TextInputType.number,
                          decoration: const InputDecoration(
                            labelText: 'Port',
                            hintText: '3000',
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: connecting ? null : _connectManual,
                      icon: connecting
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.link, size: 18),
                      label: Text(connecting ? 'Connecting...' : 'Connect to Host'),
                    ),
                  ),
                ],
              ),
            ),

            // Recent Hosts
            if (ctrl.recentHosts.isNotEmpty) ...[
              const SizedBox(height: 18),
              const Text(
                'Recent Hosts',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppColors.textSecondary,
                ),
              ),
              const SizedBox(height: 8),
              Container(
                decoration: BoxDecoration(
                  color: AppColors.card,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.border),
                ),
                child: Column(
                  children: ctrl.recentHosts.asMap().entries.map((entry) {
                    final idx = entry.key;
                    final url = entry.value;
                    return Column(
                      children: [
                        if (idx > 0) const Divider(),
                        ListTile(
                          dense: true,
                          leading: const Icon(
                            Icons.dns_outlined,
                            color: AppColors.primary,
                            size: 20,
                          ),
                          title: Text(
                            url,
                            style: const TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 13,
                              color: AppColors.textPrimary,
                            ),
                          ),
                          trailing: const Icon(
                            Icons.chevron_right,
                            color: AppColors.textSecondary,
                          ),
                          onTap: connecting ? null : () => ctrl.connectToHost(url),
                        ),
                      ],
                    );
                  }).toList(),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _HostCard extends StatelessWidget {
  const _HostCard({
    required this.host,
    required this.busy,
    required this.onTap,
  });

  final DiscoveredHost host;
  final bool busy;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: busy ? null : onTap,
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
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: AppColors.elevated,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppColors.border),
              ),
              child: const Icon(
                Icons.computer_outlined,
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
                    host.hostDisplayName,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                  const SizedBox(height: 2),
                  Text(
                    '${host.url} · ${host.latencyMs} ms · ${host.pinRequired ? 'PIN Protected' : 'Open LAN'}',
                    style: const TextStyle(
                      fontSize: 12,
                      color: AppColors.textSecondary,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
            const Icon(Icons.arrow_forward_ios, size: 14, color: AppColors.primary),
          ],
        ),
      ),
    );
  }
}
