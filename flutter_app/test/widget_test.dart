import 'package:dragongroup_localbridge_mobile/constants/branding.dart';
import 'package:dragongroup_localbridge_mobile/models/workspace_models.dart';
import 'package:dragongroup_localbridge_mobile/services/apk_update_service.dart';
import 'package:dragongroup_localbridge_mobile/services/lan_discovery_service.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('LanDiscoveryService.normalizeAndValidateHostUrl', () {
    test('normalizes bare IPv4 address with default port 3000', () {
      expect(
        LanDiscoveryService.normalizeAndValidateHostUrl('192.168.1.42'),
        'http://192.168.1.42:3000',
      );
    });

    test('preserves explicit http/https host and port', () {
      expect(
        LanDiscoveryService.normalizeAndValidateHostUrl('http://10.0.0.15:3000/'),
        'http://10.0.0.15:3000',
      );
      expect(
        LanDiscoveryService.normalizeAndValidateHostUrl('https://hub.local:8443'),
        'https://hub.local:8443',
      );
    });

    test('rejects unsafe or empty QR schemes', () {
      expect(LanDiscoveryService.normalizeAndValidateHostUrl(''), isNull);
      expect(
        LanDiscoveryService.normalizeAndValidateHostUrl('javascript:alert(1)'),
        isNull,
      );
      expect(
        LanDiscoveryService.normalizeAndValidateHostUrl('file:///etc/passwd'),
        isNull,
      );
    });
  });

  test('immutable system branding and owner constants', () {
    expect(kSystemBrandName, 'DragonGroup LocalBridge LAN');
    expect(kSystemOwner, 'PPGIAU Karunarathna');
    expect(kAppVersion, '1.2.4');
  });

  test('ApkUpdateService.compareSemver detects newer tags', () {
    expect(ApkUpdateService.compareSemver('1.2.3', 'v1.2.4'), 1);
    expect(ApkUpdateService.compareSemver('1.2.0', 'v1.2.0'), 0);
    expect(ApkUpdateService.compareSemver('1.2.0', '1.1.9'), -1);
  });

  test('WorkspaceSnapshot parses textSnippets from JSON', () {
    final snap = WorkspaceSnapshot.fromJson({
      'files': [],
      'textSnippets': [
        {
          'id': 'txt_1',
          'text': 'https://192.168.1.250:3000',
          'title': 'Host URL',
          'createdByDevice': 'Pixel-8',
          'createdByIp': '192.168.1.44',
          'createdAt': '2026-12-20T00:00:00.000Z',
        },
      ],
      'hostShares': [],
      'printers': [],
      'printJobs': [],
      'hostHostname': 'office-pc',
      'osSpoolerAvailable': true,
      'osSpoolerMessage': 'Ready',
      'security': {
        'pinRequired': false,
        'authenticated': true,
        'isHostClient': false,
        'ownerName': 'PPGIAU Karunarathna',
        'hostDisplayName': 'DragonGroup LocalBridge LAN',
        'maxFileSizeMb': 10240,
      },
    });
    expect(snap.textSnippets.length, 1);
    expect(snap.textSnippets.first.id, 'txt_1');
    expect(snap.textSnippets.first.title, 'Host URL');
    expect(snap.textSnippets.first.text, 'https://192.168.1.250:3000');
  });
}
