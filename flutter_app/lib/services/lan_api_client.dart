import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import '../constants/branding.dart';
import '../models/workspace_models.dart';

class ApiException implements Exception {
  ApiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

/// Client-only REST API service talking strictly to shared collaboration endpoints
/// on the Main Host PC. PIN session tokens remain strictly in volatile memory.
class LanApiClient {
  LanApiClient({required this.baseUrl, this.onUnauthorized});

  final String baseUrl;
  final void Function()? onUnauthorized;

  /// Kept exclusively in RAM — never persisted to SharedPreferences or disk.
  String? _sessionToken;

  String? get sessionToken => _sessionToken;

  void setSessionToken(String? token) {
    _sessionToken = (token != null && token.isNotEmpty) ? token : null;
  }

  void clearSessionToken() {
    _sessionToken = null;
  }

  Map<String, String> get authHeadersMap => _authHeaders();

  Map<String, String> _authHeaders({Map<String, String>? extra}) {
    final map = <String, String>{};
    if (_sessionToken != null && _sessionToken!.isNotEmpty) {
      map['Authorization'] = 'Bearer $_sessionToken';
    }
    if (extra != null) {
      map.addAll(extra);
    }
    return map;
  }

  Future<Map<String, dynamic>> _readJsonResponse(http.Response res) async {
    final text = res.body;
    Map<String, dynamic>? parsed;
    if (text.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(text);
        if (decoded is Map<String, dynamic>) {
          parsed = decoded;
        }
      } catch (_) {
        if (text.trimLeft().startsWith('<')) {
          throw ApiException(
            'Server returned a web page instead of API data. Ensure the host hub is running.',
            statusCode: res.statusCode,
          );
        }
      }
    }

    if (res.statusCode == 401) {
      onUnauthorized?.call();
      throw ApiException(
        (parsed?['error'] as String?) ?? 'LAN access PIN required.',
        statusCode: 401,
      );
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw ApiException(
        (parsed?['error'] as String?) ??
            'Request failed (HTTP ${res.statusCode}).',
        statusCode: res.statusCode,
      );
    }

    return parsed ?? const <String, dynamic>{};
  }

