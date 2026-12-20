enum ConnectionPhase {
  disconnected,
  connecting,
  locked,
  connected,
  reconnecting,
}

class DiscoveredHost {
  const DiscoveredHost({
    required this.url,
    required this.hostname,
    required this.hostDisplayName,
    required this.port,
    required this.pinRequired,
    required this.latencyMs,
  });

  final String url;
  final String hostname;
  final String hostDisplayName;
  final int port;
  final bool pinRequired;
  final int latencyMs;
}

class SecurityStatus {
  const SecurityStatus({
    required this.pinRequired,
    required this.authenticated,
    required this.isHostClient,
    required this.ownerName,
    required this.hostDisplayName,
    required this.maxFileSizeMb,
  });

  final bool pinRequired;
  final bool authenticated;
  final bool isHostClient;
  final String ownerName;
  final String hostDisplayName;
  final int maxFileSizeMb;

  factory SecurityStatus.fromJson(Map<String, dynamic> json) {
    return SecurityStatus(
      pinRequired: json['pinRequired'] == true,
      authenticated: json['authenticated'] == true,
      isHostClient: json['isHostClient'] == true,
      ownerName: (json['ownerName'] as String?) ?? 'PPGIAU Karunarathna',
      hostDisplayName:
          (json['hostDisplayName'] as String?) ?? 'DragonGroup LocalBridge LAN',
      maxFileSizeMb: (json['maxFileSizeMb'] as num?)?.toInt() ?? 10240,
    );
  }
}

class SharedFile {
  const SharedFile({
    required this.id,
    required this.originalName,
    required this.storedName,
    required this.mimeType,
    required this.extension,
    required this.category,
    required this.sizeBytes,
    required this.checksumSha256,
    required this.uploadedByDevice,
    required this.uploadedByIp,
    required this.createdAt,
  });

  final String id;
  final String originalName;
  final String storedName;
  final String mimeType;
  final String extension;
  final String category;
  final int sizeBytes;
  final String checksumSha256;
  final String uploadedByDevice;
  final String uploadedByIp;
  final String createdAt;

