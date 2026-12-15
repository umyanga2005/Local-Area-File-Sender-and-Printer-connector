String formatBytes(int bytes) {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var value = bytes.toDouble();
  var unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  final decimals = unitIndex == 0 ? 0 : (value >= 100 ? 0 : (value >= 10 ? 1 : 2));
  return '${value.toStringAsFixed(decimals)} ${units[unitIndex]}';
}

String formatRelativeTime(String isoString) {
  final parsed = DateTime.tryParse(isoString);
  if (parsed == null) return '';
  final diff = DateTime.now().difference(parsed.toLocal());
  if (diff.inSeconds < 45) return 'Just now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
  if (diff.inHours < 24) return '${diff.inHours}h ago';
  if (diff.inDays < 7) return '${diff.inDays}d ago';
  final d = parsed.toLocal();
  return '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
}

String formatClockTime(String isoString) {
  final parsed = DateTime.tryParse(isoString);
  if (parsed == null) return '--:--';
  final d = parsed.toLocal();
  final hh = d.hour.toString().padLeft(2, '0');
  final mm = d.minute.toString().padLeft(2, '0');
  final ss = d.second.toString().padLeft(2, '0');
  return '$hh:$mm:$ss';
}

String categoryLabel(String category) {
  switch (category) {
    case 'document':
      return 'Document';
    case 'image':
      return 'Image';
    case 'archive':
      return 'Archive';
    case 'media':
      return 'Media';
    case 'executable':
      return 'Installer';
    default:
      return 'File';
  }
}

String printerSourceLabel(String sourceType) {
  switch (sourceType) {
    case 'host-os-driver':
      return 'Host OS Driver';
    case 'remote-agent-driver':
      return 'Workstation USB Bridge';
    case 'network-raw-9100':
      return 'Network Raw 9100';
    case 'network-ipp':
      return 'Network IPP';
    case 'virtual-test':
      return 'Virtual Dry-Run';
    default:
      return sourceType;
  }
}

bool isPreviewableInApp(String mimeType, String extension) {
  final mime = mimeType.toLowerCase();
  final ext = extension.toLowerCase();
  if (mime.startsWith('image/')) return true;
  if (mime.startsWith('text/')) return true;
  const textExts = {
    'txt',
    'md',
    'json',
    'csv',
    'log',
    'yaml',
    'yml',
    'xml',
    'ini',
    'conf',
    'ts',
    'tsx',
    'js',
    'dart',
    'py',
    'sh',
    'html',
    'css',
    'sql',
  };
  return textExts.contains(ext);
}
