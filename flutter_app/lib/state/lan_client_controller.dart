import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../constants/branding.dart';
import '../models/workspace_models.dart';
import '../services/lan_api_client.dart';
import '../services/lan_discovery_service.dart';

class LanClientController extends ChangeNotifier {
  static const String _prefRecentHostsKey = 'dragongroup_recent_hosts_v1';
  static const String _prefDeviceNameKey = 'dragongroup_mobile_device_name_v1';

  final LanDiscoveryService discoveryService = LanDiscoveryService();

  LanApiClient? _api;
  WebSocketChannel? _ws;
  StreamSubscription<dynamic>? _wsSub;
  Timer? _pingTimer;
  Timer? _reconnectTimer;
  bool _manualDisconnect = false;

  ConnectionPhase phase = ConnectionPhase.disconnected;
  String? activeHostUrl;
  String? activeHostLabel;
  int? latencyMs;
  String? errorMessage;

  String deviceName = Platform.isIOS ? 'iPhone-Client' : 'Android-Client';
  List<String> recentHosts = [];

  SecurityStatus? security;
  WorkspaceSnapshot? snapshot;
  final List<MobileUploadTask> uploads = [];

  bool scanningLan = false;
  double lanScanProgress = 0;
  bool _cancelLanScanFlag = false;
  List<DiscoveredHost> discoveredHosts = [];

  LanApiClient? get api => _api;

  String get effectiveHostTitle =>
      security?.hostDisplayName ??
      snapshot?.hostHostname ??
      activeHostLabel ??
      kSystemBrandName;

  Future<void> initPreferences() async {
    final prefs = await SharedPreferences.getInstance();
    recentHosts = prefs.getStringList(_prefRecentHostsKey) ?? [];
    final savedName = prefs.getString(_prefDeviceNameKey);
    if (savedName != null && savedName.trim().isNotEmpty) {
      deviceName = savedName.trim();
    }
    notifyListeners();
  }

