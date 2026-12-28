package expo.modules.svelteengine.views

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Shader
import android.graphics.drawable.Animatable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.util.LruCache
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.widget.ImageView
import expo.modules.svelteengine.BoxStyle
import expo.modules.svelteengine.ImageCacheRules
import expo.modules.svelteengine.VIEW_FLAG_IMAGE_EVENTS
import expo.modules.svelteengine.ViewEvents
import expo.modules.svelteengine.ViewProps
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min

/** A decoded image plus the size of the source it came from (what `onLoad` reports). */
class LoadedImage(val bitmap: Bitmap, val sourceWidth: Int, val sourceHeight: Int)

/** Memory + SHA-256 disk image cache and request coalescer for [EngineImage]. */
object ImageLoader {
  private const val DISK_DIR_NAME = "svelte-image-cache"
  private const val EVICT_CHECK_INTERVAL = 16

  private val executor = Executors.newFixedThreadPool(4) { r ->
    Thread(r, "SvelteEngineImage").also { it.isDaemon = true }
  }
  private val main = Handler(Looper.getMainLooper())
  private val memoryCache = object : LruCache<String, LoadedImage>(
    max(8 * 1024 * 1024, min(48 * 1024 * 1024, (Runtime.getRuntime().maxMemory() / 6).toInt()))
  ) {
    override fun sizeOf(key: String, value: LoadedImage) = value.bitmap.allocationByteCount
  }

  internal class InFlightTask(val key: String) {
    val listeners = ArrayList<(LoadedImage?, String?) -> Unit>(2)
    val cancelled = AtomicBoolean(false)
    @Volatile var future: Future<*>? = null
  }

  /** Cancellable subscription returned by [load]; cancels the shared worker task once the last listener detaches. */
  class CancelToken internal constructor(
    private val task: InFlightTask,
    private val listener: (LoadedImage?, String?) -> Unit,
  ) {
    private var done = false

    fun cancel() {
      if (done) return
      done = true
      var futureToCancel: Future<*>? = null
      synchronized(inFlightLock) {
        task.listeners.remove(listener)
        if (ImageCacheRules.shouldCancelInFlightTask(task.listeners.size)) {
          if (inFlight[task.key] === task) inFlight.remove(task.key)
          task.cancelled.set(true)
          futureToCancel = task.future
        }
      }
      futureToCancel?.cancel(false)
    }
  }

  private val inFlightLock = Any()
  private val inFlight = HashMap<String, InFlightTask>()

  private val diskLock = Any()
  private val pinnedDiskCounts = HashMap<String, Int>()
  private val evictingDiskNames = HashSet<String>()
  private val evictionRunning = AtomicBoolean(false)
  private val diskWriteCounter = AtomicInteger(0)

  private fun tryPinDisk(name: String): Boolean = synchronized(diskLock) {
    if (name in evictingDiskNames) return false
    pinnedDiskCounts[name] = (pinnedDiskCounts[name] ?: 0) + 1
    true
  }

  private fun unpinDisk(name: String) = synchronized(diskLock) {
    val next = (pinnedDiskCounts[name] ?: 0) - 1
    if (next <= 0) pinnedDiskCounts.remove(name) else pinnedDiskCounts[name] = next
  }

  private fun snapshotPinnedNames(): Set<String> = synchronized(diskLock) {
    if (pinnedDiskCounts.isEmpty()) emptySet() else HashSet(pinnedDiskCounts.keys)
  }

  private fun tryBeginEvict(name: String): Boolean = synchronized(diskLock) {
    if (pinnedDiskCounts.containsKey(name) || name in evictingDiskNames) return false
    evictingDiskNames.add(name)
    true
  }

  private fun endEvict(name: String) = synchronized(diskLock) {
    evictingDiskNames.remove(name)
  }

  fun key(uri: String, w: Int, h: Int): String =
    memoryKey(uri, null, w, h, ImageCacheRules.DECODE_ARGB)

  fun memoryKey(uri: String, cacheKey: String?, w: Int, h: Int, decodeFormat: Int): String =
    ImageCacheRules.memoryKey(ImageCacheRules.cacheIdentity(uri, cacheKey), w, h, decodeFormat)

  fun cached(key: String): LoadedImage? = cached(key, ImageCacheRules.CACHE_MEMORY_DISK)

