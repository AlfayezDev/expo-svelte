package expo.modules.svelteengine

import java.security.MessageDigest

/**
 * Pure deterministic rules for [expo.modules.svelteengine.views.EngineImage] / `ImageLoader` caching,
 * downscaling, recycling, pixel format selection, and bounded LRU disk eviction.
 * Zero Android imports so `ImageCacheRulesCheck.kt` runs directly on the host JVM under `engine.sh`.
 */
object ImageCacheRules {
  const val CACHE_MEMORY_DISK = 0
  const val CACHE_MEMORY = 1
  const val CACHE_DISK = 2
  const val CACHE_NONE = 3

  const val DECODE_ARGB = 0
  const val DECODE_RGB565 = 1

  const val DISK_CAP_BYTES = 100L * 1024L * 1024L
  const val DISK_TARGET_BYTES = 80L * 1024L * 1024L
  const val MAX_TRANSITION_MS = 2000

  /** Snapshot of one cached file on disk for deterministic LRU eviction planning. */
  data class DiskEntry(val name: String, val sizeBytes: Long, val lastModifiedMs: Long)

  fun normalizePolicy(policy: Int): Int = if (policy in CACHE_MEMORY_DISK..CACHE_NONE) policy else CACHE_MEMORY_DISK

  fun parsePolicyName(name: String?): Int = when (name) {
    "memory" -> CACHE_MEMORY
    "disk" -> CACHE_DISK
    "none" -> CACHE_NONE
    else -> CACHE_MEMORY_DISK
  }

  fun canReadMemory(policy: Int): Boolean {
    val p = normalizePolicy(policy)
    return p == CACHE_MEMORY_DISK || p == CACHE_MEMORY
  }

  fun canWriteMemory(policy: Int): Boolean = canReadMemory(policy)

  fun canReadDisk(policy: Int): Boolean {
    val p = normalizePolicy(policy)
    return p == CACHE_MEMORY_DISK || p == CACHE_DISK
  }

  fun canWriteDisk(policy: Int): Boolean = canReadDisk(policy)

  /** Stable cache identity: explicit `cacheKey` overrides signed/expiring URLs. */
  fun cacheIdentity(uri: String, cacheKey: String?): String =
    if (!cacheKey.isNullOrEmpty()) cacheKey else uri

  /**
   * Quantizes requested decode dimensions to 16 px buckets (ceiling) so fractional Yoga rounding
   * (`219px` vs `220px`) hits the same in-memory decoded bitmap while never upscaling.
   */
  fun bucketDimension(px: Int): Int {
    if (px <= 0) return 0
    return ((px + 15) / 16) * 16
  }

  fun memoryKey(identity: String, reqW: Int, reqH: Int, decodeFormat: Int): String {
    val fmt = if (decodeFormat == DECODE_RGB565) 1 else 0
    return "$identity|${bucketDimension(reqW)}x${bucketDimension(reqH)}|f$fmt"
  }

  /** Deterministic SHA-256 hex filename (64 lowercase hex chars + `.img`) for bounded disk cache storage. */
  fun diskFileName(identity: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8))
    val chars = CharArray(digest.size * 2 + 4)
    val hex = "0123456789abcdef"
    for (i in digest.indices) {
      val b = digest[i].toInt() and 0xFF
      chars[i * 2] = hex[b ushr 4]
      chars[i * 2 + 1] = hex[b and 0x0F]
    }
    chars[digest.size * 2] = '.'
    chars[digest.size * 2 + 1] = 'i'
    chars[digest.size * 2 + 2] = 'm'
    chars[digest.size * 2 + 3] = 'g'
    return String(chars)
  }

  /** Power-of-two `BitmapFactory.Options.inSampleSize` downscale that still covers `[reqW] x [reqH]`. */
  fun sampleSize(srcW: Int, srcH: Int, reqW: Int, reqH: Int): Int {
    if (srcW <= 0 || srcH <= 0 || reqW <= 0 || reqH <= 0) return 1
    var s = 1
    while (srcW / (s * 2) >= reqW && srcH / (s * 2) >= reqH) s *= 2
    return s
  }

  /**
   * True when `Bitmap.Config.RGB_565` is safe to use (halves bitmap RAM):
   * only when the caller asked for RGB_565 AND the decoded MIME type is known-opaque (JPEG/BMP),
   * never for PNG/WebP/GIF which may carry alpha channels.
   */
  fun useRgb565(decodeFormat: Int, mimeType: String?): Boolean {
    if (decodeFormat != DECODE_RGB565) return false
    val m = mimeType?.lowercase() ?: return false
    return m == "image/jpeg" || m == "image/jpg" || m == "image/bmp"
  }

  /**
   * True when the view must clear its previously painted bitmap before loading the next source:
   * when the URI becomes null, when transitioning from a null URI, or when `recyclingKey` changed.
   */
  fun shouldClearBeforeLoad(
    prevUri: String?,
    nextUri: String?,
    prevRecyclingKey: String?,
    nextRecyclingKey: String?,
  ): Boolean {
    if (nextUri == null) return true
    if (prevRecyclingKey != nextRecyclingKey) return true
    return prevUri == null
  }

  /** Only crossfade asynchronous decodes; synchronous memory-cache hits paint instantly with zero flash. */
  fun effectiveCrossfadeMs(transitionMs: Int, fromMemoryCache: Boolean): Int {
    if (fromMemoryCache || transitionMs <= 0) return 0
    return transitionMs.coerceAtMost(MAX_TRANSITION_MS)
  }

  /** True when the URI is a remote HTTP(S) resource eligible for persistent disk caching. */
  fun isRemoteHttp(uri: String): Boolean =
    uri.startsWith("http://") || uri.startsWith("https://")

  /**
   * Deterministic LRU disk-cache eviction planner:
   * - If total size <= [capBytes], returns empty list.
   * - Otherwise evicts oldest `(lastModifiedMs asc, name asc)` non-pinned entries until total <= [targetBytes].
   */
  fun planDiskEviction(
    entries: List<DiskEntry>,
    capBytes: Long = DISK_CAP_BYTES,
    targetBytes: Long = DISK_TARGET_BYTES,
    pinnedNames: Set<String> = emptySet(),
  ): List<String> {
    var total = 0L
    for (e in entries) if (e.sizeBytes > 0L) total += e.sizeBytes
    if (total <= capBytes) return emptyList()
    val sorted = entries.sortedWith(compareBy<DiskEntry>({ it.lastModifiedMs }, { it.name }))
    val victims = ArrayList<String>()
    val target = targetBytes.coerceAtMost(capBytes)
    for (e in sorted) {
      if (total <= target) break
      if (e.name in pinnedNames) continue
      victims.add(e.name)
      if (e.sizeBytes > 0L) total -= e.sizeBytes
    }
    return victims
  }
}