  Future<void> setDeviceName(String nextName) async {
    final clean = nextName.trim();
    if (clean.isEmpty) return;
    deviceName = clean.length > 48 ? clean.substring(0, 48) : clean;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_prefDeviceNameKey, deviceName);
    try {
      _ws?.sink.add(
        jsonEncode({'type': 'device:rename', 'deviceName': deviceName}),
      );
    } catch (_) {}
    notifyListeners();
  }

  Future<void> _rememberHostUrl(String url) async {
    recentHosts.remove(url);
    recentHosts.insert(0, url);
    if (recentHosts.length > 6) {
      recentHosts = recentHosts.sublist(0, 6);
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(_prefRecentHostsKey, recentHosts);
  }

  Future<void> scanLanForHosts() async {
    if (scanningLan) return;
    _cancelLanScanFlag = false;
    scanningLan = true;
    lanScanProgress = 0;
    errorMessage = null;
    notifyListeners();

    try {
      discoveredHosts = await discoveryService.scanLocalSubnet(
        port: kDefaultHubPort,
        isCancelled: () => _cancelLanScanFlag,
        onProgress: (p) {
          lanScanProgress = p;
          notifyListeners();
        },
      );
    } catch (e) {
      errorMessage = 'Could not scan Wi-Fi subnet: $e';
    } finally {
      scanningLan = false;
      notifyListeners();
    }
  }

  void cancelLanScan() {
    _cancelLanScanFlag = true;
  }

  Future<void> connectToHost(String rawUrl) async {
    final normalized = LanDiscoveryService.normalizeAndValidateHostUrl(rawUrl);
    if (normalized == null) {
      errorMessage =
          'Enter a valid host IP or URL (for example 192.168.1.50 or http://192.168.1.50:3000).';
      notifyListeners();
      return;
    }

    _teardownRealtime();
    _manualDisconnect = false;
    phase = ConnectionPhase.connecting;
    errorMessage = null;
    activeHostUrl = normalized;
    notifyListeners();

    final hostInfo = await discoveryService.probeHost(
      normalized,
      timeout: const Duration(seconds: 4),
    );
    if (hostInfo == null) {
      phase = ConnectionPhase.disconnected;
      errorMessage =
          'Could not reach DragonGroup LocalBridge LAN at $normalized. Verify both devices are on the same Wi-Fi/LAN and port 3000 is open.';
      notifyListeners();
      return;
    }

    activeHostLabel = hostInfo.hostDisplayName;
    await _rememberHostUrl(normalized);

    _api = LanApiClient(
      baseUrl: normalized,
      onUnauthorized: _handleUnauthorized,
    );

    try {
      final sec = await _api!.fetchSecurityStatus();
      security = sec;
      if (sec.pinRequired && !sec.authenticated) {
        phase = ConnectionPhase.locked;
        notifyListeners();
        return;
      }

      await _loadWorkspaceAndSocket();
    } catch (e) {
      phase = ConnectionPhase.disconnected;
      errorMessage = e.toString();
      notifyListeners();
    }
  }

  Future<void> unlockWithPin(String pin, String nextDeviceName) async {
    if (_api == null) return;
    await setDeviceName(nextDeviceName);
    final sec = await _api!.unlockWithPin(pin);
    security = sec;
    await _loadWorkspaceAndSocket();
  }

  Future<void> _loadWorkspaceAndSocket() async {
    if (_api == null) return;
    final snap = await _api!.fetchWorkspace();
    snapshot = snap;
    security = snap.security;
    phase = ConnectionPhase.connected;
    errorMessage = null;
    notifyListeners();
    _connectWebSocket();
  }

  void _handleUnauthorized() {
    _api?.clearSessionToken();
    _teardownRealtime();
    phase = ConnectionPhase.locked;
    notifyListeners();
  }

  void _connectWebSocket() {
    if (_manualDisconnect || activeHostUrl == null || _api == null) return;

    _wsSub?.cancel();
    _ws?.sink.close();
    _pingTimer?.cancel();

    final httpUri = Uri.parse(activeHostUrl!);
    final wsScheme = httpUri.scheme == 'https' ? 'wss' : 'ws';
    final wsUri = Uri(
      scheme: wsScheme,
      host: httpUri.host,
      port: httpUri.port,
      path: '/ws',
    );

    try {
      final channel = WebSocketChannel.connect(wsUri);
      _ws = channel;

      channel.sink.add(
        jsonEncode({
          'type': 'hello',
          'deviceName': deviceName,
          'osLabel': Platform.isIOS ? 'iOS Mobile' : 'Android Mobile',
          if (_api?.sessionToken != null) 'token': _api!.sessionToken,
        }),
      );

      _pingTimer = Timer.periodic(const Duration(seconds: 12), (_) {
        try {
          channel.sink.add(
            jsonEncode({
              'type': 'ping',
              'ts': DateTime.now().millisecondsSinceEpoch,
            }),
          );
        } catch (_) {}
      });

      _wsSub = channel.stream.listen(
        (raw) => _handleWsMessage(raw),
        onDone: _scheduleReconnect,
        onError: (_) => _scheduleReconnect(),
      );
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _scheduleReconnect() {
    if (_manualDisconnect ||
        phase == ConnectionPhase.disconnected ||
        phase == ConnectionPhase.locked) {
      return;
    }
    phase = ConnectionPhase.reconnecting;
    notifyListeners();

    _reconnectTimer?.cancel();
    _reconnectTimer = Timer(const Duration(seconds: 2), () async {
      if (_manualDisconnect || _api == null) return;
      try {
        final sec = await _api!.fetchSecurityStatus();
        security = sec;
        if (sec.pinRequired && !sec.authenticated) {
          _handleUnauthorized();
          return;
        }
        await _loadWorkspaceAndSocket();
      } catch (_) {
        _scheduleReconnect();
      }
    });
  }

  void _handleWsMessage(dynamic raw) {
    if (raw is! String) return;
    Map<String, dynamic> msg;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return;
      msg = decoded;
    } catch (_) {
      return;
    }

    final type = msg['type'] as String?;
    switch (type) {
      case 'pong':
        final ts = (msg['ts'] as num?)?.toInt();
        if (ts != null) {
          latencyMs =
              (DateTime.now().millisecondsSinceEpoch - ts).clamp(0, 9999);
          notifyListeners();
        }
        break;
      case 'snapshot':
        final data = msg['data'] as Map<String, dynamic>?;
        if (data != null) {
          snapshot = WorkspaceSnapshot.fromJson(data);
          security = snapshot!.security;
          phase = ConnectionPhase.connected;
          notifyListeners();
        }
        break;
      case 'file:added':
        final fileJson = msg['file'] as Map<String, dynamic>?;
        if (fileJson != null && snapshot != null) {
          final nextFile = SharedFile.fromJson(fileJson);
          final updated = [
            nextFile,
            ...snapshot!.files.where((f) => f.id != nextFile.id),
          ];
          snapshot = WorkspaceSnapshot(
            files: updated,
            textSnippets: snapshot!.textSnippets,
            hostShares: snapshot!.hostShares,
            printers: snapshot!.printers,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'file:deleted':
        final fileId = msg['fileId'] as String?;
        if (fileId != null && snapshot != null) {
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files.where((f) => f.id != fileId).toList(),
            textSnippets: snapshot!.textSnippets,
            hostShares: snapshot!.hostShares,
            printers: snapshot!.printers,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'text:added':
        final itemJson = msg['item'] as Map<String, dynamic>?;
        if (itemJson != null && snapshot != null) {
          final nextItem = SharedTextItem.fromJson(itemJson);
          final updated = [
            nextItem,
            ...snapshot!.textSnippets.where((t) => t.id != nextItem.id),
          ].take(200).toList();
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files,
            textSnippets: updated,
            hostShares: snapshot!.hostShares,
            printers: snapshot!.printers,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'text:deleted':
        final textId = msg['textId'] as String?;
        if (textId != null && snapshot != null) {
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files,
            textSnippets:
                snapshot!.textSnippets.where((t) => t.id != textId).toList(),
            hostShares: snapshot!.hostShares,
            printers: snapshot!.printers,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'texts:cleared':
        if (snapshot != null) {
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files,
            textSnippets: const [],
            hostShares: snapshot!.hostShares,
            printers: snapshot!.printers,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'host-shares:updated':
        final list = ((msg['hostShares'] as List?) ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(HostShare.fromJson)
            .toList();
        if (snapshot != null) {
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files,
            textSnippets: snapshot!.textSnippets,
            hostShares: list,
            printers: snapshot!.printers,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'printers:updated':
        final list = ((msg['printers'] as List?) ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(PrinterTarget.fromJson)
            .toList();
        if (snapshot != null) {
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files,
            textSnippets: snapshot!.textSnippets,
            hostShares: snapshot!.hostShares,
            printers: list,
            printJobs: snapshot!.printJobs,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'print:updated':
        final jobJson = msg['job'] as Map<String, dynamic>?;
        if (jobJson != null && snapshot != null) {
          final nextJob = PrintJob.fromJson(jobJson);
          final existingIdx =
              snapshot!.printJobs.indexWhere((j) => j.id == nextJob.id);
          final updated = List<PrintJob>.from(snapshot!.printJobs);
          if (existingIdx >= 0) {
            updated[existingIdx] = nextJob;
          } else {
            updated.insert(0, nextJob);
          }
          snapshot = WorkspaceSnapshot(
            files: snapshot!.files,
            textSnippets: snapshot!.textSnippets,
            hostShares: snapshot!.hostShares,
            printers: snapshot!.printers,
            printJobs: updated,
            hostHostname: snapshot!.hostHostname,
            osSpoolerAvailable: snapshot!.osSpoolerAvailable,
            osSpoolerMessage: snapshot!.osSpoolerMessage,
            security: snapshot!.security,
          );
          notifyListeners();
        }
        break;
      case 'security:updated':
        final secJson = msg['security'] as Map<String, dynamic>?;
        if (secJson != null) {
          final nextSec = SecurityStatus.fromJson(secJson);
          security = nextSec;
          if (nextSec.pinRequired && !nextSec.authenticated) {
            _handleUnauthorized();
          } else {
            notifyListeners();
          }
        }
        break;
      case 'error':
        final message = msg['message'] as String?;
        if (message != null &&
            message.toLowerCase().contains('authentication')) {
          _handleUnauthorized();
        }
        break;
    }
  }

  Future<SharedTextItem> shareTextSnippet(String text, {String? title}) async {
    final currentApi = _api;
    if (currentApi == null) {
      throw ApiException('Not connected to a host.');
    }
    final created = await currentApi.shareTextSnippet(
      text: text,
      title: title,
      deviceName: deviceName,
    );
    if (snapshot != null) {
      final updated = [
        created,
        ...snapshot!.textSnippets.where((t) => t.id != created.id),
      ].take(200).toList();
      snapshot = WorkspaceSnapshot(
        files: snapshot!.files,
        textSnippets: updated,
        hostShares: snapshot!.hostShares,
        printers: snapshot!.printers,
        printJobs: snapshot!.printJobs,
        hostHostname: snapshot!.hostHostname,
        osSpoolerAvailable: snapshot!.osSpoolerAvailable,
        osSpoolerMessage: snapshot!.osSpoolerMessage,
        security: snapshot!.security,
      );
      notifyListeners();
    }
    return created;
  }

  Future<void> deleteTextSnippet(String textId) async {
    final currentApi = _api;
    if (currentApi == null) {
      throw ApiException('Not connected to a host.');
    }
    await currentApi.deleteTextSnippet(textId);
    if (snapshot != null) {
      snapshot = WorkspaceSnapshot(
        files: snapshot!.files,
        textSnippets:
            snapshot!.textSnippets.where((t) => t.id != textId).toList(),
        hostShares: snapshot!.hostShares,
        printers: snapshot!.printers,
        printJobs: snapshot!.printJobs,
        hostHostname: snapshot!.hostHostname,
        osSpoolerAvailable: snapshot!.osSpoolerAvailable,
        osSpoolerMessage: snapshot!.osSpoolerMessage,
        security: snapshot!.security,
      );
      notifyListeners();
    }
  }

  Future<void> clearTextSnippets() async {
    final currentApi = _api;
    if (currentApi == null) {
      throw ApiException('Not connected to a host.');
    }
    await currentApi.clearTextSnippets();
    if (snapshot != null) {
      snapshot = WorkspaceSnapshot(
        files: snapshot!.files,
        textSnippets: const [],
        hostShares: snapshot!.hostShares,
        printers: snapshot!.printers,
        printJobs: snapshot!.printJobs,
        hostHostname: snapshot!.hostHostname,
        osSpoolerAvailable: snapshot!.osSpoolerAvailable,
        osSpoolerMessage: snapshot!.osSpoolerMessage,
        security: snapshot!.security,
      );
      notifyListeners();
    }
  }

  Future<void> uploadLocalFiles(List<({String name, String path, int size})> picked) async {
    if (_api == null || picked.isEmpty) return;

    for (final item in picked) {
      final task = MobileUploadTask(
        id: '${DateTime.now().microsecondsSinceEpoch}_${item.name}',
        fileName: item.name,
        localPath: item.path,
        totalBytes: item.size,
      );
      uploads.insert(0, task);
      notifyListeners();

      try {
        await _api!.uploadSingleFileChunked(
          task: task,
          deviceName: deviceName,
          onStateChanged: notifyListeners,
        );
        task.status = UploadTransferStatus.completed;
        task.progress = 100;
        notifyListeners();
        Future<void>.delayed(const Duration(seconds: 3), () {
          uploads.removeWhere((t) => t.id == task.id);
          notifyListeners();
        });
      } catch (e) {
        if (task.cancelledFlag) {
          uploads.removeWhere((t) => t.id == task.id);
        } else {
          task.status = UploadTransferStatus.error;
          task.error = e.toString();
        }
        notifyListeners();
      }
    }
  }

  void pauseUpload(String taskId) {
    final idx = uploads.indexWhere((t) => t.id == taskId);
    if (idx < 0) return;
    uploads[idx].pausedFlag = true;
    uploads[idx].status = UploadTransferStatus.paused;
    notifyListeners();
  }

  void resumeUpload(String taskId) {
    final idx = uploads.indexWhere((t) => t.id == taskId);
    if (idx < 0) return;
    uploads[idx].pausedFlag = false;
    uploads[idx].status = UploadTransferStatus.uploading;
    notifyListeners();
  }

  Future<void> cancelUpload(String taskId) async {
    final idx = uploads.indexWhere((t) => t.id == taskId);
    if (idx < 0) return;
    final task = uploads[idx];
    task.cancelledFlag = true;
    if (task.uploadSessionId != null) {
      await _api?.cancelUploadSession(task.uploadSessionId!);
    }
    uploads.removeWhere((t) => t.id == taskId);
    notifyListeners();
  }

  Future<void> refreshWorkspace() async {
    if (_api == null) return;
    snapshot = await _api!.fetchWorkspace();
    security = snapshot!.security;
    notifyListeners();
  }

  void disconnectHost() {
    _manualDisconnect = true;
    _teardownRealtime();
    _api?.clearSessionToken();
    _api = null;
    activeHostUrl = null;
    activeHostLabel = null;
    security = null;
    snapshot = null;
    latencyMs = null;
    errorMessage = null;
    uploads.clear();
    phase = ConnectionPhase.disconnected;
    notifyListeners();
  }

  void _teardownRealtime() {
    _pingTimer?.cancel();
    _pingTimer = null;
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _wsSub?.cancel();
    _wsSub = null;
    try {
      _ws?.sink.close();
    } catch (_) {}
    _ws = null;
  }

  @override
  void dispose() {
    _teardownRealtime();
    super.dispose();
  }
}
