import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:permission_handler/permission_handler.dart';

import '../services/lan_discovery_service.dart';
import '../theme/app_theme.dart';

class QrScannerScreen extends StatefulWidget {
  const QrScannerScreen({super.key});

  @override
  State<QrScannerScreen> createState() => _QrScannerScreenState();
}

class _QrScannerScreenState extends State<QrScannerScreen>
    with WidgetsBindingObserver {
  MobileScannerController? _controller;

  bool _handled = false;
  bool _checkingPermission = true;
  bool _permissionGranted = false;
  bool _permanentlyDenied = false;
  bool _startingCamera = false;
  bool _permissionRequestInFlight = false;
  String? _cameraError;
  String? _invalidNotice;
  DateTime? _lastInvalidAt;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_ensurePermissionAndStartCamera());
  }

  MobileScannerController _createController() {
    return MobileScannerController(
      autoStart: false,
      detectionSpeed: DetectionSpeed.normal,
      formats: const [BarcodeFormat.qrCode],
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!mounted || _handled || _permissionRequestInFlight) return;

    switch (state) {
      case AppLifecycleState.resumed:
        if (!_permissionGranted) {
          unawaited(_recheckPermissionOnResume());
          return;
        }
        final ctrl = _controller;
        if (ctrl != null && !ctrl.value.isRunning && !ctrl.value.isStarting) {
          unawaited(_startCamera(forceRestart: true));
        }
        break;
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
      case AppLifecycleState.paused:
      case AppLifecycleState.detached:
        final ctrl = _controller;
        if (ctrl != null && (ctrl.value.isRunning || ctrl.value.isStarting)) {
          unawaited(ctrl.stop().catchError((_) {}));
        }
        break;
    }
  }

  Future<void> _recheckPermissionOnResume() async {
    final status = await Permission.camera.status;
    if (!mounted || _handled) return;
    if (status.isGranted) {
      await _ensurePermissionAndStartCamera();
    }
  }

  Future<void> _ensurePermissionAndStartCamera({bool openSettingsIfBlocked = false}) async {
    if (!mounted || _handled || _permissionRequestInFlight) return;
    _permissionRequestInFlight = true;

    if (mounted) {
      setState(() {
        _checkingPermission = true;
        _cameraError = null;
      });
    }

    try {
      var status = await Permission.camera.status;
      if (!status.isGranted) {
        if (status.isPermanentlyDenied && openSettingsIfBlocked) {
          await openAppSettings();
          return;
        }
        status = await Permission.camera.request();
      }

      if (!mounted || _handled) return;

      if (!status.isGranted) {
        setState(() {
          _checkingPermission = false;
          _permissionGranted = false;
          _permanentlyDenied = status.isPermanentlyDenied || status.isRestricted;
        });
        return;
      }

      _controller ??= _createController();
      setState(() {
        _checkingPermission = false;
        _permissionGranted = true;
        _permanentlyDenied = false;
      });

      // Wait until the MobileScanner widget has attached its CameraX surface view.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_handled) {
          unawaited(_startCamera(forceRestart: true));
        }
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _checkingPermission = false;
        _cameraError = 'Could not verify camera permission: $e';
      });
    } finally {
      _permissionRequestInFlight = false;
    }
  }

  Future<void> _startCamera({bool forceRestart = false}) async {
    final ctrl = _controller;
    if (!mounted || _handled || !_permissionGranted || ctrl == null || _startingCamera) {
      return;
    }
    _startingCamera = true;
    if (mounted) {
      setState(() {
        _cameraError = null;
      });
    }

    try {
      if (forceRestart || ctrl.value.isRunning || ctrl.value.isStarting) {
        await ctrl.stop().catchError((_) {});
        await Future<void>.delayed(const Duration(milliseconds: 120));
      }
      if (!mounted || _handled) return;

      await ctrl.start();

      // Double-check CameraX surface attachment right after permission transition.
      if (mounted && !_handled && !ctrl.value.isRunning) {
        await Future<void>.delayed(const Duration(milliseconds: 240));
        if (mounted && !_handled && !ctrl.value.isRunning) {
          await ctrl.stop().catchError((_) {});
          await ctrl.start();
        }
      }
    } on MobileScannerException catch (e) {
      if (!mounted) return;
      if (e.errorCode == MobileScannerErrorCode.permissionDenied) {
        setState(() {
          _permissionGranted = false;
          _permanentlyDenied = true;
        });
      } else {
        setState(() {
          _cameraError = _describeScannerError(e);
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _cameraError = 'Unable to start camera scanner: $e';
      });
    } finally {
      _startingCamera = false;
      if (mounted) {
        setState(() {});
      }
    }
  }

  String _describeScannerError(MobileScannerException error) {
    switch (error.errorCode) {
      case MobileScannerErrorCode.permissionDenied:
        return 'Camera permission was denied. Enable Camera access in Android App Settings, then tap Retry Camera.';
      case MobileScannerErrorCode.unsupported:
        return 'This device does not expose a supported barcode camera.';
      case MobileScannerErrorCode.controllerUninitialized:
      case MobileScannerErrorCode.controllerDisposed:
      case MobileScannerErrorCode.controllerAlreadyInitialized:
      case MobileScannerErrorCode.genericError:
        return error.errorDetails?.message?.trim().isNotEmpty == true
            ? error.errorDetails!.message!
            : 'Camera preview did not initialize (${error.errorCode.name}). Tap Retry Camera.';
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    final ctrl = _controller;
    _controller = null;
    if (ctrl != null) {
      unawaited(ctrl.dispose());
    }
    super.dispose();
  }

  Future<void> _handleDetect(BarcodeCapture capture) async {
    if (_handled || !mounted) return;
    for (final barcode in capture.barcodes) {
      final raw = barcode.rawValue;
      if (raw == null || raw.trim().isEmpty) continue;
      final normalized = LanDiscoveryService.normalizeAndValidateHostUrl(raw);
      if (normalized != null) {
        _handled = true;
        await _controller?.stop().catchError((_) {});
        if (mounted) {
          Navigator.of(context).pop(normalized);
        }
        return;
      } else {
        final now = DateTime.now();
        if (_lastInvalidAt == null ||
            now.difference(_lastInvalidAt!) > const Duration(milliseconds: 900)) {
          _lastInvalidAt = now;
          if (mounted) {
            setState(() {
              _invalidNotice =
                  'Scanned QR code does not contain a valid http/https LAN address.';
            });
          }
        }
      }
    }
  }

  Future<void> _pasteHostFromClipboard() async {
    final clip = await Clipboard.getData(Clipboard.kTextPlain);
    final raw = clip?.text?.trim() ?? '';
    if (raw.isEmpty) {
      if (mounted) {
        setState(() {
          _invalidNotice = 'Clipboard is empty. Copy a LAN URL first.';
        });
      }
      return;
    }
    final normalized = LanDiscoveryService.normalizeAndValidateHostUrl(raw);
    if (normalized == null) {
      if (mounted) {
        setState(() {
          _invalidNotice =
              'Clipboard text "$raw" is not a valid http/https host URL.';
        });
      }
      return;
    }
    _handled = true;
    await _controller?.stop().catchError((_) {});
    if (mounted) {
      Navigator.of(context).pop(normalized);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ctrl = _controller;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Scan Main Host QR Code'),
        actions: [
          if (ctrl != null && _permissionGranted)
            ValueListenableBuilder<MobileScannerState>(
              valueListenable: ctrl,
              builder: (context, state, _) {
                final torchOn = state.torchState == TorchState.on;
                return IconButton(
                  onPressed: state.isRunning ? () => ctrl.toggleTorch() : null,
                  icon: Icon(torchOn ? Icons.flash_on : Icons.flash_off),
                  tooltip: 'Toggle flashlight',
                );
              },
            ),
          if (ctrl != null && _permissionGranted)
            IconButton(
              onPressed: () => ctrl.switchCamera(),
              icon: const Icon(Icons.cameraswitch_outlined),
              tooltip: 'Switch camera',
            ),
          if (_permissionGranted)
            IconButton(
              onPressed: () => unawaited(_startCamera(forceRestart: true)),
              icon: const Icon(Icons.refresh),
              tooltip: 'Restart camera',
            ),
        ],
      ),
      body: _checkingPermission
          ? Container(
              color: AppColors.canvas,
              alignment: Alignment.center,
              child: const Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  CircularProgressIndicator(color: AppColors.primary),
                  SizedBox(height: 14),
                  Text(
                    'Requesting camera permission...',
                    style: TextStyle(
                      color: AppColors.textSecondary,
                      fontSize: 13,
                    ),
                  ),
                ],
              ),
            )
          : !_permissionGranted || ctrl == null
              ? _CameraStatusPanel(
                  icon: Icons.no_photography_outlined,
                  title: 'Camera Permission Required',
                  message: _permanentlyDenied
                      ? 'Camera access is disabled in system settings. Open App Settings to allow Camera permission, then return here.'
                      : 'Allow Camera access to scan the QR code shown under LAN Access & PIN on your Main Host PC.',
                  primaryLabel: _permanentlyDenied
                      ? 'Open App Settings'
                      : 'Grant Camera Permission',
                  primaryIcon: _permanentlyDenied
                      ? Icons.settings_outlined
                      : Icons.camera_alt_outlined,
                  onPrimary: () => unawaited(
                    _ensurePermissionAndStartCamera(openSettingsIfBlocked: true),
                  ),
                  onPasteUrl: () => unawaited(_pasteHostFromClipboard()),
                  invalidNotice: _invalidNotice,
                )
              : Stack(
                  children: [
                    MobileScanner(
                      controller: ctrl,
                      onDetect: _handleDetect,
                      placeholderBuilder: (context, _) {
                        return Container(
                          color: AppColors.canvas,
                          alignment: Alignment.center,
                          child: const Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              CircularProgressIndicator(color: AppColors.primary),
                              SizedBox(height: 14),
                              Text(
                                'Starting camera preview...',
                                style: TextStyle(
                                  color: AppColors.textSecondary,
                                  fontSize: 13,
                                ),
                              ),
                            ],
                          ),
                        );
                      },
                      errorBuilder: (context, error, _) {
                        return _CameraStatusPanel(
                          icon: Icons.videocam_off_outlined,
                          title: 'Camera Scanner Unavailable',
                          message: _describeScannerError(error),
                          primaryLabel: 'Retry Camera',
                          primaryIcon: Icons.refresh,
                          onPrimary: () =>
                              unawaited(_startCamera(forceRestart: true)),
                          onPasteUrl: () => unawaited(_pasteHostFromClipboard()),
                          invalidNotice: _invalidNotice,
                        );
                      },
                    ),
                    if (_cameraError != null)
                      Positioned.fill(
                        child: _CameraStatusPanel(
                          icon: Icons.videocam_off_outlined,
                          title: 'Camera Scanner Unavailable',
                          message: _cameraError!,
                          primaryLabel: 'Retry Camera',
                          primaryIcon: Icons.refresh,
                          onPrimary: () =>
                              unawaited(_startCamera(forceRestart: true)),
                          onPasteUrl: () => unawaited(_pasteHostFromClipboard()),
                          invalidNotice: _invalidNotice,
                        ),
                      )
                    else
                      Center(
                        child: IgnorePointer(
                          child: Container(
                            width: 240,
                            height: 240,
                            decoration: BoxDecoration(
                              border:
                                  Border.all(color: AppColors.primary, width: 2.5),
                              borderRadius: BorderRadius.circular(18),
                            ),
                          ),
                        ),
                      ),
                    Positioned(
                      left: 16,
                      right: 16,
                      bottom: 24,
                      child: SafeArea(
                        child: Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: AppColors.sidebar.withValues(alpha: 0.94),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: AppColors.border),
                          ),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Text(
                                'Point camera at the QR code under LAN Access & PIN on your Main Host PC.',
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  color: AppColors.textPrimary,
                                  fontSize: 13,
                                ),
                              ),
                              if (_invalidNotice != null) ...[
                                const SizedBox(height: 8),
                                Text(
                                  _invalidNotice!,
                                  textAlign: TextAlign.center,
                                  style: const TextStyle(
                                    color: AppColors.red,
                                    fontSize: 12,
                                  ),
                                ),
                              ],
                              const SizedBox(height: 10),
                              Row(
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  TextButton.icon(
                                    onPressed: () =>
                                        unawaited(_startCamera(forceRestart: true)),
                                    icon: const Icon(Icons.refresh, size: 16),
                                    label: const Text('Retry Camera'),
                                  ),
                                  const SizedBox(width: 8),
                                  TextButton.icon(
                                    onPressed: () =>
                                        unawaited(_pasteHostFromClipboard()),
                                    icon: const Icon(Icons.content_paste_go,
                                        size: 16),
                                    label: const Text('Paste URL'),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
    );
  }
}