  fun cached(key: String, cachePolicy: Int): LoadedImage? {
    if (!ImageCacheRules.canReadMemory(cachePolicy)) return null
    return synchronized(memoryCache) { memoryCache.get(key) }
  }

  fun clearMemoryCache() {
    synchronized(memoryCache) { memoryCache.evictAll() }
  }

  fun clearDiskCache(context: Context, done: (Boolean) -> Unit) {
    val appCtx = context.applicationContext
    executor.execute {
      var ok = true
      val dir = File(appCtx.cacheDir, DISK_DIR_NAME)
      if (dir.exists()) {
        dir.listFiles()?.forEach { file ->
          val name = file.name
          if (tryBeginEvict(name)) {
            try {
              if (!file.delete() && file.exists()) ok = false
            } finally {
              endEvict(name)
            }
          }
        }
      }
      main.post { done(ok) }
    }
  }

  /**
   * Prefetches [uri] into the disk cache (and optionally memory cache if requested by [cachePolicy]).
   * Calls [done] on the main thread with true on success.
   */
  fun prefetch(
    context: Context,
    uri: String,
    headers: Array<String>?,
    cacheKey: String?,
    cachePolicy: Int,
    done: (Boolean) -> Unit,
  ) {
    val appCtx = context.applicationContext
    val policy = ImageCacheRules.normalizePolicy(cachePolicy)
    executor.execute {
      val ok = try {
        val identity = ImageCacheRules.cacheIdentity(uri, cacheKey)
        if (ImageCacheRules.isRemoteHttp(uri) && ImageCacheRules.canWriteDisk(policy)) {
          val name = ImageCacheRules.diskFileName(identity)
          var hitDisk = false
          if (tryPinDisk(name)) {
            try {
              val cachedFile = File(diskDir(appCtx), name)
              if (cachedFile.exists() && cachedFile.length() > 0L) {
                cachedFile.setLastModified(System.currentTimeMillis())
                hitDisk = true
              }
            } finally {
              unpinDisk(name)
            }
          }
          if (!hitDisk) {
            val bytes = readBytes(appCtx, uri, headers) ?: ByteArray(0)
            writeDiskBytes(appCtx, identity, bytes)
          }
          if (ImageCacheRules.canWriteMemory(policy)) {
            val memKey = ImageCacheRules.memoryKey(identity, 512, 512, ImageCacheRules.DECODE_ARGB)
            if (cached(memKey, policy) == null) {
              decode(appCtx, uri, headers, cacheKey, policy, ImageCacheRules.DECODE_ARGB, 512, 512)?.let { img ->
                synchronized(memoryCache) { memoryCache.put(memKey, img) }
              }
            }
          }
          true
        } else {
          val img = decode(appCtx, uri, headers, cacheKey, policy, ImageCacheRules.DECODE_ARGB, 512, 512)
          if (img != null && ImageCacheRules.canWriteMemory(policy)) {
            val memKey = ImageCacheRules.memoryKey(identity, 512, 512, ImageCacheRules.DECODE_ARGB)
            synchronized(memoryCache) { memoryCache.put(memKey, img) }
          }
          img != null
        }
      } catch (_: Exception) {
        false
      }
      main.post { done(ok) }
    }
  }

  /** Convenience overload for internal chrome icons (`EngineToolbar`, `EngineTabIcon`). */
  fun load(context: Context, uri: String, headers: Array<String>?, w: Int, h: Int, done: (LoadedImage?, String?) -> Unit): CancelToken =
    load(context, uri, headers, null, ImageCacheRules.CACHE_MEMORY_DISK, ImageCacheRules.DECODE_ARGB, w, h, done)

