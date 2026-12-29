export type FileCategory =
  | 'document'
  | 'image'
  | 'archive'
  | 'media'
  | 'executable'
  | 'other';

export interface SharedFile {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  extension: string;
  category: FileCategory;
  sizeBytes: number;
  checksumSha256: string;
  uploadedByDevice: string;
  uploadedByIp: string;
  createdAt: string;
  mediaToken?: string;
}

export interface SharedTextItem {
  id: string;
  text: string;
  title?: string;
  createdByDevice: string;
  createdByIp: string;
  createdAt: string;
}

export interface ConnectedDevice {
  clientId: string;
  deviceName: string;
  osLabel: string;
  ipAddress: string;
  kind: 'browser' | 'print-bridge';
  status: 'online' | 'reconnecting';
  connectedAt: string;
  lastHeartbeatAt: string;
  bridgedPrintersCount?: number;
  protocolVersion?: number;
  outdatedAgent?: boolean;
}

export type PrinterSourceType =
  | 'host-os-driver'
  | 'remote-agent-driver'
  | 'network-raw-9100'
  | 'network-ipp'
  | 'virtual-test';

export type PrinterStatus = 'ready' | 'offline' | 'busy';

export interface PrinterGatewayInfo {
  printerKey: string;
  token: string;
  ippPath: string;
  rawEnabled: boolean;
  rawPort?: number;
  rawActive?: boolean;
  rawError?: string;
}

export interface PrinterTarget {
  id: string;
  name: string;
  sourceType: PrinterSourceType;
  hostMachineName: string;
  osDriverName?: string;
  driverDetail?: string;
  ipAddress?: string;
  port?: number;
  ippPath?: string;
  agentClientId?: string;
  status: PrinterStatus;
  isDefault?: boolean;
  capabilities: {
    duplex: boolean;
    color: boolean;
    maxCopies: number;
  };
  gateway?: PrinterGatewayInfo;
}

export type PrintJobStatus = 'queued' | 'spooling' | 'completed' | 'failed';

export interface PrintJob {
  id: string;
  fileId: string;
  fileName: string;
  fileSizeBytes: number;
  printerId: string;
  printerName: string;
  printerSourceType: PrinterSourceType;
  submittedBy: string;
  copies: number;
  orientation: 'portrait' | 'landscape';
  duplex: 'simplex' | 'long-edge' | 'short-edge';
  colorMode: 'color' | 'monochrome';
  paperWidthMm?: number;
  paperHeightMm?: number;
  status: PrintJobStatus;
  statusDetail: string;
  createdAt: string;
  updatedAt: string;
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  url: string;
  qrSvg: string;
  macAddress?: string;
  netmask?: string;
  cidr?: string;
}

export interface FixedIpStatusInfo {
  configuredIp?: string;
  configuredPort: number;
  activePort: number;
  strictBind: boolean;
  activeBindHost: string;
  matchedInterface?: string;
  ipMismatch: boolean;
  currentPrimaryIp?: string;
  macAddress?: string;
  netmask?: string;
  cidr?: string;
  gatewayHint?: string;
  restartRequired?: boolean;
  bindWarning?: string;
}

export interface SecurityStatus {
  pinRequired: boolean;
  pinConfiguredViaEnv: boolean;
  authenticated: boolean;
  isHostClient: boolean;
  ownerName: string;
  hostDisplayName: string;
  maxFileSizeMb: number;
  autoSharePrinters?: boolean;
  fixedLocalIp?: string;
  fixedPort?: number;
  strictBindFixedIp?: boolean;
  fixedIpStatus?: FixedIpStatusInfo;
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'update-available'
  | 'downloading'
  | 'pulling'
  | 'installing'
  | 'building'
  | 'restarting'
  | 'offline'
  | 'error';

export interface AppUpdateStatus {
  state: UpdateState;
  repoUrl: string;
  installMode?: 'git' | 'packaged' | 'archive';
  updateMethod?: 'git-pull' | 'release-installer' | 'archive-overlay' | 'none';
  currentVersion?: string | null;
  latestVersion?: string | null;
  releaseTag?: string | null;
  releaseNotes?: string | null;
  installerAssetName?: string | null;
  installerAssetSizeBytes?: number | null;
  downloadedInstallerPath?: string | null;
  downloadProgress?: number | null;
  currentCommit: string | null;
  latestCommit: string | null;
  latestMessage: string | null;
  latestDate: string | null;
  checkedAt: string | null;
  updateAvailable: boolean;
  canAutoUpdate: boolean;
  tokenConfigured?: boolean;
  tokenSource?: 'env' | 'saved' | 'none';
  authRequired?: boolean;
  detail: string;
}

export interface MobileAppStatus {
  hasSourceBundle: boolean;
  apkReady: boolean;
  apkSizeBytes: number;
  apkFilename: string;
  bundleFilename: string;
  appVersion?: string;
}

export interface MobileApkUpdateInfo {
  currentVersion: string | null;
  latestVersion: string | null;
  latestTag: string | null;
  latestCommit: string | null;
  updateAvailable: boolean;
  apkAvailable: boolean;
  source: 'local-host' | 'github-release' | 'github-actions' | 'none';
  apkFilename: string;
  apkSizeBytes: number;
  releaseNotes: string | null;
  checkedAt: string;
  tokenConfigured: boolean;
  authRequired: boolean;
  detail: string;
}

export interface WindowsAgentExeStatus {
  exeAvailable: boolean;
  source: 'local-host' | 'github-release' | 'github-actions' | 'none';
  filename: string;
  sizeBytes: number;
  hostVersion?: string;
  latestVersion: string | null;
  latestTag: string | null;
  latestCommit: string | null;
  checkedAt: string;
  tokenConfigured: boolean;
  authRequired: boolean;
  detail: string;
}

export interface HostShare {
  id: string;
  label: string;
  rootPath: string;
  addedByDevice: string;
  createdAt: string;
  exists?: boolean;
  sourceKind?: 'host' | 'remote-agent';
  machineName?: string;
  agentClientId?: string;
  managedByAgent?: boolean;
  agentProtocolVersion?: number;
  outdatedAgent?: boolean;
}

export interface HostFolderEntry {
  name: string;
  relativePath: string;
  modifiedAt: string;
}

export interface HostFileEntry {
  shareId: string;
  name: string;
  relativePath: string;
  mimeType: string;
  extension: string;
  category: FileCategory;
  sizeBytes: number;
  modifiedAt: string;
  mediaToken?: string;
}

export interface HostShareBrowseResult {
  share: HostShare;
  currentPath: string;
  breadcrumbs: Array<{ label: string; relativePath: string }>;
  folders: HostFolderEntry[];
  files: HostFileEntry[];
}

export interface HostFsPickerResult {
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  roots: string[];
  directories: Array<{ name: string; fullPath: string }>;
}

export interface FallbackLanUrlInfo {
  name: string;
  address: string;
  url: string;
  matchedPinned: boolean;
}

export interface DiagnosticsCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  hint?: string;
}

