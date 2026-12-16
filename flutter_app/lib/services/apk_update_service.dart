import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../constants/branding.dart';
import '../models/workspace_models.dart';
import 'lan_api_client.dart';

class ApkUpdateService {
  static const String _prefGitHubPatKey = 'dragongroup_mobile_github_pat_v1';
  static const int _maxApkBytes = 250 * 1024 * 1024;

  static int compareSemver(String? aRaw, String? bRaw) {
    List<int>? parse(String? raw) {
      if (raw == null || raw.trim().isEmpty) return null;
      final cleaned =
          raw.trim().replaceFirst(RegExp(r'^v', caseSensitive: false), '').split(RegExp(r'[+-]'))[0];
      final parts = cleaned.split('.').map((p) => int.tryParse(p)).toList();
      if (parts.isEmpty || parts.any((e) => e == null || e < 0)) return null;
      return [
        parts[0]!,
        parts.length > 1 ? parts[1]! : 0,
        parts.length > 2 ? parts[2]! : 0,
      ];
    }

    final a = parse(aRaw);
    final b = parse(bRaw);
    if (a == null || b == null) return 0;
    for (var i = 0; i < 3; i++) {
      if (b[i] > a[i]) return 1;
      if (b[i] < a[i]) return -1;
    }
    return 0;
  }

  Future<String> getSavedGitHubPat() async {
    final prefs = await SharedPreferences.getInstance();
    return (prefs.getString(_prefGitHubPatKey) ?? '').trim();
  }

  Future<void> saveGitHubPat(String pat) async {
    final prefs = await SharedPreferences.getInstance();
    final trimmed = pat.trim();
    if (trimmed.isEmpty) {
      await prefs.remove(_prefGitHubPatKey);
    } else {
      await prefs.setString(_prefGitHubPatKey, trimmed);
    }
  }

  bool _isAllowedGitHubHost(String hostname) {
    final host = hostname.toLowerCase();
    return host == 'github.com' ||
        host == 'api.github.com' ||
        host == 'codeload.github.com' ||
        host.endsWith('.github.com') ||
        host.endsWith('.githubusercontent.com') ||
        host.endsWith('.blob.core.windows.net') ||
        host.endsWith('.s3.amazonaws.com');
  }

  Future<MobileApkUpdateInfo> _checkDirectGitHub(String pat) async {
    final headers = <String, String>{
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'DragonGroup-LocalBridge-Android',
      'X-GitHub-Api-Version': '2022-11-28',
      if (pat.isNotEmpty) 'Authorization': 'Bearer $pat',
    };

    final uri = Uri.parse(
      'https://api.github.com/repos/$kGitHubRepoOwner/$kGitHubRepoName/releases?per_page=5',
    );
    final res = await http.get(uri, headers: headers).timeout(const Duration(seconds: 12));

    if (res.statusCode == 401 || res.statusCode == 403) {
      return const MobileApkUpdateInfo(
        currentVersion: kAppVersion,
        latestVersion: null,
        latestTag: null,
        latestCommit: null,
        updateAvailable: false,
        apkAvailable: false,
        source: 'none',
        apkFilename: 'DragonGroup-LocalBridge-LAN.apk',
        apkSizeBytes: 0,
        releaseNotes: null,
        checkedAt: null,
        tokenConfigured: false,
        authRequired: true,
        detail: 'GitHub rejected the PAT. Check token validity and read permissions.',
      );
    }

    if (res.statusCode == 404) {
      return MobileApkUpdateInfo(
        currentVersion: kAppVersion,
        latestVersion: null,
        latestTag: null,
        latestCommit: null,
        updateAvailable: false,
        apkAvailable: false,
        source: 'none',
        apkFilename: 'DragonGroup-LocalBridge-LAN.apk',
        apkSizeBytes: 0,
        releaseNotes: null,
        checkedAt: DateTime.now().toIso8601String(),
        tokenConfigured: pat.isNotEmpty,
        authRequired: pat.isEmpty,
        detail: pat.isEmpty
            ? 'Private repository requires either Main Host connection (Host Relay) or a GitHub PAT below.'
            : 'No Releases accessible with this PAT.',
      );
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw Exception('GitHub Releases check failed (HTTP ${res.statusCode}).');
    }

    final list = (jsonDecode(res.body) as List).whereType<Map<String, dynamic>>();
    Map<String, dynamic>? pickedRelease;
    Map<String, dynamic>? apkAsset;

    for (final rel in list) {
      if (rel['draft'] == true) continue;
      final assets =
          ((rel['assets'] as List?) ?? const []).whereType<Map<String, dynamic>>();
      for (final asset in assets) {
        final name = ((asset['name'] as String?) ?? '').toLowerCase();
        if (name.endsWith('.apk')) {
          pickedRelease = rel;
          apkAsset = asset;
          break;
        }
      }
      if (pickedRelease != null) break;
    }

    if (pickedRelease == null || apkAsset == null) {
      return MobileApkUpdateInfo(
        currentVersion: kAppVersion,
        latestVersion: null,
        latestTag: null,
        latestCommit: null,
        updateAvailable: false,
        apkAvailable: false,
        source: 'none',
        apkFilename: 'DragonGroup-LocalBridge-LAN.apk',
        apkSizeBytes: 0,
        releaseNotes: null,
        checkedAt: DateTime.now().toIso8601String(),
        tokenConfigured: pat.isNotEmpty,
        authRequired: false,
        detail: 'No .apk asset is attached to a GitHub Release yet.',
      );
    }

    final tag = (pickedRelease['tag_name'] as String?)?.trim() ?? '';
    final latestVer = tag.replaceFirst(RegExp(r'^v', caseSensitive: false), '');
    final isNewer = compareSemver(kAppVersion, latestVer) > 0;
    final assetName = (apkAsset['name'] as String?) ?? 'DragonGroup-LocalBridge-LAN.apk';
    final assetSize = (apkAsset['size'] as num?)?.toInt() ?? 0;

    return MobileApkUpdateInfo(
      currentVersion: kAppVersion,
      latestVersion: latestVer,
      latestTag: tag,
      latestCommit: null,
      updateAvailable: isNewer,
      apkAvailable: true,
      source: 'github-release',
      apkFilename: assetName,
      apkSizeBytes: assetSize,
      releaseNotes: (pickedRelease['body'] as String?)?.trim(),
      checkedAt: DateTime.now().toIso8601String(),
      tokenConfigured: pat.isNotEmpty,
      authRequired: false,
      detail: isNewer
          ? 'APK $tag (${(assetSize / (1024 * 1024)).toStringAsFixed(1)} MB) ready via Direct GitHub.'
          : 'Installed v$kAppVersion is up to date ($tag).',
      directDownloadUrl: apkAsset['url'] as String?,
      useDirectGitHub: true,
    );
  }