  /**
   * Loads [uri] decoded to roughly [w] x [h] with in-flight request deduplication and refcounted cancellation.
   * [done] runs on the main thread with the image or an error message unless cancelled before delivery.
   */
  fun load(
    context: Context,
    uri: String,
    headers: Array<String>?,
    cacheKey: String?,
    cachePolicy: Int,
    decodeFormat: Int,
    w: Int,
    h: Int,
    done: (LoadedImage?, String?) -> Unit,
  ): CancelToken {
    val appCtx = context.applicationContext
    val policy = ImageCacheRules.normalizePolicy(cachePolicy)
    val key = memoryKey(uri, cacheKey, w, h, decodeFormat)

    // Coalesce concurrent callers requesting the exact same decoded image key.
    var shouldStart = false
    val task = synchronized(inFlightLock) {
      val existing = inFlight[key]
      if (existing != null && !existing.cancelled.get()) {
        existing.listeners.add(done)
        existing
      } else {
        val created = InFlightTask(key).also { it.listeners.add(done) }
        inFlight[key] = created
        shouldStart = true
        created
      }
    }
    val token = CancelToken(task, done)
    if (!shouldStart) return token

    val future = executor.submit {
      if (task.cancelled.get()) return@submit
      var result: LoadedImage? = null
      var error: String? = null
      try {
        result = decode(appCtx, uri, headers, cacheKey, policy, decodeFormat, w, h, task.cancelled)
        if (task.cancelled.get()) return@submit
        if (result == null) {
          error = "Could not decode image"
        } else if (ImageCacheRules.canWriteMemory(policy)) {
          synchronized(memoryCache) { memoryCache.put(key, result) }
        }
      } catch (t: Throwable) {
        if (task.cancelled.get()) return@submit
        error = t.message ?: t.javaClass.simpleName
      }
      val listeners = synchronized(inFlightLock) {
        if (inFlight[key] === task) inFlight.remove(key)
        if (task.cancelled.get() || task.listeners.isEmpty()) null else ArrayList(task.listeners)
      }
      if (listeners != null) {
        main.post {
          for (i in 0 until listeners.size) listeners[i](result, error)
        }
      }
    }
    var cancelNow = false
    synchronized(inFlightLock) {
      task.future = future
      cancelNow = task.cancelled.get()
    }
    if (cancelNow) future.cancel(false)
    return token
  }

  private fun diskDir(context: Context): File = File(context.cacheDir, DISK_DIR_NAME)

  private fun readDiskBytes(context: Context, identity: String): ByteArray? {
    val name = ImageCacheRules.diskFileName(identity)
    if (!tryPinDisk(name)) return null
    val file = File(diskDir(context), name)
    return try {
      if (!file.exists() || file.length() <= 0L) return null
      val bytes = FileInputStream(file).use { it.readAllBytes2() } ?: return null
      file.setLastModified(System.currentTimeMillis())
      if (bytes.isNotEmpty()) bytes else null
    } catch (_: IOException) {
      null
    } finally {
      unpinDisk(name)
    }
  }

  private fun writeDiskBytes(context: Context, identity: String, bytes: ByteArray) {
    if (bytes.isEmpty()) return
    val dir = diskDir(context)
    val name = ImageCacheRules.diskFileName(identity)
    if (!tryPinDisk(name)) return
    val target = File(dir, name)
    val tmp = File(dir, "$name.tmp.${Process.myTid()}")
    try {
      if (!dir.exists()) dir.mkdirs()
      FileOutputStream(tmp).use { it.write(bytes) }
      if (!tmp.renameTo(target)) {
        target.delete()
        if (!tmp.renameTo(target)) tmp.delete()
      }
    } catch (_: IOException) {
      tmp.delete()
    } finally {
      unpinDisk(name)
    }
    if (diskWriteCounter.incrementAndGet() % EVICT_CHECK_INTERVAL == 0) {
      evictDiskIfNeeded(dir)
    }
  }

  private fun evictDiskIfNeeded(dir: File) {
    // Run filesystem scan, stat collection, and deletes strictly outside `diskLock` so other
    // SvelteEngineImage worker threads never stall behind 180ms+ eviction I/O.
    if (!evictionRunning.compareAndSet(false, true)) return
    try {
      val files = dir.listFiles() ?: return
      val entries = ArrayList<ImageCacheRules.DiskEntry>(files.size)
      for (f in files) {
        if (f.isFile && f.name.endsWith(".img")) {
          entries.add(ImageCacheRules.DiskEntry(f.name, f.length(), f.lastModified()))
        }
      }
      val victims = ImageCacheRules.planDiskEviction(entries, pinnedNames = snapshotPinnedNames())
      for (victim in victims) {
        if (!tryBeginEvict(victim)) continue
        try {
          File(dir, victim).delete()
        } finally {
          endEvict(victim)
        }
      }
    } finally {
      evictionRunning.set(false)
    }
  }