  factory SharedFile.fromJson(Map<String, dynamic> json) {
    return SharedFile(
      id: (json['id'] as String?) ?? '',
      originalName: (json['originalName'] as String?) ?? 'file',
      storedName: (json['storedName'] as String?) ?? '',
      mimeType: (json['mimeType'] as String?) ?? 'application/octet-stream',
      extension: (json['extension'] as String?) ?? 'file',
      category: (json['category'] as String?) ?? 'other',
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      checksumSha256: (json['checksumSha256'] as String?) ?? '',
      uploadedByDevice: (json['uploadedByDevice'] as String?) ?? 'LAN Device',
      uploadedByIp: (json['uploadedByIp'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class HostShare {
  const HostShare({
    required this.id,
    required this.label,
    required this.rootPath,
    required this.addedByDevice,
    required this.createdAt,
    required this.exists,
    this.sourceKind = 'host',
    this.machineName,
  });

  final String id;
  final String label;
  final String rootPath;
  final String addedByDevice;
  final String createdAt;
  final bool exists;
  final String sourceKind;
  final String? machineName;

  factory HostShare.fromJson(Map<String, dynamic> json) {
    return HostShare(
      id: (json['id'] as String?) ?? '',
      label: (json['label'] as String?) ?? 'Host Folder',
      rootPath: (json['rootPath'] as String?) ?? '',
      addedByDevice: (json['addedByDevice'] as String?) ?? 'Host',
      createdAt: (json['createdAt'] as String?) ?? '',
      exists: json['exists'] != false,
      sourceKind: (json['sourceKind'] as String?) ?? 'host',
      machineName: json['machineName'] as String?,
    );
  }
}

class HostBreadcrumb {
  const HostBreadcrumb({required this.label, required this.relativePath});

  final String label;
  final String relativePath;

  factory HostBreadcrumb.fromJson(Map<String, dynamic> json) {
    return HostBreadcrumb(
      label: (json['label'] as String?) ?? 'Root',
      relativePath: (json['relativePath'] as String?) ?? '',
    );
  }
}

class HostFolderEntry {
  const HostFolderEntry({
    required this.name,
    required this.relativePath,
    required this.modifiedAt,
  });

  final String name;
  final String relativePath;
  final String modifiedAt;

  factory HostFolderEntry.fromJson(Map<String, dynamic> json) {
    return HostFolderEntry(
      name: (json['name'] as String?) ?? '',
      relativePath: (json['relativePath'] as String?) ?? '',
      modifiedAt: (json['modifiedAt'] as String?) ?? '',
    );
  }
}

class HostFileEntry {
  const HostFileEntry({
    required this.shareId,
    required this.name,
    required this.relativePath,
    required this.sizeBytes,
    required this.modifiedAt,
    required this.mimeType,
    required this.extension,
    required this.category,
    this.mediaToken,
  });

  final String shareId;
  final String name;
  final String relativePath;
  final int sizeBytes;
  final String modifiedAt;
  final String mimeType;
  final String extension;
  final String category;
  final String? mediaToken;

  factory HostFileEntry.fromJson(Map<String, dynamic> json) {
    return HostFileEntry(
      shareId: (json['shareId'] as String?) ?? '',
      name: (json['name'] as String?) ?? '',
      relativePath: (json['relativePath'] as String?) ?? '',
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      modifiedAt: (json['modifiedAt'] as String?) ?? '',
      mimeType: (json['mimeType'] as String?) ?? 'application/octet-stream',
      extension: (json['extension'] as String?) ?? 'file',
      category: (json['category'] as String?) ?? 'other',
      mediaToken: json['mediaToken'] as String?,
    );
  }
}

class HostShareBrowseResult {
  const HostShareBrowseResult({
    required this.share,
    required this.currentPath,
    required this.breadcrumbs,
    required this.folders,
    required this.files,
  });

  final HostShare share;
  final String currentPath;
  final List<HostBreadcrumb> breadcrumbs;
  final List<HostFolderEntry> folders;
  final List<HostFileEntry> files;

  factory HostShareBrowseResult.fromJson(Map<String, dynamic> json) {
    return HostShareBrowseResult(
      share: HostShare.fromJson(
        (json['share'] as Map<String, dynamic>?) ?? const {},
      ),
      currentPath: (json['currentPath'] as String?) ?? '',
      breadcrumbs: ((json['breadcrumbs'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(HostBreadcrumb.fromJson)
          .toList(),
      folders: ((json['folders'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(HostFolderEntry.fromJson)
          .toList(),
      files: ((json['files'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(HostFileEntry.fromJson)
          .toList(),
    );
  }
}

class PrinterTarget {
  const PrinterTarget({
    required this.id,
    required this.name,
    required this.sourceType,
    required this.hostMachineName,
    required this.status,
    required this.isDefault,
    this.driverDetail,
  });

  final String id;
  final String name;
  final String sourceType;
  final String hostMachineName;
  final String status;
  final bool isDefault;
  final String? driverDetail;

  factory PrinterTarget.fromJson(Map<String, dynamic> json) {
    return PrinterTarget(
      id: (json['id'] as String?) ?? '',
      name: (json['name'] as String?) ?? 'Printer',
      sourceType: (json['sourceType'] as String?) ?? 'host-os-driver',
      hostMachineName: (json['hostMachineName'] as String?) ?? 'Host',
      status: (json['status'] as String?) ?? 'ready',
      isDefault: json['isDefault'] == true,
      driverDetail: json['driverDetail'] as String?,
    );
  }
}

class PrintJob {
  const PrintJob({
    required this.id,
    required this.fileId,
    required this.fileName,
    required this.fileSizeBytes,
    required this.printerId,
    required this.printerName,
    required this.submittedBy,
    required this.copies,
    required this.orientation,
    required this.duplex,
    required this.colorMode,
    required this.status,
    required this.statusDetail,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String fileId;
  final String fileName;
  final int fileSizeBytes;
  final String printerId;
  final String printerName;
  final String submittedBy;
  final int copies;
  final String orientation;
  final String duplex;
  final String colorMode;
  final String status;
  final String statusDetail;
  final String createdAt;
  final String updatedAt;

  factory PrintJob.fromJson(Map<String, dynamic> json) {
    return PrintJob(
      id: (json['id'] as String?) ?? '',
      fileId: (json['fileId'] as String?) ?? '',
      fileName: (json['fileName'] as String?) ?? 'Document',
      fileSizeBytes: (json['fileSizeBytes'] as num?)?.toInt() ?? 0,
      printerId: (json['printerId'] as String?) ?? '',
      printerName: (json['printerName'] as String?) ?? 'Printer',
      submittedBy: (json['submittedBy'] as String?) ?? 'Mobile Client',
      copies: (json['copies'] as num?)?.toInt() ?? 1,
      orientation: (json['orientation'] as String?) ?? 'portrait',
      duplex: (json['duplex'] as String?) ?? 'simplex',
      colorMode: (json['colorMode'] as String?) ?? 'color',
      status: (json['status'] as String?) ?? 'queued',
      statusDetail: (json['statusDetail'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
      updatedAt: (json['updatedAt'] as String?) ?? '',
    );
  }
}

enum UploadTransferStatus { uploading, paused, completed, error }

class MobileUploadTask {
  MobileUploadTask({
    required this.id,
    required this.fileName,
    required this.localPath,
    required this.totalBytes,
    this.uploadedBytes = 0,
    this.progress = 0,
    this.speedBps = 0,
    this.status = UploadTransferStatus.uploading,
    this.error,
    this.uploadSessionId,
    this.pausedFlag = false,
    this.cancelledFlag = false,
  });

  final String id;
  final String fileName;
  final String localPath;
  final int totalBytes;
  int uploadedBytes;
  int progress;
  double speedBps;
  UploadTransferStatus status;
  String? error;
  String? uploadSessionId;
  bool pausedFlag;
  bool cancelledFlag;
}

class SharedTextItem {
  const SharedTextItem({
    required this.id,
    required this.text,
    this.title,
    required this.createdByDevice,
    required this.createdByIp,
    required this.createdAt,
  });

  final String id;
  final String text;
  final String? title;
  final String createdByDevice;
  final String createdByIp;
  final String createdAt;

  factory SharedTextItem.fromJson(Map<String, dynamic> json) {
    final rawTitle = json['title'] as String?;
    final cleanTitle =
        (rawTitle != null && rawTitle.trim().isNotEmpty) ? rawTitle.trim() : null;
    return SharedTextItem(
      id: (json['id'] as String?) ?? '',
      text: (json['text'] as String?) ?? '',
      title: cleanTitle,
      createdByDevice: (json['createdByDevice'] as String?) ?? 'LAN Device',
      createdByIp: (json['createdByIp'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class WorkspaceSnapshot {
  const WorkspaceSnapshot({
    required this.files,
    this.textSnippets = const [],
    required this.hostShares,
    required this.printers,
    required this.printJobs,
    required this.hostHostname,
    required this.osSpoolerAvailable,
    required this.osSpoolerMessage,
    required this.security,
  });

  final List<SharedFile> files;
  final List<SharedTextItem> textSnippets;
  final List<HostShare> hostShares;
  final List<PrinterTarget> printers;
  final List<PrintJob> printJobs;
  final String hostHostname;
  final bool osSpoolerAvailable;
  final String osSpoolerMessage;
  final SecurityStatus security;

  factory WorkspaceSnapshot.fromJson(Map<String, dynamic> json) {
    return WorkspaceSnapshot(
      files: ((json['files'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(SharedFile.fromJson)
          .toList(),
      textSnippets: ((json['textSnippets'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(SharedTextItem.fromJson)
          .toList(),
      hostShares: ((json['hostShares'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(HostShare.fromJson)
          .toList(),
      printers: ((json['printers'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(PrinterTarget.fromJson)
          .toList(),
      printJobs: ((json['printJobs'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(PrintJob.fromJson)
          .toList(),
      hostHostname: (json['hostHostname'] as String?) ?? 'Host',
      osSpoolerAvailable: json['osSpoolerAvailable'] == true,
      osSpoolerMessage: (json['osSpoolerMessage'] as String?) ?? '',
      security: SecurityStatus.fromJson(
        (json['security'] as Map<String, dynamic>?) ?? const {},
      ),
    );
  }
}

class MobileApkUpdateInfo {
  const MobileApkUpdateInfo({
    required this.currentVersion,
    required this.latestVersion,
    required this.latestTag,
    required this.latestCommit,
    required this.updateAvailable,
    required this.apkAvailable,
    required this.source,
    required this.apkFilename,
    required this.apkSizeBytes,
    required this.releaseNotes,
    required this.checkedAt,
    required this.tokenConfigured,
    required this.authRequired,
    required this.detail,
    this.directDownloadUrl,
    this.useDirectGitHub = false,
  });

  final String? currentVersion;
  final String? latestVersion;
  final String? latestTag;
  final String? latestCommit;
  final bool updateAvailable;
  final bool apkAvailable;
  final String source;
  final String apkFilename;
  final int apkSizeBytes;
  final String? releaseNotes;
  final String? checkedAt;
  final bool tokenConfigured;
  final bool authRequired;
  final String detail;
  final String? directDownloadUrl;
  final bool useDirectGitHub;

  factory MobileApkUpdateInfo.fromJson(Map<String, dynamic> json) {
    return MobileApkUpdateInfo(
      currentVersion: json['currentVersion'] as String?,
      latestVersion: json['latestVersion'] as String?,
      latestTag: json['latestTag'] as String?,
      latestCommit: json['latestCommit'] as String?,
      updateAvailable: json['updateAvailable'] == true,
      apkAvailable: json['apkAvailable'] == true,
      source: (json['source'] as String?) ?? 'none',
      apkFilename:
          (json['apkFilename'] as String?) ?? 'DragonGroup-LocalBridge-LAN.apk',
      apkSizeBytes: (json['apkSizeBytes'] as num?)?.toInt() ?? 0,
      releaseNotes: json['releaseNotes'] as String?,
      checkedAt: json['checkedAt'] as String?,
      tokenConfigured: json['tokenConfigured'] == true,
      authRequired: json['authRequired'] == true,
      detail: (json['detail'] as String?) ?? '',
    );
  }
}

