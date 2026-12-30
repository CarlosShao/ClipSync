import "dart:async";
import "dart:io";

import "package:flutter/material.dart";
import "package:flutter/services.dart";
import "package:go_router/go_router.dart";
import "package:provider/provider.dart";

import "package:clipsync_mobile/l10n/app_localizations.dart";
import "package:clipsync_mobile/models/device.dart";
import "package:clipsync_mobile/providers/auth_provider.dart";
import "package:clipsync_mobile/providers/clipboard_provider.dart";
import "package:clipsync_mobile/providers/device_provider.dart";
import "package:clipsync_mobile/providers/feature_flags_provider.dart";
import "package:clipsync_mobile/providers/settings_provider.dart";
import "package:clipsync_mobile/providers/ws_provider.dart";
import "package:clipsync_mobile/services/sync_service.dart";
import "package:clipsync_mobile/screens/devices/sessions_section.dart";
import "package:clipsync_mobile/screens/favorites/favorites_screen.dart";
import "package:clipsync_mobile/services/app_exception.dart";
import "package:clipsync_mobile/theme/app_theme.dart";
import "package:clipsync_mobile/utils/animations.dart";
import "package:clipsync_mobile/utils/performance.dart";
import "package:clipsync_mobile/widgets/common/empty_state.dart";
import "package:clipsync_mobile/widgets/common/error_state.dart";
import "package:clipsync_mobile/widgets/common/update_dialog.dart";
import "package:clipsync_mobile/widgets/device_card.dart";