  private fun decode(
    context: Context,
    uri: String,
    headers: Array<String>?,
    cacheKey: String?,
    cachePolicy: Int,
    decodeFormat: Int,
    w: Int,
    h: Int,
    cancelled: AtomicBoolean? = null,
  ): LoadedImage? {
    if (cancelled?.get() == true) return null
    val resId = if (uri.startsWith("res:/") || !uri.contains(':') && !uri.startsWith("/")) resourceId(context, uri) else 0
    val bytes: ByteArray? = if (resId == 0) {
      val identity = ImageCacheRules.cacheIdentity(uri, cacheKey)
      val remote = ImageCacheRules.isRemoteHttp(uri)
      val fromDisk = if (remote && ImageCacheRules.canReadDisk(cachePolicy)) readDiskBytes(context, identity) else null
      if (cancelled?.get() == true) return null
      if (fromDisk != null) {
        fromDisk
      } else {
        val fetched = readBytes(context, uri, headers, cancelled) ?: return null
        if (remote && ImageCacheRules.canWriteDisk(cachePolicy)) writeDiskBytes(context, identity, fetched)
        fetched
      }
    } else null

    if (cancelled?.get() == true) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    if (resId != 0) BitmapFactory.decodeResource(context.resources, resId, bounds)
    else BitmapFactory.decodeByteArray(bytes!!, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    if (cancelled?.get() == true) return null

    val reqW = ImageCacheRules.bucketDimension(w)
    val reqH = ImageCacheRules.bucketDimension(h)
    val opts = BitmapFactory.Options().apply {
      inSampleSize = ImageCacheRules.sampleSize(bounds.outWidth, bounds.outHeight, reqW, reqH)
      if (ImageCacheRules.useRgb565(decodeFormat, bounds.outMimeType)) {
        inPreferredConfig = Bitmap.Config.RGB_565
      }
    }
    val rawBmp = if (resId != 0) BitmapFactory.decodeResource(context.resources, resId, opts)
    else BitmapFactory.decodeByteArray(bytes!!, 0, bytes.size, opts)
    if (rawBmp == null || cancelled?.get() == true) {
      rawBmp?.recycle()
      return null
    }
    val orientation = if (bytes != null) ImageCacheRules.parseJpegExifOrientation(bytes) else 1
    val oriented = applyExifOrientation(rawBmp, orientation)
    val swap = ImageCacheRules.exifDimensionsSwapped(orientation)
    val srcW = if (swap) bounds.outHeight else bounds.outWidth
    val srcH = if (swap) bounds.outWidth else bounds.outHeight
    return LoadedImage(oriented, srcW, srcH)
  }

  private fun applyExifOrientation(bmp: Bitmap, orientation: Int): Bitmap {
    if (orientation !in 2..8) return bmp
    val m = Matrix()
    when (orientation) {
      2 -> m.setScale(-1f, 1f)
      3 -> m.setRotate(180f)
      4 -> { m.setRotate(180f); m.postScale(-1f, 1f) }
      5 -> { m.setRotate(90f); m.postScale(-1f, 1f) }
      6 -> m.setRotate(90f)
      7 -> { m.setRotate(-90f); m.postScale(-1f, 1f) }
      8 -> m.setRotate(-90f)
      else -> return bmp
    }
    val rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
    if (rotated !== bmp) bmp.recycle()
    return rotated
  }

  /** `res:/<id>` or a bare drawable name, as React Native's ResourceDrawableIdHelper resolves them. */
  private fun resourceId(context: Context, uri: String): Int {
    val name = uri.removePrefix("res:/")
    name.toIntOrNull()?.let { return it }
    return context.resources.getIdentifier(name.lowercase().replace('-', '_'), "drawable", context.packageName)
  }

  private fun readBytes(context: Context, uri: String, headers: Array<String>?, cancelled: AtomicBoolean? = null): ByteArray? {
    if (cancelled?.get() == true) return null
    return when {
      ImageCacheRules.isRemoteHttp(uri) -> {
        val c = URL(uri).openConnection() as HttpURLConnection
        try {
          c.connectTimeout = 15000
          c.readTimeout = 30000
          c.instanceFollowRedirects = true
          if (headers != null) {
            var i = 0
            while (i + 1 < headers.size) { c.setRequestProperty(headers[i], headers[i + 1]); i += 2 }
          }
          val code = c.responseCode
          if (code !in 200..299) throw java.io.IOException("HTTP $code")
          c.inputStream.use { it.readAllBytes2(cancelled) }
        } finally {
          c.disconnect()
        }
      }
      uri.startsWith("data:") -> {
        val comma = uri.indexOf(',')
        val meta = uri.substring(0, comma)
        val body = uri.substring(comma + 1)
        if (meta.endsWith(";base64")) Base64.decode(body, Base64.DEFAULT) else java.net.URLDecoder.decode(body, "UTF-8").toByteArray(Charsets.ISO_8859_1)
      }
      uri.startsWith("asset:/") -> context.assets.open(uri.removePrefix("asset:/").trimStart('/')).use { it.readAllBytes2(cancelled) }
      uri.startsWith("file://") -> FileInputStream(File(java.net.URI(uri))).use { it.readAllBytes2(cancelled) }
      uri.startsWith("/") -> FileInputStream(File(uri)).use { it.readAllBytes2(cancelled) }
      uri.startsWith("content://") || uri.startsWith("android.resource://") ->
        context.contentResolver.openInputStream(android.net.Uri.parse(uri))!!.use { it.readAllBytes2(cancelled) }
      else -> throw java.io.IOException("Unsupported image uri scheme")
    }
  }

  private fun InputStream.readAllBytes2(cancelled: AtomicBoolean? = null): ByteArray? {
    val out = ByteArrayOutputStream(32 * 1024)
    val buf = ByteArray(16 * 1024)
    while (true) {
      if (cancelled?.get() == true) return null
      val n = read(buf)
      if (n < 0) break
      out.write(buf, 0, n)
    }
    return out.toByteArray()
  }
}

/**
 * Image on a framework [ImageView]. The source loads once the frame is known (the decode is sized to it);
 * the events follow React Native's ImageLoadEvent order: loadStart, load | error, loadEnd.
 */
class EngineImage(context: Context) : ImageView(context), EngineNode {
  override val node = NodeState()