class _CameraStatusPanel extends StatelessWidget {
  const _CameraStatusPanel({
    required this.icon,
    required this.title,
    required this.message,
    required this.primaryLabel,
    required this.primaryIcon,
    required this.onPrimary,
    required this.onPasteUrl,
    this.invalidNotice,
  });

  final IconData icon;
  final String title;
  final String message;
  final String primaryLabel;
  final IconData primaryIcon;
  final VoidCallback onPrimary;
  final VoidCallback onPasteUrl;
  final String? invalidNotice;

  @override
  Widget build(BuildContext context) {
    return Container(
      color: AppColors.canvas,
      padding: const EdgeInsets.all(24),
      alignment: Alignment.center,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 360),
        child: Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: AppColors.card,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: AppColors.border),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                icon,
                color: AppColors.amber,
                size: 36,
              ),
              const SizedBox(height: 12),
              Text(
                title,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w700,
                  color: AppColors.textPrimary,
                ),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 8),
              Text(
                message,
                style: const TextStyle(
                  fontSize: 13,
                  color: AppColors.textSecondary,
                  height: 1.4,
                ),
                textAlign: TextAlign.center,
              ),
              if (invalidNotice != null) ...[
                const SizedBox(height: 10),
                Text(
                  invalidNotice!,
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.red,
                  ),
                  textAlign: TextAlign.center,
                ),
              ],
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: onPrimary,
                  icon: Icon(primaryIcon, size: 18),
                  label: Text(primaryLabel),
                ),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: onPasteUrl,
                  icon: const Icon(Icons.content_paste_go, size: 18),
                  label: const Text('Connect from Clipboard URL'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