/// 主页骨架（T2.2 应用骨架）：Material 3 NavigationBar 4 tab shell。
///
/// 路由侧由 `router/app_router.dart` 的 [StatefulShellRoute.indexedStack]
/// 承载四个分支（/home/clipboard、/home/favorites、/home/devices、
/// /home/settings）：每个分支一个独立 Navigator，分支间以 IndexedStack
/// 容器保活，切换 tab 不丢失滚动位置与页面状态。
///
/// 本组件是 shell 宿主，职责：
/// - 提供 AppBar：简洁标题随 tab 切换（设置 tab 的 SettingsScreen 自带
///   Scaffold + AppBar，shell 侧在该 tab 隐藏标题栏避免双标题）；
/// - 提供 M3 NavigationBar（64 高、主题见 AppTheme.navigationBarTheme）；
/// - body 挂载 [StatefulNavigationShell]（分支 IndexedStack）；
/// - 保留旧版初始化逻辑：进入主页拉取剪贴板/设备数据并连接 WebSocket
///   （[_HomeScreenState._loadData]，含真实 deviceId 注册与回退逻辑）。
///
/// 旧版剪贴板列表实现（SliverGrid / 交错入场动画 / CoachMark）随本次
/// 重构废弃删除；剪贴板 tab 改由 T2.3 交付的 ClipboardScreen 承载。
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.navigationShell});

  /// go_router 分支导航容器（IndexedStack），由 shell route builder 注入。
  final StatefulNavigationShell navigationShell;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  /// tab 下标（0=剪贴板 / 1=收藏 / 2=设备 / 3=设置，与 NavigationBar
  /// destinations 及路由分支顺序一一对应）
  static const int _tabDevices = 2;

  List<String> _tabTitles(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return [
      l10n.tabClipboard,
      l10n.tabFavorites,
      l10n.tabDevices,
      l10n.tabSettings,
    ];
  }

  @override
  void initState() {
    super.initState();
    // 保留旧版行为：进入主页即拉取数据并连接 WS（登录后连接）。
    // ⚠️ 必须推迟到首帧之后：_loadData → loadItems → _fetchPage 会在
    // build 阶段同步 notifyListeners，触发 framework「构建期标记 dirty」
    // 异常（模拟器红屏已踩坑）。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _loadData();
      if (mounted) _maybeAutoCheckUpdate();
    });
  }

  /// T5：登录后首页首帧静默检查更新（受 24h 节流与 auto_check_update 开关控制，
  /// 不阻塞启动，异常在 runAutoUpdateCheck 内吞掉只打日志）。
  void _maybeAutoCheckUpdate() {
    if (!mounted) return;
    final auth = context.read<AuthProvider>();
    if (!auth.isAuthenticated || auth.token == null) return;
    unawaited(runAutoUpdateCheck(context));
  }

  /// 数据加载 + WS 连接（自旧版 home_screen 原样保留）。
  Future<void> _loadData() async {
    final auth = context.read<AuthProvider>();
    final token = auth.token;
    if (token == null) return;

    unawaited(
      context.read<ClipboardProvider>().loadItems(token, refresh: true),
    );

    // 功能开关快照：冷启动恢复与登录后两条路径都经过此处，
    // 拉取 /api/app/feature-flags（公开端点）供分享/订阅等入口显隐
    unawaited(context.read<FeatureFlagsProvider>().refresh());

    // Connect WebSocket for real-time sync
    final wsProvider = context.read<WsProvider>();
    if (!wsProvider.isConnected) {
      // 优先使用登录时注册的真实设备 id（T1.5）；未注册成功时回退旧逻辑并告警。
      // ⚠️ 注册必须先于设备列表拉取：首次安装时注册产生本机设备条目，
      // 否则列表为空直到手动刷新（真机已踩坑）。
      final deviceId = await auth.ensureDeviceId();
      if (!mounted) return;
      unawaited(context.read<DeviceProvider>().loadDevices(token));
      if (deviceId != null && deviceId.isNotEmpty) {
        wsProvider.connect(
          token: token,
          deviceId: deviceId,
          clipboardProvider: context.read<ClipboardProvider>(),
        );
      } else {
        debugPrint(
          '[ClipSync] 警告: 真实设备 id 缺失（设备注册失败），回退使用 user id '
          '作为 WS deviceId，服务端将拒绝 register',
        );
        wsProvider.connect(
          token: token,
          deviceId: (auth.user?['id'] ?? 'mobile').toString(),
          clipboardProvider: context.read<ClipboardProvider>(),
        );
      }
    }

    // Android 截图同步权限引导：首帧渲染后若开启了截图同步但未授权，温和触发系统授权弹窗
    if (Platform.isAndroid && mounted) {
      final settings = context.read<SettingsProvider>();
      if (settings.autoSyncScreenshots) {
        final hasPerm = await SyncService.instance.hasMediaReadPermission();
        if (!hasPerm && mounted) {
          unawaited(SyncService.instance.requestMediaReadPermission());
        }
      }
    }
  }

  void _onDestinationSelected(int index) {
    // 切换分支；再次点击当前 tab 时回到该分支根路由（M3 惯例）
    widget.navigationShell.goBranch(
      index,
      initialLocation: index == widget.navigationShell.currentIndex,
    );
  }

  void _refreshDevices() {
    final token = context.read<AuthProvider>().token;
    if (token != null) {
      context.read<DeviceProvider>().loadDevices(token);
    }
  }

  @override
  Widget build(BuildContext context) {
    final int currentIndex = widget.navigationShell.currentIndex;
    final tabTitles = _tabTitles(context);
    // CO-21：维护模式开启时在内容区顶部显示横幅（快照来自
    // FeatureFlagsProvider：启动拉取 + WS maintenance.updated 即时切换）
    final bool maintenanceOn =
        context.watch<FeatureFlagsProvider>().maintenanceMode;
    return PerformanceMonitor(
      name: 'HomeScreen',
      child: Scaffold(
        // 所有 tab 统一使用 shell AppBar（SettingsScreen 内嵌时关闭自带 AppBar）
        appBar: _buildAppBar(currentIndex, tabTitles),
        body: Column(
          children: <Widget>[
            if (maintenanceOn) _buildMaintenanceBanner(context),
            Expanded(
              child: _BranchTransitionContainer(
                branchIndex: currentIndex,
                child: widget.navigationShell,
              ),
            ),
          ],
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: currentIndex,
          onDestinationSelected: _onDestinationSelected,
          destinations: <Widget>[
            NavigationDestination(
              icon: const Icon(Icons.content_paste_outlined),
              selectedIcon: const Icon(Icons.content_paste),
              label: tabTitles[0],
            ),
            NavigationDestination(
              icon: const Icon(Icons.star_outline),
              selectedIcon: const Icon(Icons.star),
              label: tabTitles[1],
            ),
            NavigationDestination(
              icon: const Icon(Icons.devices_outlined),
              selectedIcon: const Icon(Icons.devices),
              label: tabTitles[2],
            ),
            NavigationDestination(
              icon: const Icon(Icons.settings_outlined),
              selectedIcon: const Icon(Icons.settings),
              label: tabTitles[3],
            ),
          ],
        ),
      ),
    );
  }

  /// CO-21：维护模式横幅（MaterialBanner 常驻形态——作为固定组件渲染在
  /// 内容区顶部而非 ScaffoldMessenger 弹出层，避免随路由切换消失）。
  /// 文案 l10n.maintenanceBanner；服务端 maintenanceGuard 503 仍兜底拦截。
  Widget _buildMaintenanceBanner(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Material(
      color: scheme.errorContainer,
      child: SafeArea(
        bottom: false,
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.lg,
            vertical: AppSpacing.sm,
          ),
          child: Row(
            children: <Widget>[
              Icon(Icons.engineering_rounded,
                  size: 20, color: scheme.onErrorContainer),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text(
                  AppLocalizations.of(context).maintenanceBanner,
                  style: theme.textTheme.bodyMedium
                      ?.copyWith(color: scheme.onErrorContainer),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 简洁标题栏：标题随 tab 切换；设备 tab 保留旧版刷新操作。
  PreferredSizeWidget _buildAppBar(int index, List<String> tabTitles) {
    final l10n = AppLocalizations.of(context);
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    return AppBar(
      title: AnimatedSwitcher(
        duration: reduceMotion ? Duration.zero : AppMotionV2.normal,
        switchInCurve: AppMotionV2.emphasized,
        switchOutCurve: AppMotionV2.accelerateE,
        transitionBuilder: (child, animation) => FadeTransition(
          opacity: animation,
          child: SlideTransition(
            position: reduceMotion
                ? const AlwaysStoppedAnimation<Offset>(Offset.zero)
                : Tween<Offset>(
                    begin: const Offset(0, 0.2),
                    end: Offset.zero,
                  ).animate(animation),
            child: child,
          ),
        ),
        child: Text(
          tabTitles[index],
          key: ValueKey<int>(index),
        ),
      ),
      actions: index == _tabDevices
          ? <Widget>[
              IconButton(
                icon: const Icon(Icons.refresh),
                tooltip: l10n.refreshDevices,
                onPressed: _refreshDevices,
              ),
            ]
          : null,
    );
  }
}

/// 底部分支外层轻量过渡：不替换 key、不销毁 IndexedStack 分支树，仅对
/// 当前视图容器播放 200ms fade + 微小位移。重复点击同一 tab 不播动画。
class _BranchTransitionContainer extends StatefulWidget {
  const _BranchTransitionContainer({
    required this.branchIndex,
    required this.child,
  });

  final int branchIndex;
  final Widget child;

  @override
  State<_BranchTransitionContainer> createState() =>
      _BranchTransitionContainerState();
}

class _BranchTransitionContainerState
    extends State<_BranchTransitionContainer>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: AppMotion.tabSwitch,
  );

  late final Animation<double> _fade = CurvedAnimation(
    parent: _controller,
    curve: AppMotionV2.emphasized,
  );

  @override
  void didUpdateWidget(_BranchTransitionContainer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.branchIndex != oldWidget.branchIndex &&
        !MediaQuery.disableAnimationsOf(context)) {
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (MediaQuery.disableAnimationsOf(context)) return widget.child;
    return FadeTransition(
      opacity: Tween<double>(begin: 0.65, end: 1.0).animate(_fade),
      child: SlideTransition(
        position: Tween<Offset>(
          begin: const Offset(0.015, 0),
          end: Offset.zero,
        ).animate(_fade),
        child: widget.child,
      ),
    );
  }
}

/// 收藏 tab（T4.1 落地）。
///
/// 保留 [FavoritesTab] 符号：router/app_router.dart 的收藏分支以它为根页；
/// Wave 4 起内部实现由 EmptyState 占位替换为收藏夹页 [FavoritesScreen]
/// （分组列表 / 新建 / 删除，自身管理数据与状态）。
class FavoritesTab extends StatelessWidget {
  const FavoritesTab({super.key});

  @override
  Widget build(BuildContext context) {
    return const FavoritesScreen();
  }
}

/// 设备 tab：设备列表 + 长按解绑（内容自旧版设备页迁移，T2.2 仅更换宿主）。
class DevicesTab extends StatefulWidget {
  const DevicesTab({super.key});

  @override
  State<DevicesTab> createState() => _DevicesTabState();
}

class _DevicesTabState extends State<DevicesTab> {
  final ScrollController _scrollController = ScrollController();

  @override
  void dispose() {
    _scrollController.dispose();
    super.dispose();
  }

  Future<void> _refreshDevices() async {
    final String? token = context.read<AuthProvider>().token;
    if (token != null) {
      await context.read<DeviceProvider>().loadDevices(token, forceRefresh: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Consumer<DeviceProvider>(
      builder: (context, provider, _) {
        final l10n = AppLocalizations.of(context);
        if (provider.isLoading && provider.devices.isEmpty) {
          return const Center(child: CircularProgressIndicator());
        }
        // 错误必须可见：此前失败会被显示成「暂无设备」，掩盖真实原因
        if (provider.error != null && provider.devices.isEmpty) {
          return ErrorState(
            title: l10n.devicesLoadFailed,
            message: friendlyError(provider.error, l10n),
            onRetry: () {
              final token = context.read<AuthProvider>().token;
              if (token != null) {
                provider.loadDevices(token);
              }
            },
          );
        }
        if (provider.devices.isEmpty) {
          return RefreshIndicator(
            onRefresh: _refreshDevices,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: <Widget>[
                EmptyState(
                  icon: Icons.devices,
                  title: l10n.noDevices,
                  message: l10n.noDevicesDesc,
                ),
              ],
            ),
          );
        }
        final String? currentDeviceId = context.watch<AuthProvider>().deviceId;
        return RefreshIndicator(
          onRefresh: _refreshDevices,
          child: ListView.separated(
            physics: const AlwaysScrollableScrollPhysics(),
            controller: _scrollController,
            padding: const EdgeInsets.all(AppSpacing.lg),
            // 末位追加「活跃会话」区块（T4.3：会话管理区挂载于设备列表下方）
            itemCount: provider.devices.length + 1,
            separatorBuilder: (BuildContext context, int index) =>
                const SizedBox(height: AppSpacing.md),
            itemBuilder: (context, index) {
              if (index == provider.devices.length) {
                // T4.3：活跃会话区块（自管理加载/空/错误三态与吊销流程）
                return const SessionsSection();
              }
              final device = provider.devices[index];
              final bool isCurrent = currentDeviceId != null &&
                  currentDeviceId.isNotEmpty &&
                  device.id == currentDeviceId;
              // 长按设备卡片呼出解绑确认（T1.5 最小接入，逻辑保留）
              return DeviceCard(
                device: device,
                isCurrent: isCurrent,
                onLongPress: () => _confirmUnbindDevice(device),
              );
            },
          ),
        );
      },
    );
  }

  /// 长按解绑设备：确认对话框 → DELETE /api/devices/:id。
  /// 解绑当前设备时给出保护提示，并在成功后清空本地 deviceId、断开 WS。
  Future<void> _confirmUnbindDevice(Device device) async {
    final auth = context.read<AuthProvider>();
    final isCurrentDevice = device.id == auth.deviceId;
    final l10n = AppLocalizations.of(context);
    // 设备名缺失（服务端未返回）时用 l10n 兜底（A3：model 不再内嵌中文默认值）
    final deviceName = device.deviceName.isEmpty
        ? l10n.unknownDevice
        : device.deviceName;

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.unbindDevice),
        content: Text(
          isCurrentDevice
              ? l10n.unbindCurrentDeviceConfirm(deviceName)
              : l10n.unbindConfirm(deviceName),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.cancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            style: TextButton.styleFrom(
              foregroundColor: Theme.of(dialogContext).colorScheme.error,
            ),
            child: Text(l10n.unbind),
          ),
        ],
      ),
    );

    if (confirmed != true) return;
    if (!mounted) return;

    final token = auth.token;
    if (token == null) return;

    await context.read<DeviceProvider>().removeDevice(token, device.id);
    if (!mounted) return;

    if (isCurrentDevice) {
      // 本机解绑成功后清空本地记录（下次 ensureDeviceId 会重新注册），并断开 WS
      await auth.clearDeviceId();
      if (!mounted) return;
      if (auth.deviceId == null) {
        context.read<WsProvider>().disconnect();
      }
    }
  }
}