  private var uri: String? = null
  private var headers: Array<String>? = null
  private var cacheKey: String? = null
  private var recyclingKey: String? = null
  private var cachePolicy = ImageCacheRules.CACHE_MEMORY_DISK
  private var decodeFormat = ImageCacheRules.DECODE_ARGB
  private var transitionMs = 0

  private var loadedKey: String? = null
  private var loadedIdentity: String? = null
  private var requested: String? = null
  private var activeLoad: ImageLoader.CancelToken? = null
  private var generation = 0
  private var current: LoadedImage? = null
  private var repeat = false
  private var radius = 0f
  /** The view clips to its own outline (the image only has a radius and no box drawables of its own). */
  private var outlined = false

  private fun cancelActiveLoad() {
    activeLoad?.cancel()
    activeLoad = null
  }

  init {
    scaleType = ScaleType.FIT_XY
  }

  /**
   * Single-layer bitmap content does not overlap itself: multiply alpha into the bitmap draw instead of
   * promoting fading images (`transition`) to offscreen HWUI FBO layers (`alpha caused saveLayer` / `flush layers`).
   */
  override fun hasOverlappingRendering(): Boolean = false

  /** Drops image state so the view can be reused via [ViewPool] without re-allocating `ImageView`. */
  fun clearForReuse() {
    animate().cancel()
    cancelActiveLoad()
    generation++
    uri = null
    headers = null
    cacheKey = null
    recyclingKey = null
    cachePolicy = ImageCacheRules.CACHE_MEMORY_DISK
    decodeFormat = ImageCacheRules.DECODE_ARGB
    transitionMs = 0
    loadedKey = null
    loadedIdentity = null
    requested = null
    current = null
    repeat = false
    if (outlined && !node.outlineClip) {
      clipToOutline = false
      outlineProvider = ViewOutlineProvider.BACKGROUND
    }
    radius = 0f
    outlined = false
    setImageDrawable(null)
    imageTintList = null
    if (scaleType != ScaleType.FIT_XY) scaleType = ScaleType.FIT_XY
  }

  /**
   * A node that listens for `click` is clickable for accessibility services ([expo.modules.svelteengine.A11y.setClickable]), and `View.onTouchEvent` performs the click when the
   * finger lifts: JavaScript would hear `click` after the press its touch has already made ([EngineRoot] hands it every touch). The touch is consumed as a clickable view
   * consumes it (a scroll ancestor can still take the gesture over) and nothing more; a click comes from a service.
   */
  override fun onTouchEvent(event: MotionEvent): Boolean = isClickable

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (uri != null && loadedKey == null && requested == null) maybeLoad()
  }

  override fun onDetachedFromWindow() {
    animate().cancel()
    cancelActiveLoad()
    requested = null
    if (alpha != node.baseOpacity) alpha = node.baseOpacity
    super.onDetachedFromWindow()
  }

