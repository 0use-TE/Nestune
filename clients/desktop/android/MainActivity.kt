package net.ouse.nestune

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import androidx.core.content.ContextCompat
import android.content.res.Configuration
import android.app.DownloadManager
import android.graphics.Color
import android.os.Environment
import android.net.Uri
import android.os.Build
import android.webkit.WebView
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.activity.OnBackPressedCallback
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebMessageCompat
import org.json.JSONObject
import java.lang.ref.WeakReference

internal object NestuneOrigin {
    private const val HOST = "nestune.0use.net"
    private const val PORT = 8443
    const val URL = "https://$HOST:$PORT"

    fun allows(uri: Uri): Boolean =
        uri.scheme == "https" && uri.host == HOST && uri.port == PORT && uri.userInfo == null
}

class MainActivity : TauriActivity() {
    private val clientUpdates by lazy { ClientUpdates(this) }
    private val musicDownloads by lazy { MusicDownloads(this) }
    private var darkStatusBar: Boolean? = null
    private var statusBackdrop: View? = null
    private var statusInset = 0
    // Keep listening in the background and during the first track's loading
    // window, before a foreground media service exists.
    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY)
                NativeMediaService.dispatch("pause", outputLost = true)
        }
    }
    private var listeningForOutputLoss = false

    @Suppress("DEPRECATION")
    private fun syncStatusBar() {
        val dark = darkStatusBar ?: ((resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES)
        val color = if (dark) Color.rgb(15, 15, 14) else Color.rgb(251, 250, 248)
        if (Build.VERSION.SDK_INT >= 29) window.isStatusBarContrastEnforced = false
        if (Build.VERSION.SDK_INT >= 30) {
            window.statusBarColor = Color.TRANSPARENT
            statusBackdrop?.setBackgroundColor(color)
        } else {
            window.statusBarColor = color
        }
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = !dark
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        if (Build.VERSION.SDK_INT >= 30) {
            WindowCompat.setDecorFitsSystemWindows(window, false)
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
            ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                statusInset = bars.top
                statusBackdrop?.let { backdrop ->
                    if (backdrop.layoutParams.height != statusInset) {
                        backdrop.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, statusInset, Gravity.TOP)
                    }
                }
                val layout = view.layoutParams as? ViewGroup.MarginLayoutParams
                val bottom = maxOf(bars.bottom, ime.bottom)
                if (layout != null && (layout.leftMargin != bars.left || layout.topMargin != bars.top || layout.rightMargin != bars.right || layout.bottomMargin != bottom)) {
                    layout.setMargins(bars.left, bars.top, bars.right, bottom)
                    view.layoutParams = layout
                }
                insets
            }
            webView.post {
                val content = findViewById<View>(android.R.id.content) as? FrameLayout
                if (content != null && statusBackdrop == null) {
                    val backdrop = View(this)
                    backdrop.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                    content.addView(backdrop, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, statusInset, Gravity.TOP))
                    statusBackdrop = backdrop
                    syncStatusBar()
                }
            }
            ViewCompat.requestApplyInsets(webView)
        } else window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        syncStatusBar()
        NativeMediaService.webView = WeakReference(webView)
        if (!listeningForOutputLoss) {
            ContextCompat.registerReceiver(this, noisyReceiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                ContextCompat.RECEIVER_NOT_EXPORTED)
            listeningForOutputLoss = true
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "NestuneNative", setOf(NestuneOrigin.URL)) { _, message, origin, mainFrame, reply ->
                if (!mainFrame || !NestuneOrigin.allows(origin)) return@addWebMessageListener
                if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val raw = message.data ?: return@addWebMessageListener
                if (raw.length > 300000) return@addWebMessageListener
                try {
                    val data = JSONObject(raw)
                    if (data.optString("type") in setOf("updateInfo", "updateStatus", "updateStart", "updateInstall")) {
                        val result = try { clientUpdates.request(data.getString("type")) }
                        catch (error: Exception) { JSONObject().put("phase", "error").put("error", error.message ?: "客户端更新失败") }
                        reply.postMessage(result.put("requestId", data.optString("requestId").take(80)).toString())
                        return@addWebMessageListener
                    }
                    if (data.optString("type") in setOf("lyricsInfo", "lyricsEnable", "lyricsLock", "lyricsData", "lyricsMedia")) {
                        val result = LyricsOverlay.get(this).request(data)
                        if (data.optString("type") == "lyricsEnable" && data.optBoolean("enabled") && !result.optBoolean("permission")) {
                            startActivity(Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
                        }
                        if (data.has("requestId")) reply.postMessage(result.put("requestId", data.optString("requestId").take(80)).toString())
                        return@addWebMessageListener
                    }
                    if (raw.length > 8192) return@addWebMessageListener
                    if (data.optString("type") == "statusBarTheme") {
                        when (data.optString("theme")) {
                            "light" -> darkStatusBar = false
                            "dark" -> darkStatusBar = true
                            else -> return@addWebMessageListener
                        }
                        syncStatusBar()
                        return@addWebMessageListener
                    }
                    if (data.optString("type") == "clientInfo") {
                        val info = packageManager.getPackageInfo(packageName, 0)
                        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
                        reply.postMessage(JSONObject().put("type", "clientInfo").put("platform", "android").put("version", info.versionName).put("versionCode", code).put("canDownload", true).put("canDownloadMusic", true).toString())
                        return@addWebMessageListener
                    }
                    if (data.optString("type") == "downloadSong") {
                        musicDownloads.start(data) { result -> reply.postMessage(result.toString()) }
                        return@addWebMessageListener
                    }
                    if (data.optString("type") == "downloadUpdate") {
                        val uri = Uri.parse(data.optString("url"))
                        if (!NestuneOrigin.allows(uri) || !Regex("/api/client-updates/android/[0-9]{1,9}").matches(uri.path ?: "") || uri.query != null) return@addWebMessageListener
                        val request = DownloadManager.Request(uri).setTitle("Nestune 更新")
                            .setMimeType("application/vnd.android.package-archive")
                            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                            .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "Nestune-${uri.lastPathSegment}-${System.currentTimeMillis()}.apk")
                        getSystemService(DownloadManager::class.java).enqueue(request)
                        reply.postMessage(JSONObject().put("type", "downloadStarted").toString())
                        return@addWebMessageListener
                    }
                    if (data.optString("type") != "media") return@addWebMessageListener
                    if (data.optString("id").isEmpty()) { stopService(Intent(this, NativeMediaService::class.java)); return@addWebMessageListener }
                    if (!data.optBoolean("playing") && !NativeMediaService.running) return@addWebMessageListener
                    val intent = Intent(this, NativeMediaService::class.java).putExtra("state", raw)
                    if (Build.VERSION.SDK_INT >= 26 && !NativeMediaService.running) startForegroundService(intent) else startService(intent)
                } catch (error: Exception) {
                    reply.postMessage(JSONObject().put("type", "downloadError").put("error", error.message ?: "原生操作失败").toString())
                }
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val url = Uri.parse(webView.url ?: "")
                if (!NestuneOrigin.allows(url)) { moveTaskToBack(true); return }
                webView.evaluateJavascript("window.__nestuneBack ? window.__nestuneBack() : false") { handled ->
                    if (handled != "true") {
                        if (webView.canGoBack()) webView.goBack() else moveTaskToBack(true)
                    }
                }
            }
        })
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (!musicDownloads.onActivityResult(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onResume() {
        super.onResume()
        LyricsOverlay.resume()
    }

    override fun onDestroy() {
        if (listeningForOutputLoss) unregisterReceiver(noisyReceiver)
        musicDownloads.close()
        if (!isChangingConfigurations) {
            LyricsOverlay.dispose()
            stopService(Intent(this, NativeMediaService::class.java))
            NativeMediaService.webView = null
        }
        super.onDestroy()
    }
}