  Future<SecurityStatus> fetchSecurityStatus() async {
    final res = await http
        .get(
          Uri.parse('$baseUrl/api/security/status'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(seconds: 6));
    final json = await _readJsonResponse(res);
    return SecurityStatus.fromJson(json);
  }

  Future<SecurityStatus> unlockWithPin(String pin) async {
    final res = await http
        .post(
          Uri.parse('$baseUrl/api/security/unlock'),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({'pin': pin}),
        )
        .timeout(const Duration(seconds: 8));
    final json = await _readJsonResponse(res);
    final token = json['token'] as String?;
    setSessionToken(token);
    return SecurityStatus.fromJson(
      (json['security'] as Map<String, dynamic>?) ?? const {},
    );
  }

  Future<WorkspaceSnapshot> fetchWorkspace() async {
    final res = await http
        .get(
          Uri.parse('$baseUrl/api/workspace'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(seconds: 10));
    final json = await _readJsonResponse(res);
    return WorkspaceSnapshot.fromJson(json);
  }

  Future<SharedFile> uploadSingleFileChunked({
    required MobileUploadTask task,
    required String deviceName,
    required void Function() onStateChanged,
  }) async {
    final file = File(task.localPath);
    if (!await file.exists()) {
      throw ApiException('Selected file is no longer accessible on this device.');
    }

    final totalBytes = await file.length();
    final initRes = await http
        .post(
          Uri.parse('$baseUrl/api/uploads/init'),
          headers: _authHeaders(extra: {'Content-Type': 'application/json'}),
          body: jsonEncode({
            'fileName': task.fileName,
            'mimeType': 'application/octet-stream',
            'totalBytes': totalBytes,
            'chunkSize': kChunkUploadBytes,
            'fingerprint': '${task.fileName}:$totalBytes',
            'deviceName': deviceName,
          }),
        )
        .timeout(const Duration(seconds: 15));
    final initJson = await _readJsonResponse(initRes);

    final uploadId = initJson['uploadId'] as String;
    final chunkSize = (initJson['chunkSize'] as num).toInt();
    final totalChunks = (initJson['totalChunks'] as num).toInt();
    final uploadedSet = ((initJson['uploadedChunks'] as List?) ?? const [])
        .map((e) => (e as num).toInt())
        .toSet();

    task.uploadSessionId = uploadId;
    task.uploadedBytes = uploadedSet.fold<int>(0, (acc, idx) {
      final start = idx * chunkSize;
      final end = (start + chunkSize) > totalBytes ? totalBytes : (start + chunkSize);
      return acc + (end - start);
    });
    task.progress =
        totalBytes == 0 ? 0 : ((task.uploadedBytes / totalBytes) * 100).round();
    onStateChanged();

    final raf = await file.open(mode: FileMode.read);
    try {
      for (var index = 0; index < totalChunks; index++) {
        if (task.cancelledFlag) {
          await cancelUploadSession(uploadId);
          throw ApiException('Upload cancelled.');
        }

        while (task.pausedFlag) {
          if (task.cancelledFlag) {
            await cancelUploadSession(uploadId);
            throw ApiException('Upload cancelled.');
          }
          await Future<void>.delayed(const Duration(milliseconds: 220));
        }

        if (uploadedSet.contains(index)) continue;

        final start = index * chunkSize;
        final length =
            (start + chunkSize) > totalBytes ? (totalBytes - start) : chunkSize;

        await raf.setPosition(start);
        final Uint8List bytes = length > 0 ? await raf.read(length) : Uint8List(0);

        final sw = Stopwatch()..start();
        final chunkRes = await http
            .put(
              Uri.parse('$baseUrl/api/uploads/$uploadId/chunk?index=$index'),
              headers: _authHeaders(
                extra: {'Content-Type': 'application/octet-stream'},
              ),
              body: bytes,
            )
            .timeout(const Duration(minutes: 5));
        await _readJsonResponse(chunkRes);
        sw.stop();

        task.uploadedBytes =
            (task.uploadedBytes + bytes.length).clamp(0, totalBytes);
        task.progress = totalBytes == 0
            ? 100
            : ((task.uploadedBytes / totalBytes) * 100).round();
        final elapsedSec = sw.elapsedMilliseconds / 1000.0;
        if (elapsedSec > 0.01) {
          task.speedBps = bytes.length / elapsedSec;
        }
        onStateChanged();
      }
    } finally {
      await raf.close();
    }

    final completeRes = await http
        .post(
          Uri.parse('$baseUrl/api/uploads/$uploadId/complete'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(minutes: 2));
    final completeJson = await _readJsonResponse(completeRes);
    return SharedFile.fromJson(
      (completeJson['file'] as Map<String, dynamic>?) ?? const {},
    );
  }

  Future<void> cancelUploadSession(String uploadId) async {
    try {
      await http
          .delete(
            Uri.parse('$baseUrl/api/uploads/$uploadId'),
            headers: _authHeaders(),
          )
          .timeout(const Duration(seconds: 5));
    } catch (_) {
      // ignore network error on cancel
    }
  }

  Future<void> deleteVaultFile(String fileId) async {
    final res = await http
        .delete(
          Uri.parse('$baseUrl/api/files/$fileId'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(seconds: 8));
    await _readJsonResponse(res);
  }

  Future<SharedTextItem> shareTextSnippet({
    required String text,
    String? title,
    required String deviceName,
  }) async {
    final cleanTitle = title?.trim();
    final res = await http
        .post(
          Uri.parse('$baseUrl/api/texts'),
          headers: _authHeaders(
            extra: {
              'Content-Type': 'application/json',
              'X-Device-Name': deviceName,
            },
          ),
          body: jsonEncode({
            'text': text,
            if (cleanTitle != null && cleanTitle.isNotEmpty) 'title': cleanTitle,
            'deviceName': deviceName,
          }),
        )
        .timeout(const Duration(seconds: 10));
    final json = await _readJsonResponse(res);
    return SharedTextItem.fromJson(
      (json['item'] as Map<String, dynamic>?) ?? const {},
    );
  }

  Future<void> deleteTextSnippet(String textId) async {
    final res = await http
        .delete(
          Uri.parse('$baseUrl/api/texts/${Uri.encodeComponent(textId)}'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(seconds: 8));
    await _readJsonResponse(res);
  }

  Future<void> clearTextSnippets() async {
    final res = await http
        .delete(
          Uri.parse('$baseUrl/api/texts'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(seconds: 8));
    await _readJsonResponse(res);
  }

  Future<HostShareBrowseResult> browseHostShare(
    String shareId, {
    String relativePath = '',
  }) async {
    final uri = Uri.parse(
      '$baseUrl/api/host-shares/${Uri.encodeComponent(shareId)}/browse',
    ).replace(queryParameters: {'path': relativePath});
    final res = await http
        .get(uri, headers: _authHeaders())
        .timeout(const Duration(seconds: 10));
    final json = await _readJsonResponse(res);
    return HostShareBrowseResult.fromJson(json);
  }

  Future<Uint8List> fetchPreviewBytes({
    required Uri url,
    int maxBytes = 15 * 1024 * 1024,
  }) async {
    final res = await http
        .get(url, headers: _authHeaders())
        .timeout(const Duration(seconds: 20));
    if (res.statusCode == 401) {
      onUnauthorized?.call();
      throw ApiException('LAN access PIN required.', statusCode: 401);
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw ApiException('Preview unavailable (HTTP ${res.statusCode}).');
    }
    if (res.bodyBytes.length > maxBytes) {
      return Uint8List.sublistView(res.bodyBytes, 0, maxBytes);
    }
    return res.bodyBytes;
  }

  Uri buildVaultDownloadUri(String fileId, {bool inline = false}) {
    return Uri.parse('$baseUrl/api/files/${Uri.encodeComponent(fileId)}/download')
        .replace(queryParameters: inline ? {'inline': '1'} : null);
  }

  Uri buildHostDownloadUri(HostFileEntry file, {bool inline = false}) {
    final params = <String, String>{'path': file.relativePath};
    if (inline) params['inline'] = '1';
    if (file.mediaToken != null && file.mediaToken!.isNotEmpty) {
      params['mt'] = file.mediaToken!;
    }
    return Uri.parse(
      '$baseUrl/api/host-shares/${Uri.encodeComponent(file.shareId)}/download',
    ).replace(queryParameters: params);
  }

  Future<File> downloadToDevice({
    required Uri uri,
    required String fileName,
    void Function(int received, int total)? onProgress,
  }) async {
    final docsDir = await getApplicationDocumentsDirectory();
    final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final targetDir = Directory('${docsDir.path}/LocalBridgeDownloads');
    if (!await targetDir.exists()) {
      await targetDir.create(recursive: true);
    }
    final outFile = File('${targetDir.path}/$safeName');

    final client = HttpClient();
    try {
      final request = await client.getUrl(uri);
      if (_sessionToken != null && _sessionToken!.isNotEmpty) {
        request.headers.set('Authorization', 'Bearer $_sessionToken');
      }
      final response = await request.close();
      if (response.statusCode == 401) {
        onUnauthorized?.call();
        throw ApiException('LAN access PIN required.', statusCode: 401);
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw ApiException('Download failed (HTTP ${response.statusCode}).');
      }

      final total = response.contentLength;
      var received = 0;
      final sink = outFile.openWrite();
      try {
        await for (final chunk in response) {
          sink.add(chunk);
          received += chunk.length;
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

  Future<List<PrinterTarget>> rescanPrinters() async {
    final res = await http
        .post(
          Uri.parse('$baseUrl/api/printers/rescan'),
          headers: _authHeaders(),
        )
        .timeout(const Duration(seconds: 15));
    final json = await _readJsonResponse(res);
    return ((json['printers'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(PrinterTarget.fromJson)
        .toList();
  }

  Future<PrintJob> submitPrintJob({
    String? fileId,
    String? hostShareId,
    String? hostRelativePath,
    required String printerId,
    required String submittedBy,
    int copies = 1,
    String orientation = 'portrait',
    String duplex = 'simplex',
    String colorMode = 'color',
  }) async {
    final res = await http
        .post(
          Uri.parse('$baseUrl/api/print-jobs'),
          headers: _authHeaders(extra: {'Content-Type': 'application/json'}),
          body: jsonEncode({
            if (fileId != null) 'fileId': fileId,
            if (hostShareId != null) 'hostShareId': hostShareId,
            if (hostRelativePath != null) 'hostRelativePath': hostRelativePath,
            'printerId': printerId,
            'submittedBy': submittedBy,
            'copies': copies,
            'orientation': orientation,
            'duplex': duplex,
            'colorMode': colorMode,
          }),
        )
        .timeout(const Duration(seconds: 15));
    final json = await _readJsonResponse(res);
    return PrintJob.fromJson(
      (json['job'] as Map<String, dynamic>?) ?? const {},
    );
  }

  Future<MobileApkUpdateInfo> checkMobileApkUpdate(String currentVersion) async {
    final uri = Uri.parse('$baseUrl/api/mobile-app/update-check')
        .replace(queryParameters: {'currentVersion': currentVersion});
    final res = await http
        .get(uri, headers: _authHeaders())
        .timeout(const Duration(seconds: 15));
    final json = await _readJsonResponse(res);
    return MobileApkUpdateInfo.fromJson(json);
  }

  Future<File> downloadHostRelayedApk({
    String fileName = 'DragonGroup-LocalBridge-LAN-update.apk',
    void Function(int received, int total)? onProgress,
  }) async {
    final tempDir = await getTemporaryDirectory();
    final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final outFile = File('${tempDir.path}/$safeName');
    final uri = Uri.parse('$baseUrl/api/mobile-app/remote-apk');

    final client = HttpClient();
    try {
      final request = await client.getUrl(uri);
      if (_sessionToken != null && _sessionToken!.isNotEmpty) {
        request.headers.set('Authorization', 'Bearer $_sessionToken');
      }
      final response = await request.close().timeout(const Duration(minutes: 3));
      if (response.statusCode == 401) {
        onUnauthorized?.call();
        throw ApiException('LAN access PIN required.', statusCode: 401);
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw ApiException('APK download failed (HTTP ${response.statusCode}).');
      }

      final total = response.contentLength;
      var received = 0;
      final sink = outFile.openWrite();
      try {
        await for (final chunk in response) {
          sink.add(chunk);
          received += chunk.length;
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
}