  private var suppressingVisibilityInvalidate = false

  override fun onVisibilityAggregated(isVisible: Boolean) {
    // EngineImage holds static BitmapDrawables; suppress ImageView's default mDrawable.setVisible ->
    // invalidateSelf() -> View.invalidate() storm whenever an ancestor pane toggles visibility.
    val d = drawable
    val bg = background
    if ((d != null && d !is Animatable) || (bg != null && bg !is Animatable)) {
      suppressingVisibilityInvalidate = true
      try {
        super.onVisibilityAggregated(isVisible)
      } finally {
        suppressingVisibilityInvalidate = false
      }
    } else {
      super.onVisibilityAggregated(isVisible)
    }
  }

  override fun invalidateDrawable(dr: Drawable) {
    if (suppressingVisibilityInvalidate && (dr === drawable || dr === background)) return
    super.invalidateDrawable(dr)
  }

  override fun onDraw(canvas: Canvas) {
    if (!(node.boxStyle || node.engineBox != null)) {
      super.onDraw(canvas)
      return
    }
    val saved = canvas.save()
    BoxStyle.clipToPaddingBox(this, node, canvas)
    super.onDraw(canvas)
    canvas.restoreToCount(saved)
  }

  override fun onRtlPropertiesChanged(layoutDirection: Int) {
    super.onRtlPropertiesChanged(layoutDirection)
    BoxStyle.directionChanged(this, node, layoutDirection)
  }