export interface PodBridgeStatusInfo {
  enabled: boolean;
  connected: boolean;
  cloudUrl: string;
  lastError: string | null;
}

export interface ConnectionDiagnosticsResult {
  checkedAt: string;
  hostname: string;
  platform: string;
  appVersion: string;
  mode: 'production' | 'vite-dev' | 'missing-web-root';
  webRoot: string | null;
  webRootHealthy: boolean;
  overlayActive: boolean;
  overlayInvalidReason?: string;
  assetsCount: number;
  port: number;
  activeBindHost: string;
  configuredFixedIp?: string;
  strictBind: boolean;
  ipMismatch: boolean;
  bindWarning?: string;
  preferredLanUrl: string;
  fallbackLanUrls: FallbackLanUrlInfo[];
  ippPort631Active: boolean;
  mdnsActive: boolean;
  mdnsHostname?: string;
  podBridge: PodBridgeStatusInfo;
  firewallCommand: string;
  checks: DiagnosticsCheckItem[];
}

export interface WorkspaceSnapshot {
  files: SharedFile[];
  textSnippets: SharedTextItem[];
  hostShares: HostShare[];
  devices: ConnectedDevice[];
  printers: PrinterTarget[];
  printJobs: PrintJob[];
  networkInterfaces: NetworkInterfaceInfo[];
  fallbackLanUrls?: FallbackLanUrlInfo[];
  hostPlatform: string;
  hostHostname: string;
  osSpoolerAvailable: boolean;
  osSpoolerMessage: string;
  isHostClient: boolean;
  ownerName: string;
  security: SecurityStatus;
  updateStatus?: AppUpdateStatus;
  mdnsActive?: boolean;
  mdnsHostname?: string;
  ippPort631Active?: boolean;
}

export type WsClientMessage =
  | {
      type: 'hello';
      deviceName: string;
      osLabel: string;
      token?: string;
    }
  | {
      type: 'ping';
      ts: number;
    }
  | {
      type: 'device:rename';
      deviceName: string;
    }
  | {
      type: 'sync:request';
    };

export type WsServerMessage =
  | { type: 'pong'; ts: number }
  | { type: 'snapshot'; data: WorkspaceSnapshot }
  | { type: 'file:added'; file: SharedFile }
  | { type: 'file:deleted'; fileId: string }
  | { type: 'text:added'; item: SharedTextItem }
  | { type: 'text:deleted'; textId: string }
  | { type: 'texts:cleared' }
  | { type: 'host-shares:updated'; hostShares: HostShare[] }
  | { type: 'devices:updated'; devices: ConnectedDevice[] }
  | { type: 'printers:updated'; printers: PrinterTarget[] }
  | { type: 'print:updated'; job: PrintJob }
  | { type: 'security:updated'; security: SecurityStatus }
  | { type: 'update:status'; status: AppUpdateStatus }
  | { type: 'error'; message: string };

export interface LocalbridgeDesktopBridge {
  isDesktopApp: boolean;
  startNativeFileDragSync?: (payload: {
    shareId: string;
    relativePath: string;
  }) => boolean;
}

declare global {
  interface Window {
    localbridgeDesktop?: LocalbridgeDesktopBridge;
  }
}
