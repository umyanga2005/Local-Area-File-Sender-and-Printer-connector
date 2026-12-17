import 'package:dragongroup_localbridge_mobile/constants/branding.dart';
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
    expect(kAppVersion, '1.2.1');
  });

  test('ApkUpdateService.compareSemver detects newer tags', () {
    expect(ApkUpdateService.compareSemver('1.2.0', 'v1.2.1'), 1);
    expect(ApkUpdateService.compareSemver('1.2.0', 'v1.2.0'), 0);
    expect(ApkUpdateService.compareSemver('1.2.0', '1.1.9'), -1);
  });
}
