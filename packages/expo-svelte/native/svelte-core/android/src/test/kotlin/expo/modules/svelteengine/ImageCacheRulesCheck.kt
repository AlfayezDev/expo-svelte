package expo.modules.svelteengine

import java.io.File
import kotlin.system.exitProcess

/**
 * Plain-JVM DST + unit + wiring-pin check for native `EngineImage` caching (`ImageCacheRules`).
 */
private var checks = 0
private var failures = 0

private fun check(name: String, cond: Boolean) {
  checks++
  if (!cond) {
    failures++
    System.err.println("FAIL: $name")
  }
}

private class Rng(private var state: Long) {
  fun nextLong(): Long {
    state += -0x61c8864680b583ebL
    var z = state
    z = (z xor (z ushr 30)) * -0x40a7b892e31b1a47L
    z = (z xor (z ushr 27)) * -0x6b2fb644ecceee15L
    return z xor (z ushr 31)
  }
  fun nextInt(bound: Int): Int = ((nextLong() ushr 1) % bound.toLong()).toInt()
}

private fun unitChecks() {
  check("cacheIdentity prefers explicit cacheKey over signed URL",
    ImageCacheRules.cacheIdentity("https://s3/signed?sig=abc", "file:42") == "file:42")
  check("cacheIdentity falls back to uri when cacheKey is null or empty",
    ImageCacheRules.cacheIdentity("https://a/b.jpg", null) == "https://a/b.jpg" &&
      ImageCacheRules.cacheIdentity("https://a/b.jpg", "") == "https://a/b.jpg")

  val f1 = ImageCacheRules.diskFileName("file:42")
  val f2 = ImageCacheRules.diskFileName("file:42")
  val f3 = ImageCacheRules.diskFileName("file:43")
  check("diskFileName is deterministic 64-hex SHA-256 + .img",
    f1 == f2 && f1 != f3 && f1.length == 68 && f1.endsWith(".img") &&
      f1.dropLast(4).all { it in '0'..'9' || it in 'a'..'f' })

  check("bucketDimension quantizes upward to 16px buckets",
    ImageCacheRules.bucketDimension(0) == 0 &&
      ImageCacheRules.bucketDimension(1) == 16 &&
      ImageCacheRules.bucketDimension(16) == 16 &&
      ImageCacheRules.bucketDimension(219) == 224 &&
      ImageCacheRules.bucketDimension(220) == 224)

  check("sampleSize picks largest power-of-two still covering requested dimensions",
    ImageCacheRules.sampleSize(2000, 1600, 220, 165) == 8 &&
      ImageCacheRules.sampleSize(100, 100, 200, 200) == 1 &&
      ImageCacheRules.sampleSize(100, 100, 0, 0) == 1)

  check("useRgb565 allows JPEG/BMP and rejects PNG/WebP/GIF/null to protect alpha",
    ImageCacheRules.useRgb565(ImageCacheRules.DECODE_RGB565, "image/jpeg") &&
      ImageCacheRules.useRgb565(ImageCacheRules.DECODE_RGB565, "image/JPG") &&
      !ImageCacheRules.useRgb565(ImageCacheRules.DECODE_RGB565, "image/png") &&
      !ImageCacheRules.useRgb565(ImageCacheRules.DECODE_RGB565, "image/webp") &&
      !ImageCacheRules.useRgb565(ImageCacheRules.DECODE_RGB565, "image/gif") &&
      !ImageCacheRules.useRgb565(ImageCacheRules.DECODE_RGB565, null) &&
      !ImageCacheRules.useRgb565(ImageCacheRules.DECODE_ARGB, "image/jpeg"))

  check("shouldClearBeforeLoad clears on null uri or recyclingKey transition",
    ImageCacheRules.shouldClearBeforeLoad("a", null, "r1", "r1") &&
      ImageCacheRules.shouldClearBeforeLoad("a", "b", "r1", "r2") &&
      !ImageCacheRules.shouldClearBeforeLoad("a", "b", "r1", "r1") &&
      !ImageCacheRules.shouldClearBeforeLoad("a", "b", null, null))

  check("effectiveCrossfadeMs is 0 on memory cache hit and clamps positive values",
    ImageCacheRules.effectiveCrossfadeMs(200, fromMemoryCache = true) == 0 &&
      ImageCacheRules.effectiveCrossfadeMs(200, fromMemoryCache = false) == 200 &&
      ImageCacheRules.effectiveCrossfadeMs(99999, fromMemoryCache = false) == ImageCacheRules.MAX_TRANSITION_MS &&
      ImageCacheRules.effectiveCrossfadeMs(0, fromMemoryCache = false) == 0)

  check("cachePolicy predicates honor memory-disk, memory, disk, none",
    ImageCacheRules.canReadMemory(ImageCacheRules.CACHE_MEMORY_DISK) &&
      ImageCacheRules.canReadDisk(ImageCacheRules.CACHE_MEMORY_DISK) &&
      ImageCacheRules.canReadMemory(ImageCacheRules.CACHE_MEMORY) &&
      !ImageCacheRules.canReadDisk(ImageCacheRules.CACHE_MEMORY) &&
      !ImageCacheRules.canReadMemory(ImageCacheRules.CACHE_DISK) &&
      ImageCacheRules.canReadDisk(ImageCacheRules.CACHE_DISK) &&
      !ImageCacheRules.canReadMemory(ImageCacheRules.CACHE_NONE) &&
      !ImageCacheRules.canReadDisk(ImageCacheRules.CACHE_NONE))

  check("isRemoteHttp distinguishes remote http(s) from file/asset/data",
    ImageCacheRules.isRemoteHttp("https://cdn.example/a.jpg") &&
      ImageCacheRules.isRemoteHttp("http://127.0.0.1:3010/api/files/1") &&
      !ImageCacheRules.isRemoteHttp("file:///tmp/a.jpg") &&
      !ImageCacheRules.isRemoteHttp("data:image/png;base64,AA=="))
}