/// 双击返回退出确认（工单 T2.2「双击退出确认」）。
///
/// go_router 的 StatefulShellRoute 下，系统返回键作用于当前分支 Navigator；
/// 分支到达栈底时返回键将直接退出应用。此 guard 包在每个 tab 分支根页外层，
/// 拦截栈底返回：第一次返回提示「再按一次退出」，2 秒内再次返回才真正退出
/// （计时为静态字段，跨 4 个 tab 分支共享）。
class BackExitGuard extends StatefulWidget {
  const BackExitGuard({super.key, required this.child});

  final Widget child;

  @override
  State<BackExitGuard> createState() => _BackExitGuardState();
}

class _BackExitGuardState extends State<BackExitGuard> {
  /// 上次返回键时间（跨 tab 分支共享）
  static DateTime? _lastBackPressAt;

  Future<void> _onPopInvokedWithResult(bool didPop, Object? result) async {
    if (didPop) return;
    final DateTime now = DateTime.now();
    final DateTime? last = _lastBackPressAt;
    if (last != null && now.difference(last) < const Duration(seconds: 2)) {
      await SystemNavigator.pop();
      return;
    }
    _lastBackPressAt = now;
    final l10n = AppLocalizations.of(context);
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(l10n.backAgainToExit),
          duration: const Duration(seconds: 2),
        ),
      );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: _onPopInvokedWithResult,
      child: widget.child,
    );
  }
}
