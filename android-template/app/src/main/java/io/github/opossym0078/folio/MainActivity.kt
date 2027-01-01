package io.github.opossym0078.folio

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : Activity() {

    companion object {
        private const val APP_HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://$APP_HOST/index.html"
        private const val INCOMING_BOOK_PATH = "/__incoming_book__"
        private const val INCOMING_BOOK_FILE = "incoming_book.bin"
        private const val FILE_CHOOSER_REQ = 4201

        private const val OTA_PREFS = "folio_ota"
        private const val PREF_ACTIVE_HASH = "active_hash"
        private const val PREF_ACTIVE_CONTENT_HASH = "active_content_hash"
        private const val PREF_ACTIVE_BUILD = "active_build"
        private const val PREF_APK_VC = "apk_vc"

        private const val OTA_MIN_CHECK_INTERVAL_MS = 15L * 60L * 1000L
        private const val OTA_COLD_START_DELAY_MS = 2500L
        private const val MAX_OTA_FILES = 500
        private const val MAX_SINGLE_FILE_BYTES = 16L * 1024L * 1024L
        private const val MAX_TOTAL_BYTES = 64L * 1024L * 1024L
        private const val MAX_INCOMING_BOOK_BYTES = 150L * 1024L * 1024L

        private val SAFE_REL_PATH_RE = Regex("^[A-Za-z0-9._/-]+$")

        private const val SW_UNREGISTER_STUB =
            "self.addEventListener('install',function(){self.skipWaiting();});" +
                "self.addEventListener('activate',function(e){e.waitUntil(" +
                "caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k);}));})" +
                ".then(function(){return self.registration.unregister();})" +
                ".then(function(){return self.clients.claim();})" +
                ");});"
    }

    private lateinit var webView: WebView
    private val mainHandler = Handler(Looper.getMainLooper())
    private val otaExecutor = Executors.newSingleThreadExecutor()
    private val otaInProgress = AtomicBoolean(false)

    // Pinned session OTA state (frozen for the entire WebView session)
    @Volatile private var servingOtaDir: File? = null
    @Volatile private var servingOtaCanonicalPrefix: String? = null
    @Volatile private var servingOtaHash: String = ""
    @Volatile private var servingContentHash: String = ""
    @Volatile private var servingBuildNumber: Int = OtaConfig.BUILD_NUMBER
    @Volatile private var bundledBuildNumber: Int = OtaConfig.BUILD_NUMBER
    @Volatile private var bundledBundleHash: String = ""
    @Volatile private var bundledContentHash: String = ""
    @Volatile private var lastOtaCheckMs: Long = 0L

    @Volatile private var pendingUpdateJson: String = ""
    @Volatile private var pendingIncomingBookJson: String = ""
    @Volatile private var realInsetTopDp: Int = 0
    @Volatile private var realInsetBottomDp: Int = 0
    @Volatile private var insetTopDp: Int = 0
    @Volatile private var insetBottomDp: Int = 0
    @Volatile private var nativeFullscreen: Boolean = false
    @Volatile private var lastIsDark: Boolean = false
    @Volatile private var webPageLoaded: Boolean = false

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var backInvokedCallback: OnBackInvokedCallback? = null

    // Native Android TTS
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady: Boolean = false
    @Volatile private var bestUsVoice: Voice? = null
    @Volatile private var bestUkVoice: Voice? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        setupEdgeToEdge()
        initOtaOnStart()
        initNativeTts()
        handleIncomingBookIntent(intent, dispatchNow = false)

        webView = WebView(this)
        setContentView(webView)

        setupInsetsListener(webView)
        configureWebView(webView)
        registerBackNavigation()

        webView.loadUrl(START_URL)
        mainHandler.postDelayed({ scheduleOtaCheck(force = false) }, OTA_COLD_START_DELAY_MS)
    }

    override fun onResume() {
        super.onResume()
        if (nativeFullscreen) {
            applySystemUiState()
        }
        if (webPageLoaded) {
            scheduleOtaCheck(force = false)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && nativeFullscreen) {
            applySystemUiStateOnUiThread()
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) {
            setIntent(intent)
            handleIncomingBookIntent(intent, dispatchNow = true)
        }
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 33) {
            backInvokedCallback?.let {
                try {
                    onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it)
                } catch (_: Throwable) {
                }
            }
        }
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Throwable) {
        }
        tts = null
        ttsReady = false
        otaExecutor.shutdownNow()
        try {
            webView.destroy()
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }

    // -------------------------------------------------------------------------
    // Edge-to-Edge, System Bars & Insets
    // -------------------------------------------------------------------------

    private fun setupEdgeToEdge() {
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                )
        }
    }

    private fun setupInsetsListener(target: View) {
        target.setOnApplyWindowInsetsListener { _, insets ->
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val topPx: Int
            val bottomPx: Int
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val sb = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
                )
                topPx = sb.top
                bottomPx = sb.bottom
            } else {
                @Suppress("DEPRECATION")
                topPx = insets.systemWindowInsetTop
                @Suppress("DEPRECATION")
                bottomPx = insets.systemWindowInsetBottom
            }
            val measuredTop = Math.round(topPx / density)
            val measuredBottom = Math.round(bottomPx / density)
            if (!nativeFullscreen) {
                realInsetTopDp = measuredTop
                realInsetBottomDp = measuredBottom
            }
            val newTop = if (nativeFullscreen) 0 else realInsetTopDp
            val newBottom = if (nativeFullscreen) 0 else realInsetBottomDp
            if (newTop != insetTopDp || newBottom != insetBottomDp) {
                insetTopDp = newTop
                insetBottomDp = newBottom
                dispatchInsetsChanged(insetTopDp, insetBottomDp)
            }
            insets
        }
        target.requestApplyInsets()
    }

    private fun dispatchInsetsChanged(top: Int, bottom: Int) {
        val payload = JSONObject()
            .put("top", top)
            .put("bottom", bottom)
            .toString()
        dispatchWebEvent("folio:insets-changed", payload)
    }

    private fun applySystemUiState() {
        mainHandler.post { applySystemUiStateOnUiThread() }
    }

    private fun applySystemUiStateOnUiThread() {
        val lightIcons = !lastIsDark
        if (nativeFullscreen) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.insetsController?.let { ctrl ->
                    ctrl.systemBarsBehavior =
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    ctrl.hide(WindowInsets.Type.systemBars())
                }
            } else {
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = (
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        or View.SYSTEM_UI_FLAG_FULLSCREEN
                        or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    )
            }
        } else {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.insetsController?.let { ctrl ->
                    ctrl.show(WindowInsets.Type.systemBars())
                    val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                    ctrl.setSystemBarsAppearance(if (lightIcons) mask else 0, mask)
                }
            } else {
                @Suppress("DEPRECATION")
                var flags = (
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    )
                if (lightIcons) {
                    @Suppress("DEPRECATION")
                    flags = flags or
                        View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
                        View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                }
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = flags
            }
        }
    }

    private fun applySystemBars(isDark: Boolean, bgHex: String) {
        lastIsDark = isDark
        mainHandler.post {
            try {
                if (bgHex.isNotBlank()) {
                    val color = Color.parseColor(bgHex.trim())
                    window.decorView.setBackgroundColor(color)
                    webView.setBackgroundColor(color)
                }
            } catch (_: Throwable) {
            }
            applySystemUiStateOnUiThread()
        }
    }

    private fun setNativeFullscreenInternal(enabled: Boolean) {
        nativeFullscreen = enabled
        mainHandler.post {
            applySystemUiStateOnUiThread()
            if (enabled) {
                insetTopDp = 0
                insetBottomDp = 0
                dispatchInsetsChanged(0, 0)
            } else {
                insetTopDp = realInsetTopDp
                insetBottomDp = realInsetBottomDp
                dispatchInsetsChanged(insetTopDp, insetBottomDp)
                try {
                    window.decorView.requestApplyInsets()
                    webView.requestApplyInsets()
                } catch (_: Throwable) {
                }
            }
            val fsPayload = JSONObject().put("fullscreen", enabled).toString()
            dispatchWebEvent("folio:fullscreen-changed", fsPayload)
        }
    }

    // -------------------------------------------------------------------------
    // WebView Setup, Asset Serving & File Picker
    // -------------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        val s = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.allowFileAccess = false
        s.allowContentAccess = true
        s.mediaPlaybackRequiresUserGesture = false
        s.cacheMode = WebSettings.LOAD_DEFAULT
        s.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false

        wv.overScrollMode = View.OVER_SCROLL_NEVER
        wv.addJavascriptInterface(FolioJsBridge(), "FolioApp")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val url = request.url ?: return null
                if (!APP_HOST.equals(url.host, ignoreCase = true)) {
                    return null
                }
                val rawPath = url.path ?: "/"
                if (rawPath == "/sw.js") {
                    return makeTextResponse("application/javascript", SW_UNREGISTER_STUB)
                }
                if (rawPath == INCOMING_BOOK_PATH) {
                    val bookFile = File(cacheDir, INCOMING_BOOK_FILE)
                    if (!bookFile.isFile) {
                        return makeEmptyResponse(404, "Not Found")
                    }
                    return try {
                        val headers = mapOf(
                            "Cache-Control" to "no-store",
                            "Access-Control-Allow-Origin" to "*"
                        )
                        WebResourceResponse(
                            "application/octet-stream",
                            null,
                            200,
                            "OK",
                            headers,
                            FileInputStream(bookFile)
                        )
                    } catch (_: Throwable) {
                        makeEmptyResponse(404, "Not Found")
                    }
                }

                var rel = rawPath.trimStart('/')
                if (rel.isEmpty() || rel.endsWith("/")) {
                    rel += "index.html"
                }
                if (!isSafeRelPath(rel)) {
                    return makeEmptyResponse(403, "Forbidden")
                }

                val stream = openAppAssetStream(rel) ?: return makeEmptyResponse(404, "Not Found")
                val mime = guessMimeType(rel)
                val encoding = if (isTextMime(mime)) "UTF-8" else null
                val headers = mapOf(
                    "Cache-Control" to "no-store"
                )
                return WebResourceResponse(mime, encoding, 200, "OK", headers, stream)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url ?: return false
                if (APP_HOST.equals(url.host, ignoreCase = true)) {
                    return false
                }
                val scheme = url.scheme?.lowercase(Locale.US) ?: return false
                if (scheme == "http" || scheme == "https") {
                    openExternalUrlInternal(url.toString())
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                webPageLoaded = true
                if (pendingUpdateJson.isNotEmpty()) {
                    dispatchWebEvent("folio:native-update-ready", pendingUpdateJson)
                }
                if (pendingIncomingBookJson.isNotEmpty()) {
                    dispatchWebEvent("folio:incoming-book", pendingIncomingBookJson)
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                return try {
                    val chooserIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
                    }
                    @Suppress("DEPRECATION")
                    startActivityForResult(
                        Intent.createChooser(chooserIntent, "Открыть книгу"),
                        FILE_CHOOSER_REQ
                    )
                    true
                } catch (_: Throwable) {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == FILE_CHOOSER_REQ) {
            val cb = filePathCallback
            filePathCallback = null
            if (cb != null) {
                val uris = if (resultCode == RESULT_OK && data != null) {
                    val single = data.data
                    if (single != null) arrayOf(single) else null
                } else {
                    null
                }
                cb.onReceiveValue(uris)
            }
            return
        }
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
    }

    private fun openAppAssetStream(rel: String): InputStream? {
        val otaDir = servingOtaDir
        val otaPrefix = servingOtaCanonicalPrefix
        if (otaDir != null && otaPrefix != null) {
            try {
                val candidate = File(otaDir, rel)
                val canonical = candidate.canonicalPath
                if (canonical.startsWith(otaPrefix) && candidate.isFile) {
                    return FileInputStream(candidate)
                }
            } catch (_: Throwable) {
            }
        }
        return try {
            assets.open("www/$rel")
        } catch (_: Throwable) {
            null
        }
    }

    // -------------------------------------------------------------------------
    // Back Navigation
    // -------------------------------------------------------------------------

    private fun registerBackNavigation() {
        if (Build.VERSION.SDK_INT >= 33) {
            val cb = OnBackInvokedCallback { handleBackPress() }
            backInvokedCallback = cb
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                cb
            )
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBackPress()
    }

    private fun handleBackPress() {
        webView.evaluateJavascript(
            "(function(){try{return window.__folioHandleBack?!!window.__folioHandleBack():false;}catch(e){return false;}})()"
        ) { result ->
            if (result != "true") {
                finish()
            }
        }
    }

    // -------------------------------------------------------------------------
    // Incoming Book Intents (ACTION_VIEW / ACTION_SEND)
    // -------------------------------------------------------------------------

    private fun handleIncomingBookIntent(intent: Intent?, dispatchNow: Boolean) {
        if (intent == null) return
        val action = intent.action ?: return
        val uri: Uri? = when (action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> {
                if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
                }
            }
            else -> null
        }
        if (uri == null) return

        val fileName = resolveDisplayName(uri)
        otaExecutor.execute {
            try {
                val outFile = File(cacheDir, INCOMING_BOOK_FILE)
                val tmpFile = File(cacheDir, "$INCOMING_BOOK_FILE.tmp")
                var total = 0L
                contentResolver.openInputStream(uri)?.use { input ->
                    FileOutputStream(tmpFile).use { output ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            total += n
                            if (total > MAX_INCOMING_BOOK_BYTES) {
                                tmpFile.delete()
                                return@execute
                            }
                            output.write(buf, 0, n)
                        }
                    }
                } ?: return@execute

                if (outFile.exists()) outFile.delete()
                if (!tmpFile.renameTo(outFile)) {
                    tmpFile.copyTo(outFile, overwrite = true)
                    tmpFile.delete()
                }

                val payload = JSONObject()
                    .put("name", fileName)
                    .put("url", "https://$APP_HOST$INCOMING_BOOK_PATH?t=${System.currentTimeMillis()}")
                    .toString()
                pendingIncomingBookJson = payload
                if (dispatchNow && webPageLoaded) {
                    dispatchWebEvent("folio:incoming-book", payload)
                }
            } catch (_: Throwable) {
            }
        }
    }

    private fun resolveDisplayName(uri: Uri): String {
        var name = ""
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) name = c.getString(idx) ?: ""
                }
            }
        } catch (_: Throwable) {
        }
        if (name.isBlank()) {
            name = uri.lastPathSegment?.substringAfterLast('/') ?: "book.epub"
        }
        return name.trim().ifEmpty { "book.epub" }
    }

    // -------------------------------------------------------------------------
    // Offline-First Session Pinning & Differential OTA Updater
    // -------------------------------------------------------------------------

    private fun otaPrefs(): SharedPreferences =
        getSharedPreferences(OTA_PREFS, Context.MODE_PRIVATE)

    private fun currentApkVersionCode(): Long {
        return try {
            val info = packageManager.getPackageInfo(packageName, 0)
            if (Build.VERSION.SDK_INT >= 28) info.longVersionCode
            else @Suppress("DEPRECATION") info.versionCode.toLong()
        } catch (_: Throwable) {
            OtaConfig.BUILD_NUMBER.toLong()
        }
    }

    private fun initOtaOnStart() {
        // Read bundled manifest from assets/www/ota-manifest.json
        try {
            assets.open("www/ota-manifest.json").use { input ->
                val obj = JSONObject(input.bufferedReader(Charsets.UTF_8).readText())
                bundledBuildNumber = obj.optInt("buildNumber", OtaConfig.BUILD_NUMBER)
                bundledBundleHash = obj.optString("bundleHash", "")
                bundledContentHash = obj.optString("contentHash", bundledBundleHash)
            }
        } catch (_: Throwable) {
            bundledBuildNumber = OtaConfig.BUILD_NUMBER
            bundledBundleHash = ""
            bundledContentHash = ""
        }

        val prefs = otaPrefs()
        val currentVc = currentApkVersionCode()
        val savedVc = prefs.getLong(PREF_APK_VC, -1L)
        val savedHash = prefs.getString(PREF_ACTIVE_HASH, "") ?: ""
        val savedContentHash = prefs.getString(PREF_ACTIVE_CONTENT_HASH, "") ?: ""
        val savedBuild = prefs.getInt(PREF_ACTIVE_BUILD, 0)

        // Default to bundled APK assets
        servingOtaDir = null
        servingOtaCanonicalPrefix = null
        servingOtaHash = bundledBundleHash
        servingContentHash = bundledContentHash
        servingBuildNumber = bundledBuildNumber

        val releasesRoot = File(filesDir, "www_ota/releases")
        val candidateDir = if (savedHash.isNotEmpty() && isValidSha256Hex(savedHash)) {
            File(releasesRoot, savedHash)
        } else {
            null
        }

        val apkUpgraded = savedVc > 0L && currentVc > savedVc
        val bundleIsNewerOrEqual = bundledBuildNumber >= savedBuild
        val otaHealthy = candidateDir != null &&
            File(candidateDir, "index.html").isFile &&
            File(candidateDir, "ota-manifest.json").isFile

        if (savedHash.isEmpty() || apkUpgraded || bundleIsNewerOrEqual || !otaHealthy) {
            prefs.edit()
                .putString(PREF_ACTIVE_HASH, "")
                .putString(PREF_ACTIVE_CONTENT_HASH, bundledContentHash)
                .putInt(PREF_ACTIVE_BUILD, bundledBuildNumber)
                .putLong(PREF_APK_VC, currentVc)
                .apply()
            // Clean up any stale releases in background
            otaExecutor.execute { pruneReleases(keepHashes = emptySet()) }
        } else if (candidateDir != null) {
            try {
                servingOtaDir = candidateDir
                servingOtaCanonicalPrefix = candidateDir.canonicalPath + File.separator
                servingOtaHash = savedHash
                servingContentHash = savedContentHash.ifEmpty { savedHash }
                servingBuildNumber = savedBuild
                if (savedVc != currentVc) {
                    prefs.edit().putLong(PREF_APK_VC, currentVc).apply()
                }
            } catch (_: Throwable) {
                servingOtaDir = null
                servingOtaCanonicalPrefix = null
            }
        }
    }

    private fun isOnline(): Boolean {
        return try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return false
            val net = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(net) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } catch (_: Throwable) {
            false
        }
    }

    private fun scheduleOtaCheck(force: Boolean) {
        if (!isOnline()) {
            // Do NOT consume throttle timestamp when offline
            if (force) {
                dispatchWebEvent("folio:native-update-status", """{"status":"offline"}""")
            }
            return
        }
        val now = System.currentTimeMillis()
        if (!force && lastOtaCheckMs > 0L && (now - lastOtaCheckMs) < OTA_MIN_CHECK_INTERVAL_MS) {
            return
        }
        if (!otaInProgress.compareAndSet(false, true)) {
            return
        }
        lastOtaCheckMs = now
        otaExecutor.execute {
            try {
                performOtaCheck(force)
            } catch (_: Throwable) {
                if (force) {
                    dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
                }
            } finally {
                otaInProgress.set(false)
            }
        }
    }

    private fun performOtaCheck(force: Boolean) {
        val manifestUrl = "${OtaConfig.BASE_URL}ota-manifest.json?t=${System.currentTimeMillis()}"
        val manifestBytes = httpGetBytes(manifestUrl, MAX_SINGLE_FILE_BYTES)
        if (manifestBytes == null) {
            if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
            return
        }

        val manifestText = manifestBytes.toString(Charsets.UTF_8)
        val remote = JSONObject(manifestText)
        val remoteBuild = remote.optInt("buildNumber", 0)
        val remoteNativeVersion = remote.optInt("nativeVersion", 1)
        val remoteHash = remote.optString("bundleHash", "").lowercase(Locale.US)
        val remoteContentHash = remote.optString("contentHash", "").lowercase(Locale.US)

        // Gate 1: Native APK upgrade required
        if (remoteNativeVersion > OtaConfig.NATIVE_VERSION) {
            val payload = JSONObject()
                .put("type", "apk")
                .put("url", OtaConfig.APK_RELEASES_URL)
                .put("buildNumber", remoteBuild)
                .put("nativeVersion", remoteNativeVersion)
                .put("version", "1.0.$remoteBuild")
                .toString()
            pendingUpdateJson = payload
            dispatchWebEvent("folio:native-update-ready", payload)
            return
        }

        val prefs = otaPrefs()
        val latestBuild = maxOf(servingBuildNumber, prefs.getInt(PREF_ACTIVE_BUILD, 0))
        val latestHash = prefs.getString(PREF_ACTIVE_HASH, "")?.takeIf { it.isNotEmpty() } ?: servingOtaHash
        val latestContentHash = prefs.getString(PREF_ACTIVE_CONTENT_HASH, "")?.takeIf { it.isNotEmpty() } ?: servingContentHash

        // Gate 2: Already up to date
        val sameBundle = remoteHash.isNotEmpty() && remoteHash.equals(latestHash, ignoreCase = true)
        val sameContent = remoteContentHash.isNotEmpty() && remoteContentHash.equals(latestContentHash, ignoreCase = true)
        if (remoteBuild <= latestBuild || sameBundle || sameContent) {
            if (force) dispatchWebEvent("folio:native-update-status", """{"status":"up-to-date"}""")
            return
        }

        if (!isValidSha256Hex(remoteHash)) {
            if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
            return
        }

        val filesObj = remote.optJSONObject("files")
        if (filesObj == null || filesObj.length() == 0 || filesObj.length() > MAX_OTA_FILES) {
            if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
            return
        }

        // Validate every path, file size cap, total size cap, and cryptographic bundleHash
        val sortedPaths = mutableListOf<String>()
        val keysIter = filesObj.keys()
        while (keysIter.hasNext()) {
            sortedPaths.add(keysIter.next())
        }
        sortedPaths.sort()

        if (!sortedPaths.contains("index.html")) {
            if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
            return
        }

        var totalBytes = 0L
        val hashInput = StringBuilder(sortedPaths.size * 96)
        for (rel in sortedPaths) {
            if (!isSafeRelPath(rel)) {
                if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
                return
            }
            val meta = filesObj.optJSONObject(rel) ?: return
            val expectedSha = meta.optString("sha256", "").lowercase(Locale.US)
            val expectedSize = meta.optLong("size", -1L)
            if (!isValidSha256Hex(expectedSha) || expectedSize < 0L || expectedSize > MAX_SINGLE_FILE_BYTES) {
                if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
                return
            }
            totalBytes += expectedSize
            if (totalBytes > MAX_TOTAL_BYTES) {
                if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
                return
            }
            hashInput.append(rel).append(':').append(expectedSha).append('\n')
        }

        val computedBundleHash = sha256Hex(hashInput.toString().toByteArray(Charsets.UTF_8))
        if (!computedBundleHash.equals(remoteHash, ignoreCase = true)) {
            if (force) dispatchWebEvent("folio:native-update-status", """{"status":"error"}""")
            return
        }

        // Build lookup map of currently installed file hashes for differential reuse
        val localFileHashes = loadLocalFileHashMap()
        val shortHash = remoteHash.take(10)
        val otaBase = File(filesDir, "www_ota")
        val releasesRoot = File(otaBase, "releases")
        val targetReleaseDir = File(releasesRoot, remoteHash)
        val stagingDir = File(otaBase, "staging_${shortHash}_${System.currentTimeMillis()}")

        try {
            if (!stagingDir.mkdirs()) {
                throw IllegalStateException("Cannot create OTA staging directory")
            }

            for (rel in sortedPaths) {
                val meta = filesObj.getJSONObject(rel)
                val expectedSha = meta.getString("sha256").lowercase(Locale.US)
                val expectedSize = meta.getLong("size")

                val destFile = File(stagingDir, rel)
                destFile.parentFile?.mkdirs()

                var copiedLocally = false
                if (localFileHashes[rel]?.equals(expectedSha, ignoreCase = true) == true) {
                    val localStream = openAppAssetStream(rel)
                    if (localStream != null) {
                        val copied = writeAndVerifyStream(localStream, destFile, expectedSize, expectedSha)
                        if (copied) copiedLocally = true
                    }
                }

                if (!copiedLocally) {
                    val fileUrl = "${OtaConfig.BASE_URL}$rel?v=$shortHash"
                    val dlBytes = httpGetBytes(fileUrl, MAX_SINGLE_FILE_BYTES)
                        ?: throw IllegalStateException("Download failed: $rel")
                    if (dlBytes.size.toLong() != expectedSize ||
                        !sha256Hex(dlBytes).equals(expectedSha, ignoreCase = true)
                    ) {
                        throw IllegalStateException("Hash mismatch: $rel")
                    }
                    FileOutputStream(destFile).use { it.write(dlBytes) }
                }
            }

            // Write manifest inside release directory
            File(stagingDir, "ota-manifest.json").writeText(manifestText, Charsets.UTF_8)

            // Atomic activation
            releasesRoot.mkdirs()
            if (targetReleaseDir.exists()) {
                targetReleaseDir.deleteRecursively()
            }
            if (!stagingDir.renameTo(targetReleaseDir)) {
                stagingDir.copyRecursively(targetReleaseDir, overwrite = true)
                stagingDir.deleteRecursively()
            }

            prefs.edit()
                .putString(PREF_ACTIVE_HASH, remoteHash)
                .putString(PREF_ACTIVE_CONTENT_HASH, remoteContentHash.ifEmpty { remoteHash })
                .putInt(PREF_ACTIVE_BUILD, remoteBuild)
                .putLong(PREF_APK_VC, currentApkVersionCode())
                .commit()

            pruneReleases(keepHashes = setOf(servingOtaHash, remoteHash).filter { it.isNotEmpty() }.toSet())

            val payload = JSONObject()
                .put("type", "ota")
                .put("buildNumber", remoteBuild)
                .put("version", "1.0.$remoteBuild")
                .put("shortHash", shortHash)
                .toString()
            pendingUpdateJson = payload
            dispatchWebEvent("folio:native-update-ready", payload)
        } finally {
            if (stagingDir.exists()) {
                stagingDir.deleteRecursively()
            }
        }
    }

    private fun loadLocalFileHashMap(): Map<String, String> {
        val map = HashMap<String, String>()
        try {
            openAppAssetStream("ota-manifest.json")?.use { input ->
                val obj = JSONObject(input.bufferedReader(Charsets.UTF_8).readText())
                val files = obj.optJSONObject("files") ?: return map
                val iter = files.keys()
                while (iter.hasNext()) {
                    val rel = iter.next()
                    val sha = files.optJSONObject(rel)?.optString("sha256", "") ?: ""
                    if (sha.isNotEmpty()) map[rel] = sha.lowercase(Locale.US)
                }
            }
        } catch (_: Throwable) {
        }
        return map
    }

    private fun pruneReleases(keepHashes: Set<String>) {
        try {
            val releasesRoot = File(filesDir, "www_ota/releases")
            releasesRoot.listFiles()?.forEach { child ->
                if (child.isDirectory && child.name !in keepHashes) {
                    child.deleteRecursively()
                }
            }
            val otaBase = File(filesDir, "www_ota")
            otaBase.listFiles()?.forEach { child ->
                if (child.isDirectory && child.name.startsWith("staging_")) {
                    child.deleteRecursively()
                }
            }
        } catch (_: Throwable) {
        }
    }

    // -------------------------------------------------------------------------
    // Native Android Text-To-Speech
    // -------------------------------------------------------------------------

    private fun initNativeTts() {
        try {
            tts = TextToSpeech(this) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    selectBestTtsVoices()
                    ttsReady = true
                } else {
                    ttsReady = false
                }
            }
        } catch (_: Throwable) {
            ttsReady = false
        }
    }

    private fun selectBestTtsVoices() {
        val engine = tts ?: return
        try {
            val voices = engine.voices ?: return
            bestUsVoice = pickBestVoice(voices, Locale.US)
            bestUkVoice = pickBestVoice(voices, Locale.UK)
        } catch (_: Throwable) {
        }
    }

    private fun pickBestVoice(voices: Set<Voice>, target: Locale): Voice? {
        var best: Voice? = null
        var bestScore = Int.MIN_VALUE
        for (v in voices) {
            val loc = v.locale ?: continue
            if (!loc.language.equals("en", ignoreCase = true)) continue
            var score = 0
            if (loc.country.equals(target.country, ignoreCase = true)) score += 100
            if (!v.isNetworkConnectionRequired) score += 400
            if (v.quality >= Voice.QUALITY_HIGH) score += 40
            else if (v.quality >= Voice.QUALITY_NORMAL) score += 20
            if (v.latency <= Voice.LATENCY_NORMAL) score += 30
            if (score > bestScore) {
                bestScore = score
                best = v
            }
        }
        return best
    }

    private fun speakNative(text: String, accent: String, rate: Float, volume: Float): Boolean {
        val engine = tts
        if (!ttsReady || engine == null || text.isBlank()) return false
        return try {
            val isUk = accent.equals("uk", ignoreCase = true) || accent.equals("gb", ignoreCase = true)
            val chosenVoice = if (isUk) bestUkVoice ?: bestUsVoice else bestUsVoice ?: bestUkVoice
            if (chosenVoice != null) {
                engine.voice = chosenVoice
            } else {
                engine.language = if (isUk) Locale.UK else Locale.US
            }
            engine.setSpeechRate(rate.coerceIn(0.5f, 1.8f))
            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volume.coerceIn(0f, 1f))
            }
            val res = engine.speak(text.trim(), TextToSpeech.QUEUE_FLUSH, params, "folio_${System.nanoTime()}")
            res == TextToSpeech.SUCCESS
        } catch (_: Throwable) {
            false
        }
    }

    private fun stopNativeSpeech() {
        try {
            tts?.stop()
        } catch (_: Throwable) {
        }
    }

    // -------------------------------------------------------------------------
    // Haptics, External URL & JS Event Dispatch
    // -------------------------------------------------------------------------

    private fun performHaptic(kind: String) {
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= 31) {
                getSystemService(VibratorManager::class.java)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            if (vibrator == null || !vibrator.hasVibrator()) return
            val durationMs = when (kind.lowercase(Locale.US)) {
                "success" -> 24L
                "heavy" -> 32L
                else -> 12L
            }
            val amplitude = when (kind.lowercase(Locale.US)) {
                "success" -> 110
                "heavy" -> 150
                else -> 70
            }
            vibrator.vibrate(VibrationEffect.createOneShot(durationMs, amplitude))
        } catch (_: Throwable) {
        }
    }

    private fun openExternalUrlInternal(rawUrl: String) {
        val clean = rawUrl.trim()
        if (!clean.startsWith("https://") && !clean.startsWith("http://")) return
        mainHandler.post {
            try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(clean)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
            } catch (_: Throwable) {
            }
        }
    }

    private fun dispatchWebEvent(eventName: String, jsonPayload: String) {
        val quotedName = JSONObject.quote(eventName)
        val quotedPayload = JSONObject.quote(jsonPayload)
        val js = "(function(){try{window.dispatchEvent(new CustomEvent($quotedName,{detail:JSON.parse($quotedPayload)}));}catch(e){}})();"
        mainHandler.post {
            try {
                webView.evaluateJavascript(js, null)
            } catch (_: Throwable) {
            }
        }
    }

    // -------------------------------------------------------------------------
    // JavaScript Bridge (`window.FolioApp`)
    // -------------------------------------------------------------------------

    inner class FolioJsBridge {
        @JavascriptInterface
        fun isNative(): Boolean = true

        @JavascriptInterface
        fun getAppInfo(): String {
            val prefs = otaPrefs()
            return JSONObject()
                .put("platform", "android")
                .put("packageName", packageName)
                .put("apkVersionCode", currentApkVersionCode())
                .put("apkVersionName", "1.0.${currentApkVersionCode()}")
                .put("nativeVersion", OtaConfig.NATIVE_VERSION)
                .put("bundledBuild", bundledBuildNumber)
                .put("servingBuild", servingBuildNumber)
                .put("latestInstalledBuild", prefs.getInt(PREF_ACTIVE_BUILD, servingBuildNumber))
                .put("otaActive", servingOtaDir != null)
                .toString()
        }

        @JavascriptInterface
        fun getPendingUpdate(): String = pendingUpdateJson

        @JavascriptInterface
        fun applyUpdate() {
            mainHandler.post {
                pendingUpdateJson = ""
                recreate()
            }
        }

        @JavascriptInterface
        fun checkUpdate() {
            scheduleOtaCheck(force = true)
        }

        @JavascriptInterface
        fun openExternalUrl(url: String?) {
            if (!url.isNullOrBlank()) openExternalUrlInternal(url)
        }

        @JavascriptInterface
        fun isTtsReady(): Boolean = ttsReady

        @JavascriptInterface
        fun speak(text: String?, accent: String?, rate: Double, volume: Double): Boolean {
            return speakNative(
                text ?: "",
                accent ?: "us",
                rate.toFloat(),
                volume.toFloat()
            )
        }

        @JavascriptInterface
        fun stopSpeak() {
            stopNativeSpeech()
        }

        @JavascriptInterface
        fun setSystemBars(isDark: Boolean, bgHex: String?) {
            applySystemBars(isDark, bgHex ?: "")
        }

        @JavascriptInterface
        fun setFullscreen(enabled: Boolean) {
            setNativeFullscreenInternal(enabled)
        }

        @JavascriptInterface
        fun isFullscreen(): Boolean = nativeFullscreen

        @JavascriptInterface
        fun insetTop(): Int = if (nativeFullscreen) 0 else insetTopDp

        @JavascriptInterface
        fun insetBottom(): Int = if (nativeFullscreen) 0 else insetBottomDp

        @JavascriptInterface
        fun haptic(kind: String?) {
            performHaptic(kind ?: "tap")
        }

        @JavascriptInterface
        fun getPendingIncomingBook(): String = pendingIncomingBookJson

        @JavascriptInterface
        fun clearIncomingBook() {
            pendingIncomingBookJson = ""
            otaExecutor.execute {
                try {
                    File(cacheDir, INCOMING_BOOK_FILE).delete()
                } catch (_: Throwable) {
                }
            }
        }
    }

    // -------------------------------------------------------------------------
    // Helpers: HTTP, Crypto, Path Validation, MIME
    // -------------------------------------------------------------------------

    private fun httpGetBytes(urlStr: String, maxBytes: Long): ByteArray? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 20_000
                useCaches = false
                setRequestProperty("Cache-Control", "no-cache")
                setRequestProperty("User-Agent", "FolioAndroid/${OtaConfig.BUILD_NUMBER}")
            }
            if (conn.responseCode !in 200..299) return null
            conn.inputStream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0L
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > maxBytes) return null
                    out.write(buf, 0, n)
                }
                out.toByteArray()
            }
        } catch (_: Throwable) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun writeAndVerifyStream(
        input: InputStream,
        destFile: File,
        expectedSize: Long,
        expectedSha: String
    ): Boolean {
        return try {
            val md = MessageDigest.getInstance("SHA-256")
            var total = 0L
            input.use { ins ->
                FileOutputStream(destFile).use { outs ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val n = ins.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > MAX_SINGLE_FILE_BYTES) return false
                        md.update(buf, 0, n)
                        outs.write(buf, 0, n)
                    }
                }
            }
            total == expectedSize && bytesToHex(md.digest()).equals(expectedSha, ignoreCase = true)
        } catch (_: Throwable) {
            false
        }
    }

    private fun isSafeRelPath(rel: String): Boolean {
        if (rel.isEmpty() || rel.startsWith("/") || rel.endsWith("/")) return false
        if (!SAFE_REL_PATH_RE.matches(rel)) return false
        for (part in rel.split('/')) {
            if (part.isEmpty() || part == "." || part == ".." || part.startsWith(".")) return false
            if (part.equals("Thumbs.db", ignoreCase = true)) return false
        }
        return true
    }

    private fun isValidSha256Hex(s: String): Boolean =
        s.length == 64 && s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

    private fun sha256Hex(bytes: ByteArray): String =
        bytesToHex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun bytesToHex(bytes: ByteArray): String {
        val hexChars = "0123456789abcdef"
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            sb.append(hexChars[v ushr 4])
            sb.append(hexChars[v and 0x0F])
        }
        return sb.toString()
    }

    private fun makeTextResponse(mime: String, body: String): WebResourceResponse {
        val headers = mapOf("Cache-Control" to "no-store")
        return WebResourceResponse(
            mime,
            "UTF-8",
            200,
            "OK",
            headers,
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )
    }

    private fun makeEmptyResponse(code: Int, reason: String): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "UTF-8",
            code,
            reason,
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0))
        )

    private fun guessMimeType(rel: String): String {
        return when (rel.substringAfterLast('.', "").lowercase(Locale.US)) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            "mp3" -> "audio/mpeg"
            "txt" -> "text/plain"
            else -> "application/octet-stream"
        }
    }

    private fun isTextMime(mime: String): Boolean =
        mime.startsWith("text/") ||
            mime == "application/javascript" ||
            mime == "application/json" ||
            mime == "application/manifest+json" ||
            mime == "image/svg+xml"
}