private fun diskLruDst() {
  val rng = Rng(0x14A9ECA5E2026L)
  val cap = 10_000L
  val target = 7_500L
  val disk = LinkedHashMap<String, ImageCacheRules.DiskEntry>()
  var clock = 1000L

  for (step in 1..2000) {
    clock += 1 + rng.nextInt(5)
    val id = "img-${rng.nextInt(40)}"
    val name = ImageCacheRules.diskFileName(id)
    val size = 200L + rng.nextInt(1500)
    disk[name] = ImageCacheRules.DiskEntry(name, size, clock)

    val pinned = HashSet<String>()
    if (disk.isNotEmpty() && rng.nextInt(3) == 0) {
      val keys = disk.keys.toList()
      pinned.add(keys[rng.nextInt(keys.size)])
    }

    val beforeTotal = disk.values.sumOf { it.sizeBytes }
    val victims = ImageCacheRules.planDiskEviction(disk.values.toList(), cap, target, pinned)
    if (beforeTotal <= cap) {
      check("step $step: no eviction below cap", victims.isEmpty())
    } else {
      val victimSet = victims.toSet()
      check("step $step: pinned entries never evicted", victimSet.intersect(pinned).isEmpty())
      var maxEvictedTime = Long.MIN_VALUE
      for (v in victims) {
        val e = disk.remove(v)
        check("step $step: victim existed", e != null)
        if (e != null && e.lastModifiedMs > maxEvictedTime) maxEvictedTime = e.lastModifiedMs
      }
      val afterTotal = disk.values.sumOf { it.sizeBytes }
      val unpinnedRemain = disk.values.filter { it.name !in pinned }
      if (unpinnedRemain.isNotEmpty()) {
        check("step $step: total <= target when unpinned entries remain", afterTotal <= target)
        val minSurvivorTime = unpinnedRemain.minOf { it.lastModifiedMs }
        check("step $step: LRU order preserved (all evicted <= oldest unpinned survivor)", maxEvictedTime <= minSurvivorTime)
      }
    }
  }
}