  Future<MobileApkUpdateInfo> checkForUpdates({
    LanApiClient? hostApi,
    String? directPat,
  }) async {
    final pat = (directPat ?? await getSavedGitHubPat()).trim();

    if (hostApi != null) {
      try {
        final relayInfo = await hostApi.checkMobileApkUpdate(kAppVersion);
        if (relayInfo.apkAvailable || pat.isEmpty) {
          return relayInfo;
        }
      } catch (_) {
        if (pat.isEmpty) rethrow;
      }
    }

    return _checkDirectGitHub(pat);
  }

  Future<File> _downloadDirectGitHubApk({
    required String initialUrl,
    required String pat,
    required String fileName,
    void Function(int received, int total)? onProgress,
  }) async {
    final tempDir = await getTemporaryDirectory();
    final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final outFile = File('${tempDir.path}/$safeName');

    final client = HttpClient();
    try {
      Uri currentUri = Uri.parse(initialUrl);
      HttpClientResponse? response;

      for (var hop = 0; hop < 5; hop++) {
        if (currentUri.scheme != 'https' || !_isAllowedGitHubHost(currentUri.host)) {
          throw Exception('Blocked unexpected redirect host: ${currentUri.host}');
        }

        final request = await client.getUrl(currentUri);
        request.followRedirects = false;
        request.headers.set('User-Agent', 'DragonGroup-LocalBridge-Android');
        request.headers.set('Accept', 'application/octet-stream');

        // Strictly keep Authorization only on github.com / api.github.com; strip on S3/Azure CDN redirects
        final isGitHubHost =
            currentUri.host == 'api.github.com' || currentUri.host == 'github.com';
        if (isGitHubHost && pat.isNotEmpty) {
          request.headers.set('Authorization', 'Bearer $pat');
        }

        response = await request.close().timeout(const Duration(minutes: 2));
        if (response.statusCode >= 300 && response.statusCode < 400) {
          final location = response.headers.value(HttpHeaders.locationHeader);
          await response.drain<void>();
          if (location == null || location.isEmpty) {
            throw Exception('GitHub redirect missing location header.');
          }
          currentUri = currentUri.resolve(location);
          continue;
        }
        break;
      }

      if (response == null || response.statusCode < 200 || response.statusCode >= 300) {
        throw Exception('GitHub APK download failed (HTTP ${response?.statusCode ?? 0}).');
      }

      final total = response.contentLength;
      if (total > _maxApkBytes) {
        throw Exception('APK size exceeds safety limit.');
      }

      var received = 0;
      final sink = outFile.openWrite();
      try {
        await for (final chunk in response) {
          received += chunk.length;
          if (received > _maxApkBytes) {
            throw Exception('APK exceeded maximum size limit.');
          }
          sink.add(chunk);
          onProgress?.call(received, total);
        }
      } finally {
        await sink.close();
      }
      return outFile;
    } finally {
      client.close(force: true);
    }
  }

  Future<OpenResult> downloadAndInstallApk({
    required MobileApkUpdateInfo info,
    LanApiClient? hostApi,
    String? directPat,
    void Function(double progress)? onProgress,
  }) async {
    final pat = (directPat ?? await getSavedGitHubPat()).trim();
    late final File apkFile;

    if (!info.useDirectGitHub && hostApi != null) {
      apkFile = await hostApi.downloadHostRelayedApk(
        fileName: info.apkFilename,
        onProgress: (received, total) {
          final effectiveTotal = total > 0 ? total : info.apkSizeBytes;
          if (effectiveTotal > 0 && onProgress != null) {
            onProgress((received / effectiveTotal).clamp(0.0, 1.0));
          }
        },
      );
    } else if (info.directDownloadUrl != null && info.directDownloadUrl!.isNotEmpty) {
      apkFile = await _downloadDirectGitHubApk(
        initialUrl: info.directDownloadUrl!,
        pat: pat,
        fileName: info.apkFilename,
        onProgress: (received, total) {
          final effectiveTotal = total > 0 ? total : info.apkSizeBytes;
          if (effectiveTotal > 0 && onProgress != null) {
            onProgress((received / effectiveTotal).clamp(0.0, 1.0));
          }
        },
      );
    } else {
      throw Exception('No APK download source is available.');
    }

    onProgress?.call(1.0);
    return OpenFilex.open(
      apkFile.path,
      type: 'application/vnd.android.package-archive',
    );
  }
}
