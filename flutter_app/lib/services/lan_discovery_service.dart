import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../constants/branding.dart';
import '../models/workspace_models.dart';

class LanDiscoveryService {
  /// Validates and normalizes user input or scanned QR codes into an http/https origin.
  /// Rejects unsafe schemes like javascript:, file:, or data:.
  static String? normalizeAndValidateHostUrl(
    String rawInput, {
    int fallbackPort = kDefaultHubPort,
  }) {
    final trimmed = rawInput.trim();
    if (trimmed.isEmpty) return null;

    String candidate = trimmed;
    final hasScheme = RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*://').hasMatch(candidate);
    if (!hasScheme) {
      candidate = 'http://$candidate';
    }

    final uri = Uri.tryParse(candidate);
    if (uri == null) return null;
    final scheme = uri.scheme.toLowerCase();
    if (scheme != 'http' && scheme != 'https') {
      return null;
    }
    if (uri.host.trim().isEmpty) return null;

    final int effectivePort;
    if (uri.hasPort && uri.port > 0 && uri.port <= 65535) {
      effectivePort = uri.port;
    } else if (hasScheme) {
      effectivePort = scheme == 'https' ? 443 : fallbackPort;
    } else {
      effectivePort = fallbackPort;
    }

    final host = uri.host.contains(':') ? '[${uri.host}]' : uri.host;
    return '$scheme://$host:$effectivePort';
  }

  /// Probes a single candidate URL to verify it is a DragonGroup LocalBridge LAN host.
  Future<DiscoveredHost?> probeHost(
    String rawUrl, {
    Duration timeout = const Duration(milliseconds: 900),
  }) async {
    final baseUrl = normalizeAndValidateHostUrl(rawUrl);
    if (baseUrl == null) return null;

    final client = HttpClient()..connectionTimeout = timeout;
    final sw = Stopwatch()..start();

    try {
      final healthReq = await client
          .getUrl(Uri.parse('$baseUrl/api/health'))
          .timeout(timeout);
      final healthRes = await healthReq.close().timeout(timeout);
      if (healthRes.statusCode != 200) return null;

      final healthBody = await healthRes.transform(utf8.decoder).join().timeout(timeout);
      final healthJson = jsonDecode(healthBody);
      if (healthJson is! Map<String, dynamic> || healthJson['ok'] != true) {
        return null;
      }
      sw.stop();

      final hostname = (healthJson['hostname'] as String?) ?? Uri.parse(baseUrl).host;
      final port = (healthJson['port'] as num?)?.toInt() ?? Uri.parse(baseUrl).port;

      var hostDisplayName = hostname;
      var pinRequired = false;

      try {
        final secReq = await client
            .getUrl(Uri.parse('$baseUrl/api/security/status'))
            .timeout(timeout);
        final secRes = await secReq.close().timeout(timeout);
        if (secRes.statusCode == 200) {
          final secBody = await secRes.transform(utf8.decoder).join().timeout(timeout);
          final secJson = jsonDecode(secBody);
          if (secJson is Map<String, dynamic>) {
            hostDisplayName =
                (secJson['hostDisplayName'] as String?) ?? hostname;
            pinRequired = secJson['pinRequired'] == true;
          }
        }
      } catch (_) {
        // Ignore security probe error; health confirmed live host
      }

      return DiscoveredHost(
        url: baseUrl,
        hostname: hostname,
        hostDisplayName: hostDisplayName,
        port: port,
        pinRequired: pinRequired,
        latencyMs: sw.elapsedMilliseconds,
      );
    } catch (_) {
      return null;
    } finally {
      client.close(force: true);
    }
  }

  /// Scans active Wi-Fi / LAN IPv4 /24 subnets for running DragonGroup LocalBridge LAN hubs.
  Future<List<DiscoveredHost>> scanLocalSubnet({
    int port = kDefaultHubPort,
    void Function(double progress)? onProgress,
    bool Function()? isCancelled,
  }) async {
    final interfaces = await NetworkInterface.list(
      type: InternetAddressType.IPv4,
      includeLoopback: false,
      includeLinkLocal: false,
    );

    final prefixes = <String>{};
    for (final iface in interfaces) {
      for (final addr in iface.addresses) {
        final parts = addr.address.split('.');
        if (parts.length == 4 && _isPrivateLanIp(addr.address)) {
          prefixes.add('${parts[0]}.${parts[1]}.${parts[2]}');
        }
      }
    }

    if (prefixes.isEmpty) {
      onProgress?.call(1.0);
      return const [];
    }

    final candidates = <String>[];
    for (final prefix in prefixes) {
      for (var lastOctet = 1; lastOctet <= 254; lastOctet++) {
        candidates.add('http://$prefix.$lastOctet:$port');
      }
    }

    final found = <String, DiscoveredHost>{};
    const batchSize = 32;
    var processed = 0;

    for (var i = 0; i < candidates.length; i += batchSize) {
      if (isCancelled?.call() == true) break;
      final end = (i + batchSize) > candidates.length ? candidates.length : i + batchSize;
      final batch = candidates.sublist(i, end);

      final results = await Future.wait(
        batch.map(
          (url) => probeHost(
            url,
            timeout: const Duration(milliseconds: 650),
          ),
        ),
      );

      for (final host in results) {
        if (host != null) {
          found[host.url] = host;
        }
      }

      processed = end;
      onProgress?.call(processed / candidates.length);
    }

    final list = found.values.toList()
      ..sort((a, b) => a.latencyMs.compareTo(b.latencyMs));
    return list;
  }

  static bool _isPrivateLanIp(String ip) {
    final parts = ip.split('.').map(int.tryParse).toList();
    if (parts.length != 4 || parts.any((p) => p == null)) return false;
    final a = parts[0]!;
    final b = parts[1]!;
    if (a == 10) return true;
    if (a == 192 && b == 168) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    return false;
  }
}