  fun apply(v: ViewProps) {
    val newRepeat = v.resizeMode == 4
    val type = when (v.resizeMode) {
      0 -> ScaleType.CENTER_CROP
      1 -> ScaleType.FIT_CENTER
      2 -> ScaleType.FIT_XY
      3 -> ScaleType.CENTER_INSIDE
      4 -> ScaleType.FIT_XY
      else -> ScaleType.MATRIX
    }
    if (scaleType != type) scaleType = type
    imageTintList = if (v.hasTint) ColorStateList.valueOf(v.tint) else null

    // Rounded corners clip the image itself, like the drawee's rounding in ReactImageView: to the view's outline, which also clips the view's own background, and so the shadow
    // that React Native's drawables draw around it. When the box is the engine's drawable or React Native's, `onDraw` clips the image to the padding box instead, as
    // `ReactImageView.onDraw` does, and the background is left as it is drawn.
    val r = maxOf(maxOf(node.radii[0], node.radii[1]), maxOf(node.radii[2], node.radii[3]))
    val want = r > 0f && !(node.boxStyle || node.engineBox != null)
    if (r != radius || want != outlined) {
      radius = r
      outlined = want
      if (!node.outlineClip) {
        if (want) {
          outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
              outline.setRoundRect(0, 0, view.width, view.height, radius)
            }
          }
          clipToOutline = true
        } else {
          clipToOutline = false
          outlineProvider = ViewOutlineProvider.BACKGROUND
        }
      }
    }

    val repeatChanged = newRepeat != repeat
    repeat = newRepeat

    val prevUri = uri
    val prevRecycling = recyclingKey
    val prevCacheKey = cacheKey
    val prevPolicy = cachePolicy
    val prevFormat = decodeFormat
    val headersChanged = !(headers contentEquals v.headers)

    val sourceChanged =
      v.imageUri != prevUri ||
      v.imageCacheKey != prevCacheKey ||
      v.imageRecyclingKey != prevRecycling ||
      v.imageCachePolicy != prevPolicy ||
      v.imageDecodeFormat != prevFormat ||
      headersChanged

    transitionMs = v.imageTransitionMs

    if (sourceChanged) {
      val clearNow = ImageCacheRules.shouldClearBeforeLoad(prevUri, v.imageUri, prevRecycling, v.imageRecyclingKey)
      uri = v.imageUri
      headers = v.headers
      cacheKey = v.imageCacheKey
      recyclingKey = v.imageRecyclingKey
      cachePolicy = ImageCacheRules.normalizePolicy(v.imageCachePolicy)
      decodeFormat = v.imageDecodeFormat
      loadedKey = null
      loadedIdentity = null
      requested = null
      cancelActiveLoad()
      generation++
      if (clearNow) {
        animate().cancel()
        if (alpha != node.baseOpacity) alpha = node.baseOpacity
        current = null
        setImageDrawable(null)
      }
      maybeLoad()
    } else if (repeatChanged) {
      showCurrent()
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    maybeLoad()
  }

  /**
   * Pooled `EngineImage` views reused at the exact same pixel size as their prior life do not trigger
   * `onSizeChanged(w, h, oldw, oldh)`; calling `maybeLoad()` on layout guarantees the load always starts
   * (and is an O(1) key check once already loaded or in flight).
   */
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    maybeLoad()
  }

  private fun maybeLoad() {
    val u = uri ?: return
    val w = node.w
    val h = node.h
    if (w <= 0 || h <= 0) return
    val identity = ImageCacheRules.cacheIdentity(u, cacheKey)
    val cur = current
    if (cur != null && loadedIdentity == identity && (cur.bitmap.width >= w && cur.bitmap.height >= h || cur.bitmap.width == cur.sourceWidth)) {
      return // the decoded bitmap already covers the new frame
    }
    val key = ImageLoader.memoryKey(u, cacheKey, w, h, decodeFormat)
    if (key == loadedKey || key == requested) return
    requested = key
    val gen = ++generation
    if ((node.viewFlags and VIEW_FLAG_IMAGE_EVENTS) != 0) {
      ViewEvents.image(node.tag, ViewEvents.IMAGE_LOAD_START, 0f, 0f, u, null)
    }
    ImageLoader.cached(key, cachePolicy)?.let {
      finish(gen, key, identity, u, it, null, fromMemoryCache = true)
      return
    }
    // Check default 512x512 prefetch bucket so `prefetchImage(url)` hits memory cache with zero re-decode.
    if (w <= 512 && h <= 512 && decodeFormat == ImageCacheRules.DECODE_ARGB) {
      val prefetchKey = ImageCacheRules.memoryKey(identity, 512, 512, ImageCacheRules.DECODE_ARGB)
      if (prefetchKey != key) {
        ImageLoader.cached(prefetchKey, cachePolicy)?.let {
          finish(gen, key, identity, u, it, null, fromMemoryCache = true)
          return
        }
      }
    }
    cancelActiveLoad()
    activeLoad = ImageLoader.load(context, u, headers, cacheKey, cachePolicy, decodeFormat, w, h) { img, err ->
      finish(gen, key, identity, u, img, err, fromMemoryCache = false)
    }
  }

  private fun finish(
    gen: Int,
    key: String,
    identity: String,
    u: String,
    img: LoadedImage?,
    error: String?,
    fromMemoryCache: Boolean,
  ) {
    if (gen != generation) return // superseded by a newer source or size
    activeLoad = null
    requested = null
    if (img != null) {
      loadedKey = key
      loadedIdentity = identity
      current = img
      showCurrent()
      val fadeMs = ImageCacheRules.effectiveCrossfadeMs(transitionMs, fromMemoryCache)
      if (fadeMs > 0) {
        animate().cancel()
        alpha = 0f
        animate().alpha(node.baseOpacity).setDuration(fadeMs.toLong()).start()
      }
      if ((node.viewFlags and VIEW_FLAG_IMAGE_EVENTS) != 0) {
        ViewEvents.image(node.tag, ViewEvents.IMAGE_LOAD, img.sourceWidth.toFloat(), img.sourceHeight.toFloat(), u, null)
      }
    } else if ((node.viewFlags and VIEW_FLAG_IMAGE_EVENTS) != 0) {
      ViewEvents.image(node.tag, ViewEvents.IMAGE_ERROR, 0f, 0f, u, error)
    }
    if ((node.viewFlags and VIEW_FLAG_IMAGE_EVENTS) != 0) {
      ViewEvents.image(node.tag, ViewEvents.IMAGE_LOAD_END, 0f, 0f, u, null)
    }
  }

  private fun showCurrent() {
    val img = current ?: return
    if (repeat) {
      setImageDrawable(BitmapDrawable(resources, img.bitmap).also { it.setTileModeXY(Shader.TileMode.REPEAT, Shader.TileMode.REPEAT) })
    } else {
      setImageBitmap(img.bitmap)
    }
    // An icon inside an INVISIBLE unselected EngineTab already carries PFLAG_INVALIDATED, so
    // View.invalidateInternal() suppresses onDescendantInvalidated; repaint its bar item directly.
    var p = parent
    var depth = 0
    while (p != null && depth < 4) {
      if (p is EngineTabIcon) {
        p.notifyBarItem()
        break
      }
      p = p.parent
      depth++
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(node.w, node.h)
  }
}
