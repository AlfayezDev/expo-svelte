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

  check("PropsViews decodes record 84 (ImageOptions)",
    propsViews.contains("84 ->") && propsViews.contains("v.imageCacheKey") && propsViews.contains("v.imageRecyclingKey"))
  check("EngineImage uses ImageCacheRules for disk LRU, RGB_565 guard, no eager prepareToDraw GPU bloat, no saveLayer, pooled onLayout reload, and listener gating",
    engineImage.contains("ImageCacheRules.planDiskEviction") &&
      engineImage.contains("ImageCacheRules.useRgb565") &&
      engineImage.contains("ImageCacheRules.shouldClearBeforeLoad") &&
      !engineImage.contains("prepareToDraw()") &&
      engineImage.contains("override fun hasOverlappingRendering(): Boolean = false") &&
      engineImage.contains("override fun onLayout(") &&
      engineImage.contains("VIEW_FLAG_IMAGE_EVENTS") &&
      engineImage.contains("inFlightLock"))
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
  check("MountingManager clears ImageLoader memory cache and ViewWarmup pins on memory trim",
    mounting.contains("ImageLoader.clearMemoryCache()") &&
      mounting.contains("ViewWarmup.trimMemory()") &&
      viewWarmup.contains("for (styleCode in 0..2)") &&
      viewWarmup.contains("warmedSpinnerStates"))
}

fun main(args: Array<String>) {
  unitChecks()
  diskLruDst()
  wiringChecks(args[0])
  if (failures != 0) {
    System.err.println("ImageCacheRulesCheck: $failures of $checks checks failed")
    exitProcess(1)
  }
  println("ImageCacheRulesCheck: $checks checks passed")
}