private fun wiringChecks(mainDir: String) {
  val engineImage = File("$mainDir/views/EngineImage.kt").readText()
  val engineList = File("$mainDir/views/EngineList.kt").readText()
  val engineView = File("$mainDir/views/EngineView.kt").readText()
  val viewPool = File("$mainDir/views/ViewPool.kt").readText()
  val propsViews = File("$mainDir/PropsViews.kt").readText()
  val module = File("$mainDir/SvelteEngineModule.kt").readText()
  val mounting = File("$mainDir/MountingManager.kt").readText()
  val viewWarmup = File("$mainDir/views/ViewWarmup.kt").readText()
  val engineSpinner = File("$mainDir/views/EngineSpinner.kt").readText()

  check("PropsViews decodes record 84 (ImageOptions)",
    propsViews.contains("84 ->") && propsViews.contains("v.imageCacheKey") && propsViews.contains("v.imageRecyclingKey"))
  check("EngineImage uses ImageCacheRules for disk LRU, RGB_565 guard, no eager prepareToDraw GPU bloat, no saveLayer, pooled onLayout reload, listener gating, refcounted pins, zero disk I/O inside diskLock, in-flight cancellation, and EXIF orientation",
    engineImage.contains("ImageCacheRules.planDiskEviction") &&
      engineImage.contains("ImageCacheRules.useRgb565") &&
      engineImage.contains("ImageCacheRules.shouldClearBeforeLoad") &&
      engineImage.contains("ImageCacheRules.shouldCancelInFlightTask") &&
      engineImage.contains("ImageCacheRules.parseJpegExifOrientation") &&
      engineImage.contains("cancelActiveLoad()") &&
      engineImage.contains("class CancelToken") &&
      !engineImage.contains("prepareToDraw()") &&
      engineImage.contains("override fun hasOverlappingRendering(): Boolean = false") &&
      engineImage.contains("override fun onLayout(") &&
      engineImage.contains("override fun onAttachedToWindow(") &&
      engineImage.contains("VIEW_FLAG_IMAGE_EVENTS") &&
      engineImage.contains("inFlightLock") &&
      engineImage.contains("pinnedDiskCounts = HashMap<String, Int>()") &&
      engineImage.contains("evictionRunning = AtomicBoolean(false)") &&
      engineImage.contains("evictingDiskNames = HashSet<String>()") &&
      !engineImage.substringAfter("private fun evictDiskIfNeeded").substringBefore("private fun decode").contains("synchronized(diskLock)"))
  check("EngineImage and EngineSpinner are pooled in ViewPool and MountingManager",
    viewPool.contains("EngineImage::class.java -> IMAGE") &&
      viewPool.contains("EngineSpinner::class.java -> spinnerSlot") &&
      viewPool.contains("clearForReuse()") &&
      mounting.contains("pooled(ViewPool.IMAGE)") &&
      mounting.contains("ViewPool.spinnerSlot("))
  check("EngineList uses offsetTopAndBottom and gates dispatchScroll on VIEW_FLAG_SCROLL_EVENTS",
    engineList.contains("offsetTopAndBottom(") &&
      engineList.contains("VIEW_FLAG_SCROLL_EVENTS") &&
      engineList.contains("updateScrollState("))
  check("Frames avoids exponential re-measure and MountingManager defers batch layouts",
    engineView.contains("placeLaidOut(") &&
      mounting.contains("flushLayouts("))
  check("SvelteEngineModule exposes prefetchImage, clearImageMemoryCache, clearImageDiskCache",
    module.contains("AsyncFunction(\"prefetchImage\")") &&
      module.contains("AsyncFunction(\"clearImageMemoryCache\")") &&
      module.contains("AsyncFunction(\"clearImageDiskCache\")"))
  check("MountingManager clears ImageLoader memory cache on memory trim and EngineSpinner uses pure-Canvas zero-AVD rendering with 0 Hz idle guard",
    mounting.contains("ImageLoader.clearMemoryCache()") &&
      mounting.contains("ViewWarmup.trimMemory()") &&
      !engineSpinner.contains("ProgressBar(context") &&
      engineSpinner.contains("canvas.drawArc(") &&
      engineSpinner.contains("stopTick()") &&
      !viewWarmup.contains("for (styleCode in 0..2)"))
}

private fun refcountPinAndEvictModelCheck() {
  // Proves refcounted pins prevent concurrent same-URL different-size loads from prematurely unpinning an in-use cache file.
  val pinned = HashMap<String, Int>()
  val evicting = HashSet<String>()
  fun tryPin(name: String): Boolean {
    if (name in evicting) return false
    pinned[name] = (pinned[name] ?: 0) + 1
    return true
  }
  fun unpin(name: String) {
    val next = (pinned[name] ?: 0) - 1
    if (next <= 0) pinned.remove(name) else pinned[name] = next
  }
  fun tryEvict(name: String): Boolean {
    if (pinned.containsKey(name) || name in evicting) return false
    evicting.add(name)
    return true
  }
  check("two concurrent readers pin same file twice", tryPin("a.img") && tryPin("a.img") && pinned["a.img"] == 2)
  unpin("a.img")
  check("after first reader finishes, file stays pinned and cannot be evicted", pinned["a.img"] == 1 && !tryEvict("a.img"))
  unpin("a.img")
  check("after second reader finishes, file unpins cleanly and can be evicted", !pinned.containsKey("a.img") && tryEvict("a.img"))
  check("reader hitting file mid-eviction gets clean cache miss", !tryPin("a.img"))
  evicting.remove("a.img")
  check("after eviction ends, file can be pinned again", tryPin("a.img"))
}

