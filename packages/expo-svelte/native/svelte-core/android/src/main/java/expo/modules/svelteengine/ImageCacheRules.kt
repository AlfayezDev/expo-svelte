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
   * True when an in-flight image load task has zero remaining active view listeners and can be
   * cancelled (skipping queued execution, HTTP reads, and offscreen WebP/JPEG decoding).
   */
  fun shouldCancelInFlightTask(remainingListeners: Int): Boolean = remainingListeners <= 0

  /** True when an EXIF orientation code rotates by 90°/270° and swaps source width/height. */
  fun exifDimensionsSwapped(orientation: Int): Boolean = orientation in 5..8

  /**
   * Pure-Kotlin bounds-checked JPEG EXIF Orientation (TIFF IFD0 tag `0x0112`) reader.
   * Returns 1..8 (1 = normal / no EXIF / non-JPEG / malformed). Zero Android or external deps.
   */
  fun parseJpegExifOrientation(bytes: ByteArray): Int {
    val n = bytes.size
    if (n < 12) return 1
    if ((bytes[0].toInt() and 0xFF) != 0xFF || (bytes[1].toInt() and 0xFF) != 0xD8) return 1
    var pos = 2
    while (pos + 4 <= n) {
      if ((bytes[pos].toInt() and 0xFF) != 0xFF) return 1
      while (pos < n && (bytes[pos].toInt() and 0xFF) == 0xFF) pos++
      if (pos >= n) return 1
      val marker = bytes[pos++].toInt() and 0xFF
      if (marker == 0xD9 || marker == 0xDA) return 1 // EOI / SOS
      if (marker == 0x01 || marker in 0xD0..0xD7) continue // standalone markers
      if (pos + 2 > n) return 1
      val segLen = ((bytes[pos].toInt() and 0xFF) shl 8) or (bytes[pos + 1].toInt() and 0xFF)
      if (segLen < 2 || pos + segLen > n) return 1
      if (marker == 0xE1 && segLen >= 16) {
        val hdr = pos + 2
        if (
          bytes[hdr].toInt() == 'E'.code &&
          bytes[hdr + 1].toInt() == 'x'.code &&
          bytes[hdr + 2].toInt() == 'i'.code &&
          bytes[hdr + 3].toInt() == 'f'.code &&
          bytes[hdr + 4].toInt() == 0 &&
          bytes[hdr + 5].toInt() == 0
        ) {
          val tiff = hdr + 6
          val segEnd = pos + segLen
          if (tiff + 8 > segEnd) return 1
          val littleEndian = when {
            bytes[tiff].toInt() == 'I'.code && bytes[tiff + 1].toInt() == 'I'.code -> true
            bytes[tiff].toInt() == 'M'.code && bytes[tiff + 1].toInt() == 'M'.code -> false
            else -> return 1
          }
          fun u16(off: Int): Int = if (littleEndian) {
            (bytes[off].toInt() and 0xFF) or ((bytes[off + 1].toInt() and 0xFF) shl 8)
          } else {
            ((bytes[off].toInt() and 0xFF) shl 8) or (bytes[off + 1].toInt() and 0xFF)
          }
          fun u32(off: Int): Long = if (littleEndian) {
            (bytes[off].toLong() and 0xFFL) or
              ((bytes[off + 1].toLong() and 0xFFL) shl 8) or
              ((bytes[off + 2].toLong() and 0xFFL) shl 16) or
              ((bytes[off + 3].toLong() and 0xFFL) shl 24)
          } else {
            ((bytes[off].toLong() and 0xFFL) shl 24) or
              ((bytes[off + 1].toLong() and 0xFFL) shl 16) or
              ((bytes[off + 2].toLong() and 0xFFL) shl 8) or
              (bytes[off + 3].toLong() and 0xFFL)
          }
          if (u16(tiff + 2) != 0x002A) return 1
          val ifdOff = u32(tiff + 4)
          if (ifdOff < 8L || ifdOff > (segEnd - tiff - 2).toLong()) return 1
          val ifd = tiff + ifdOff.toInt()
          val count = u16(ifd).coerceAtMost(256)
          var entry = ifd + 2
          for (i in 0 until count) {
            if (entry + 12 > segEnd) return 1
            if (u16(entry) == 0x0112) {
              val orient = u16(entry + 8)
              return if (orient in 1..8) orient else 1
            }
            entry += 12
          }
          return 1
        }
      }
      pos += segLen
    }
    return 1
  }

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
