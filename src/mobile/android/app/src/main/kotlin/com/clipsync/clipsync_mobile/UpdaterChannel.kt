package com.clipsync.clipsync_mobile

import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * T7：移动端应用内自动更新通道（clipsync/updater）。
 *
 * Dart → 原生方法：
 * - getAppInfo                读取当前版本、包名、签名证书 SHA-256、支持的 ABI
 * - canInstall                是否已允许安装未知来源应用（API<26 恒为 true）
 * - requestInstallPermission  跳转系统「安装未知应用」授权页（已授权直接返回 allowed=true）
 * - downloadAndInstall        校验参数/签名后下载 APK、校验大小与 SHA-256、拉起系统安装界面
 *
 * 原生 → Dart：
 * - updateProgress            { downloaded, total } 下载进度（约 400ms 轮询 + 节流，主线程回调）
 *
 * 注意：Flutter MethodChannel 的 Result 回调必须在主线程调用，所有后台线程路径
 * 统一通过 mainHandler.post 回主线程后再 result.success / result.error。
 */
class UpdaterChannel(
    private val activity: Activity,
    private val channel: MethodChannel
) {

    companion object {
        const val CHANNEL_NAME = "clipsync/updater"
        private const val TAG = "UpdaterChannel"

        /** 下载状态轮询间隔 */
        private const val POLL_INTERVAL_MS = 400L

        /** 下载超时：15 分钟 */
        private const val TIMEOUT_MS = 15 * 60 * 1000L

        /** 进度回报最小间隔（百分比未变化时的节流窗口） */
        private const val PROGRESS_THROTTLE_MS = 1000L

        /** 64 位十六进制校验值（SHA-256 / 签名证书指纹） */
        private val HEX64_REGEX = Regex("^[a-fA-F0-9]{64}$")
    }

    private val context: Context get() = activity.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()

    @Volatile
    private var disposed = false

    /**
     * 携带稳定错误码的更新失败异常。
     * 错误码以 UPDATE_FAILED 为前缀并附原因关键字（SIGNATURE/CHECKSUM/HTTPS/PERMISSION/
     * TIMEOUT/SIZE/DOWNLOAD/INSTALL/SPACE），供 Dart 端 UpdateException.localizedMessage 映射文案。
     */
    private class UpdateFailure(val code: String, message: String) : Exception(message)

    /** 绑定 MethodCall 处理器（由 MainActivity.configureFlutterEngine 调用） */
    fun register() {
        channel.setMethodCallHandler { call, result -> handleMethodCall(call, result) }
    }

    /** 释放通道与下载线程（由 MainActivity.onDestroy 调用） */
    fun dispose() {
        disposed = true
        channel.setMethodCallHandler(null)
        executor.shutdownNow()
    }

    private fun handleMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "getAppInfo" -> handleGetAppInfo(result)
            "canInstall" -> result.success(mapOf("allowed" to canInstall()))
            "requestInstallPermission" -> requestInstallPermission(result)
            "downloadAndInstall" -> downloadAndInstall(call, result)
            else -> result.notImplemented()
        }
    }

    // -------------------------------------------------------------------------
    // 应用信息 / 安装权限
    // -------------------------------------------------------------------------

    private fun handleGetAppInfo(result: MethodChannel.Result) {
        try {
            val packageInfo = context.packageManager.getPackageInfo(context.packageName, 0)
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                packageInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                packageInfo.versionCode.toLong()
            }
            result.success(
                mapOf(
                    "versionName" to (packageInfo.versionName ?: "unknown"),
                    "versionCode" to versionCode,
                    "packageName" to context.packageName,
                    "signingCertSha256" to certificateSha256(),
                    // 与 Dart 端 AppUpdateInfo.fromMap 契约一致：字符串列表（如 ["arm64-v8a", "armeabi-v7a"]）
                    "supportedAbis" to Build.SUPPORTED_ABIS.toList()
                )
            )
        } catch (error: Exception) {
            Log.w(TAG, "getAppInfo failed", error)
            result.error("APP_INFO_FAILED", "读取应用信息失败：${error.message ?: "未知错误"}", null)
        }
    }

    /** API<26 无需「安装未知应用」授权；26+ 查询 canRequestPackageInstalls() */
    private fun canInstall(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        return context.packageManager.canRequestPackageInstalls()
    }

    private fun requestInstallPermission(result: MethodChannel.Result) {
        if (canInstall()) {
            result.success(mapOf("allowed" to true))
            return
        }
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            result.success(mapOf("allowed" to false))
        } catch (error: Exception) {
            Log.w(TAG, "open install permission settings failed", error)
            result.error(
                "UPDATE_FAILED_PERMISSION",
                "无法打开安装权限设置，请在系统设置中允许此应用安装未知应用",
                null
            )
        }
    }

    // -------------------------------------------------------------------------
    // 下载并安装
    // -------------------------------------------------------------------------

    private fun downloadAndInstall(call: MethodCall, result: MethodChannel.Result) {
        val args: Map<*, *> = call.arguments as? Map<*, *> ?: emptyMap<String, Any?>()
        val url = args["url"] as? String
        val expectedSha = (args["sha256"] as? String)?.lowercase()
        val expectedCert = (args["signingCertSha256"] as? String)?.lowercase()
        val expectedSize = (args["size"] as? Number)?.toLong() ?: -1L

        if (url == null || url.isBlank()) {
            result.error("UPDATE_FAILED_DOWNLOAD", "缺少 APK 下载地址", null)
            return
        }
        if (expectedSha == null || !HEX64_REGEX.matches(expectedSha)) {
            result.error("UPDATE_FAILED_CHECKSUM", "缺少或无效的 APK SHA-256 校验值", null)
            return
        }
        if (expectedCert == null || !HEX64_REGEX.matches(expectedCert)) {
            result.error("UPDATE_FAILED_SIGNATURE", "缺少或无效的 APK 签名校验值", null)
            return
        }
        if (expectedSize <= 0L) {
            result.error("UPDATE_FAILED_SIZE", "缺少或无效的 APK 大小", null)
            return
        }

        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase()
        val debuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (scheme != "https" && !(scheme == "http" && debuggable)) {
            result.error("UPDATE_FAILED_HTTPS", "更新地址必须使用 HTTPS", null)
            return
        }

        if (!canInstall()) {
            result.error("UPDATE_FAILED_PERMISSION", "尚未允许安装未知应用，请先授权后再试", null)
            return
        }

        val currentCert = try {
            certificateSha256()
        } catch (error: Exception) {
            Log.w(TAG, "read signing certificate failed", error)
            result.error("UPDATE_FAILED_SIGNATURE", "无法读取当前应用签名信息，已拒绝安装", null)
            return
        }
        if (currentCert != expectedCert) {
            result.error("UPDATE_FAILED_SIGNATURE", "更新包签名与当前应用不一致，已拒绝安装", null)
            return
        }

        executor.execute {
            val settled = AtomicBoolean(false)
            var downloadId = -1L
            var destination: File? = null
            try {
                val downloadsDir =
                    context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.cacheDir
                val apkFile = File(downloadsDir, "ClipSync-update-${System.currentTimeMillis()}.apk")
                destination = apkFile
                if (apkFile.exists()) apkFile.delete()

                val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                val request = DownloadManager.Request(uri)
                    .setTitle("ClipSync 更新")
                    .setDescription("正在下载新版本")
                    .setMimeType("application/vnd.android.package-archive")
                    .setDestinationUri(Uri.fromFile(apkFile))
                    .setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
                    )
                downloadId = manager.enqueue(request)

                val startedAt = System.currentTimeMillis()
                var lastReportedPercent = -1
                var lastReportedAt = 0L
                var finished = false
                while (!finished) {
                    if (disposed || Thread.currentThread().isInterrupted) {
                        throw UpdateFailure("UPDATE_FAILED_DOWNLOAD", "更新已取消")
                    }
                    if (System.currentTimeMillis() - startedAt > TIMEOUT_MS) {
                        throw UpdateFailure("UPDATE_FAILED_TIMEOUT", "下载超时，请检查网络后重试")
                    }

                    var status = -1
                    var downloaded = 0L
                    var total = -1L
                    var reason = 0
                    manager.query(DownloadManager.Query().setFilterById(downloadId)).use { cursor ->
                        if (!cursor.moveToFirst()) {
                            throw UpdateFailure("UPDATE_FAILED_DOWNLOAD", "下载任务不存在")
                        }
                        status = cursor.getInt(
                            cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)
                        )
                        downloaded = cursor.getLong(
                            cursor.getColumnIndexOrThrow(
                                DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR
                            )
                        )
                        val totalColumn = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                        total = if (totalColumn >= 0) cursor.getLong(totalColumn) else -1L
                        reason = cursor.getInt(
                            cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)
                        )
                    }

                    val progressTotal = if (total > 0) total else expectedSize
                    if (progressTotal > 0) {
                        val percent = (downloaded * 100 / progressTotal).toInt().coerceIn(0, 100)
                        val now = System.currentTimeMillis()
                        val shouldReport = lastReportedPercent < 0 ||
                            percent != lastReportedPercent ||
                            now - lastReportedAt >= PROGRESS_THROTTLE_MS
                        if (shouldReport) {
                            lastReportedPercent = percent
                            lastReportedAt = now
                            postProgress(downloaded, progressTotal)
                        }
                    }

                    when (status) {
                        DownloadManager.STATUS_SUCCESSFUL -> finished = true
                        DownloadManager.STATUS_FAILED -> {
                            val failure = when (reason) {
                                DownloadManager.ERROR_INSUFFICIENT_SPACE ->
                                    UpdateFailure("UPDATE_FAILED_SPACE", "设备存储空间不足")
                                DownloadManager.ERROR_DEVICE_NOT_FOUND ->
                                    UpdateFailure("UPDATE_FAILED_STORAGE", "存储设备不可用")
                                DownloadManager.ERROR_TOO_MANY_REDIRECTS ->
                                    UpdateFailure("UPDATE_FAILED_DOWNLOAD", "下载地址重定向异常")
                                in 400..599 ->
                                    UpdateFailure("UPDATE_FAILED_DOWNLOAD", "服务器下载失败（HTTP $reason）")
                                else ->
                                    UpdateFailure("UPDATE_FAILED_DOWNLOAD", "下载失败，请检查网络后重试")
                            }
                            throw failure
                        }
                        else -> Thread.sleep(POLL_INTERVAL_MS)
                    }
                }

                if (!apkFile.exists()) {
                    throw UpdateFailure("UPDATE_FAILED_DOWNLOAD", "下载文件不存在")
                }
                if (apkFile.length() != expectedSize) {
                    apkFile.delete()
                    throw UpdateFailure("UPDATE_FAILED_SIZE", "APK 大小校验失败，已拒绝安装")
                }
                if (sha256File(apkFile) != expectedSha) {
                    apkFile.delete()
                    throw UpdateFailure("UPDATE_FAILED_CHECKSUM", "APK 校验失败，已拒绝安装")
                }

                // 下载完成且校验通过，不再移除 DownloadManager 任务
                downloadId = -1L
                mainHandler.post {
                    if (disposed || !settled.compareAndSet(false, true)) return@post
                    launchInstaller(apkFile, result)
                }
            } catch (error: Exception) {
                if (downloadId > 0) {
                    try {
                        (context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager)
                            .remove(downloadId)
                    } catch (removeError: Exception) {
                        Log.w(TAG, "remove download task failed", removeError)
                    }
                }
                destination?.let { file ->
                    if (file.exists()) file.delete()
                }
                val code = (error as? UpdateFailure)?.code ?: "UPDATE_FAILED"
                val message = error.message?.takeIf { it.isNotBlank() } ?: "更新失败"
                mainHandler.post {
                    if (disposed || !settled.compareAndSet(false, true)) return@post
                    result.error(code, message, null)
                }
            }
        }
    }

    /** 在主线程用 FileProvider + ACTION_VIEW 拉起系统安装界面 */
    private fun launchInstaller(apkFile: File, result: MethodChannel.Result) {
        try {
            val apkUri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.updater.fileprovider",
                apkFile
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (activity.isFinishing || activity.isDestroyed) {
                context.startActivity(intent)
            } else {
                activity.startActivity(intent)
            }
            result.success(mapOf("launched" to true))
        } catch (error: ActivityNotFoundException) {
            Log.w(TAG, "no installer activity found", error)
            result.error("UPDATE_FAILED_INSTALL", "未找到可用的 APK 安装程序", null)
        } catch (error: Exception) {
            Log.w(TAG, "launch installer failed", error)
            result.error(
                "UPDATE_FAILED_INSTALL",
                "拉起系统安装界面失败：${error.message ?: "未知错误"}",
                null
            )
        }
    }

    private fun postProgress(downloaded: Long, total: Long) {
        mainHandler.post {
            if (disposed) return@post
            try {
                channel.invokeMethod(
                    "updateProgress",
                    mapOf("downloaded" to downloaded, "total" to total)
                )
            } catch (error: Exception) {
                Log.w(TAG, "invoke updateProgress failed", error)
            }
        }
    }

    // -------------------------------------------------------------------------
    // 签名证书 / 摘要
    // -------------------------------------------------------------------------

    private fun certificateSha256(): String {
        val packageName = context.packageName
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNATURES
        }
        val info = context.packageManager.getPackageInfo(packageName, flags)
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners
        } else {
            @Suppress("DEPRECATION")
            info.signatures
        }
        val signature = signatures?.firstOrNull()?.toByteArray()
            ?: throw IllegalStateException("APK 签名信息不可用")
        return sha256(signature)
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /** 流式计算文件 SHA-256，避免把大 APK 一次性读入内存 */
    private fun sha256File(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