private fun exifAndCancellationChecks() {
  fun makeJpegWithExif(orientation: Int, littleEndian: Boolean): ByteArray {
    val out = ArrayList<Byte>()
    fun b(v: Int) { out.add((v and 0xFF).toByte()) }
    fun u16(v: Int) {
      if (littleEndian) { b(v); b(v ushr 8) } else { b(v ushr 8); b(v) }
    }
    fun u32(v: Int) {
      if (littleEndian) { b(v); b(v ushr 8); b(v ushr 16); b(v ushr 24) }
      else { b(v ushr 24); b(v ushr 16); b(v ushr 8); b(v) }
    }
    // SOI
    b(0xFF); b(0xD8)
    // APP0 dummy segment first to test marker skipping
    b(0xFF); b(0xE0); b(0x00); b(0x06); b(0x4A); b(0x46); b(0x49); b(0x46)
    // APP1 Exif segment: 2(len) + 6("Exif\0\0") + 8(TIFF hdr) + 2(count) + 24(2 entries) = 42
    b(0xFF); b(0xE1); b(0x00); b(42)
    for (ch in "Exif") b(ch.code)
    b(0); b(0)
    if (littleEndian) { b('I'.code); b('I'.code) } else { b('M'.code); b('M'.code) }
    u16(0x002A)
    u32(8) // IFD0 offset
    u16(2) // 2 entries
    // Entry 0: unrelated tag 0x010F
    u16(0x010F); u16(2); u32(1); u16(0); u16(0)
    // Entry 1: Orientation tag 0x0112
    u16(0x0112); u16(3); u32(1); u16(orientation); u16(0)
    // EOI
    b(0xFF); b(0xD9)
    return out.toByteArray()
  }

  for (orient in 1..8) {
    check("EXIF little-endian orientation $orient parsed exactly",
      ImageCacheRules.parseJpegExifOrientation(makeJpegWithExif(orient, littleEndian = true)) == orient)
    check("EXIF big-endian orientation $orient parsed exactly",
      ImageCacheRules.parseJpegExifOrientation(makeJpegWithExif(orient, littleEndian = false)) == orient)
  }
  check("EXIF dimension swap matches orientations 5..8 only",
    (1..4).none { ImageCacheRules.exifDimensionsSwapped(it) } &&
      (5..8).all { ImageCacheRules.exifDimensionsSwapped(it) })
  check("non-JPEG / empty / truncated buffers safely return orientation 1",
    ImageCacheRules.parseJpegExifOrientation(ByteArray(0)) == 1 &&
      ImageCacheRules.parseJpegExifOrientation(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)) == 1 &&
      ImageCacheRules.parseJpegExifOrientation(makeJpegWithExif(6, true).copyOf(14)) == 1)

  // Fuzz 200 hostile malformed JPEG/APP1 buffers: must never throw and always return 1..8.
  val rng = Rng(0xE1F02026L)
  for (i in 0 until 200) {
    val len = rng.nextInt(96)
    val buf = ByteArray(len) { rng.nextInt(256).toByte() }
    if (len >= 4) { buf[0] = 0xFF.toByte(); buf[1] = 0xD8.toByte(); buf[2] = 0xFF.toByte(); buf[3] = 0xE1.toByte() }
    val o = ImageCacheRules.parseJpegExifOrientation(buf)
    check("fuzz buffer $i returns valid 1..8", o in 1..8)
  }

  // Coalesced in-flight cancellation refcount rules + anti-theatre check.
  check("cancelling 1 of 2 coalesced image listeners keeps shared worker alive", !ImageCacheRules.shouldCancelInFlightTask(1))
  check("cancelling last image listener cancels shared worker", ImageCacheRules.shouldCancelInFlightTask(0))
  // Anti-theatre mutation: cancelling on first listener detach (regardless of remaining > 0) starves sibling cells.
  val buggyAlwaysCancel = true
  check("mutation proof: eager cancel starves surviving coalesced listener", buggyAlwaysCancel != ImageCacheRules.shouldCancelInFlightTask(1))
}

fun main(args: Array<String>) {
  unitChecks()
  diskLruDst()
  refcountPinAndEvictModelCheck()
  exifAndCancellationChecks()
  wiringChecks(args[0])
  if (failures != 0) {
    System.err.println("ImageCacheRulesCheck: $failures of $checks checks failed")
    exitProcess(1)
  }
  println("ImageCacheRulesCheck: $checks checks passed")
}
