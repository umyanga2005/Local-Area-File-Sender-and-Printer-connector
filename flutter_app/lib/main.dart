import 'package:flutter/material.dart';

import 'constants/branding.dart';
import 'models/workspace_models.dart';
import 'screens/connect_host_screen.dart';
import 'screens/pin_unlock_screen.dart';
import 'screens/workspace_shell.dart';
import 'state/lan_client_controller.dart';
import 'theme/app_theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const DragonGroupLocalBridgeApp());
}

class DragonGroupLocalBridgeApp extends StatefulWidget {
  const DragonGroupLocalBridgeApp({super.key});

  @override
  State<DragonGroupLocalBridgeApp> createState() =>
      _DragonGroupLocalBridgeAppState();
}

class _DragonGroupLocalBridgeAppState extends State<DragonGroupLocalBridgeApp> {
  final LanClientController _controller = LanClientController();

  @override
  void initState() {
    super.initState();
    _controller.initPreferences();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: kSystemBrandName,
      debugShowCheckedModeBanner: false,
      theme: buildLocalBridgeTheme(),
      home: AnimatedBuilder(
        animation: _controller,
        builder: (context, _) {
          switch (_controller.phase) {
            case ConnectionPhase.disconnected:
            case ConnectionPhase.connecting:
              return ConnectHostScreen(controller: _controller);
            case ConnectionPhase.locked:
              return PinUnlockScreen(controller: _controller);
            case ConnectionPhase.connected:
            case ConnectionPhase.reconnecting:
              return WorkspaceShell(controller: _controller);
          }
        },
      ),
    );
  }
}
