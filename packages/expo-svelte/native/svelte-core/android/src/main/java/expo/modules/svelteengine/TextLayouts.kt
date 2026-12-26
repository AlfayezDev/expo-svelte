package expo.modules.svelteengine

import android.content.res.AssetManager
import android.content.res.Resources
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.os.Trace
import android.text.Layout
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.LineHeightSpan
import android.text.style.MetricAffectingSpan
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.common.assets.ReactFontManager as CommonReactFontManager
import com.facebook.react.views.text.ReactFontManager
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * A layout ready to draw, with vertical (`textAlignVertical`) and horizontal (width-reused RTL/centered)
 * offsets in px plus optional spanned fragment hooks for zero-rebuild color-agnostic Dark/Light drawing.
 */
class BuiltText internal constructor(
  val layout: Layout,
  val verticalOffset: Float,
  val horizontalOffset: Float = 0f,
  internal val spans: Array<TextLayouts.FragmentSpan>? = null,
) {
  constructor(layout: Layout, verticalOffset: Float) : this(layout, verticalOffset, 0f, null)
}

/**
 * Builds `android.text.Layout` objects the way React Native's `TextLayoutManager` does (SPEC.md, "Text parity"): the same
 * attributes in the same order, `includeFontPadding`, break strategy, hyphenation, justification and alignment rules,
 * so the draw matches what Yoga measured through that class.
 */
@DoNotStrip
object TextLayouts {
  private class FontSnapshot(
    val assets: AssetManager?,
    val bundledFontBases: Set<String>,
    val bundledTypefaces: Map<String, Typeface>,
  )

  private val typefaceLock = Any()
  private val typefaceCache = HashMap<String, Typeface>()
  @Volatile private var fonts = FontSnapshot(null, emptySet(), emptyMap())
  @Volatile private var initializedAssets: AssetManager? = null

  private fun splitCamelName(compact: String): String {
    val out = StringBuilder(compact.length + 4)
    for (i in compact.indices) {
      val ch = compact[i]
      if (i > 0 && ch.isUpperCase() && compact[i - 1].isLowerCase()) out.append(' ')
      out.append(ch)
    }
    return out.toString()
  }

  private fun registerFontStyles(mgr: CommonReactFontManager, family: String, regular: Typeface, bold: Typeface) {
    mgr.setTypeface(family, Typeface.NORMAL, regular)
    mgr.setTypeface(family, Typeface.BOLD, bold)
    mgr.setTypeface(family, Typeface.ITALIC, Typeface.create(regular, Typeface.ITALIC))
    mgr.setTypeface(family, Typeface.BOLD_ITALIC, Typeface.create(bold, Typeface.ITALIC))
  }

  fun init(assetManager: AssetManager) {
    if (initializedAssets === assetManager) return
    synchronized(typefaceLock) {
      if (initializedAssets === assetManager) return
      initializedAssets = assetManager
    }
    val loaded = HashMap<String, Typeface>()
    val roots = HashSet<String>()
    try {
      for (file in assetManager.list("fonts") ?: emptyArray()) {
        val dot = file.lastIndexOf('.')
        if (dot <= 0) continue
        val ext = file.substring(dot + 1).lowercase(Locale.US)
        if (ext != "ttf" && ext != "otf") continue
        val base = file.substring(0, dot)
        try {
          val tf = Typeface.createFromAsset(assetManager, "fonts/$file")
          loaded[base] = tf
          val root = base
            .removeSuffix("-Regular")
            .removeSuffix("-Medium")
            .removeSuffix("-SemiBold")
            .removeSuffix("-Bold")
          roots.add(root)
        } catch (_: Throwable) {
          // Ignore malformed font assets.
        }
      }
    } catch (_: Throwable) {
      // Ignore missing assets/fonts directory.
    }
    // Publish the immutable font snapshot atomically before clearing the typeface cache so
    // concurrent JS-thread Yoga text measurement and main-thread rendering never see torn maps.
    fonts = FontSnapshot(assetManager, HashSet(loaded.keys), HashMap(loaded))
    synchronized(typefaceLock) {
      typefaceCache.clear()
    }

    // Register bundled static font stems and family roots (both compact like "GeistMono" and spaced like "Geist Mono")
    // with React Native's ReactFontManager so Yoga's TextLayoutManager / PreparedLayout measures and draws the exact
    // same bundled typefaces as TextLayouts without "Unrecognized font family" fallback to Roboto.
    if (loaded.isNotEmpty()) {
      val mgr = CommonReactFontManager.getInstance()
      for ((base, tf) in loaded) {
        registerFontStyles(mgr, base, tf, tf)
      }
      for (root in roots) {
        val regular = loaded["$root-Regular"] ?: loaded[root] ?: loaded["$root-Medium"] ?: loaded["$root-SemiBold"] ?: loaded["$root-Bold"] ?: continue
        val bold = loaded["$root-Bold"] ?: loaded["$root-SemiBold"] ?: loaded["$root-Medium"] ?: Typeface.create(regular, Typeface.BOLD)
        registerFontStyles(mgr, root, regular, bold)
        val spaced = splitCamelName(root)
        if (spaced != root) {
          registerFontStyles(mgr, spaced, regular, bold)
        }
      }
    }
  }

  /**
   * Resolves a CSS font family and numeric weight to a bundled static-weight font asset when present
   * (e.g. `"ReadexPro"` + `600` -> `"ReadexPro-SemiBold"`, `"Geist Mono"` -> `"GeistMono-Regular"`)
   * so `ReactFontManager` does not miss `*_bold.ttf` and fall back to system Roboto/Noto.
   */
  private fun resolveBundledFamily(snap: FontSnapshot, family: String, weight: Int): String? {
    val bundledFontBases = snap.bundledFontBases
    if (bundledFontBases.isEmpty()) return null
    val compact = family.replace(" ", "")
    // Exact asset already requested at regular weight: keep as-is unless weight asks for a heavier static file.
    if (weight < 500 && compact in bundledFontBases) return compact
    val root = compact
      .removeSuffix("-Regular")
      .removeSuffix("-Medium")
      .removeSuffix("-SemiBold")
      .removeSuffix("-Bold")
    val suffixes = when {
      weight >= 700 -> arrayOf("-Bold", "-SemiBold", "-Medium", "-Regular")
      weight >= 600 -> arrayOf("-SemiBold", "-Bold", "-Medium", "-Regular")
      weight >= 500 -> arrayOf("-Medium", "-SemiBold", "-Regular")
      else -> arrayOf("-Regular")
    }
    for (suffix in suffixes) {
      val candidate = "$root$suffix"
      if (candidate in bundledFontBases) return candidate
    }
    if (compact in bundledFontBases) return compact
    if (root in bundledFontBases) return root
    return null
  }

  internal fun typeface(family: String?, weight: Int, italic: Boolean): Typeface {
    val key = "$family|$weight|$italic"
    synchronized(typefaceLock) {
      typefaceCache[key]?.let { return it }
    }
    val snap = fonts
    val w = if (weight <= 0) 400 else weight
    val snapAssets = snap.assets
    val tf: Typeface = if (family != null && snapAssets != null) {
      val resolved = resolveBundledFamily(snap, family, w)
      val direct = if (resolved != null) snap.bundledTypefaces[resolved] else null
      if (direct != null) {
        if (italic) Typeface.create(direct, Typeface.ITALIC) else direct
      } else {
        @Suppress("DEPRECATION")
        ReactFontManager.getInstance().getTypeface(family, w, italic, snapAssets)
      }
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      Typeface.create(Typeface.DEFAULT, w, italic)
    } else {
      Typeface.create(Typeface.DEFAULT, if (w >= 600) (if (italic) Typeface.BOLD_ITALIC else Typeface.BOLD) else (if (italic) Typeface.ITALIC else Typeface.NORMAL))
    }
    synchronized(typefaceLock) {
      typefaceCache[key] = tf
    }
    return tf
  }

  /** React Native's pixel font size: `ceil` of the already scaled size (`TextAttributeProps.setFontSize`). */
  private fun pixelSize(size: Float) = ceil(size.toDouble()).toFloat()

  private val featureLock = Any()
  private val featureCache = HashMap<Int, String?>()

  /** `FontVariant` bits to `Paint.fontFeatureSettings` (`TextAttributeProps.setFontVariant`). */
  private fun features(bits: Int): String? {
    if (bits == 0) return null
    synchronized(featureLock) {
      if (featureCache.containsKey(bits)) return featureCache[bits]
    }
    val out = ArrayList<String>(2)
    if (bits and (1 shl 1) != 0) out.add("'smcp'")
    if (bits and (1 shl 2) != 0) out.add("'onum'")
    if (bits and (1 shl 3) != 0) out.add("'lnum'")
    if (bits and (1 shl 4) != 0) out.add("'tnum'")
    if (bits and (1 shl 5) != 0) out.add("'pnum'")
    for (n in 1..20) if (bits and (1 shl (5 + n)) != 0) out.add(String.format(Locale.US, "'ss%02d'", n))
    val value = if (out.isEmpty()) null else out.joinToString(", ")
    synchronized(featureLock) {
      featureCache[bits] = value
    }
    return value
  }

  /**
   * One span per fragment carrying what React Native spreads over `ReactForegroundColorSpan`, `ReactBackgroundColorSpan`,
   * `ReactOpacitySpan`, `CustomLetterSpacingSpan`, `ReactAbsoluteSizeSpan`, `CustomStyleSpan`, underline, strike-through
   * and `ShadowStyleSpan`; they only write paint fields, so one span applying them in the same order is equivalent.
   */
  internal class FragmentSpan(val frag: Fragment, val fragIndex: Int) : MetricAffectingSpan() {
    var size = pixelSize(frag.size)
    @JvmField var drawColor: Int = frag.color
    private val features = features(frag.variant)

    override fun updateDrawState(ds: TextPaint) {
      ds.color = drawColor
      if (frag.flags and 4 != 0) ds.bgColor = frag.background
      if (!frag.opacity.isNaN()) {
        ds.alpha = (Color.alpha(ds.color) * frag.opacity).roundToInt()
        if (ds.bgColor != 0) {
          ds.bgColor = Color.argb((Color.alpha(ds.bgColor) * frag.opacity).roundToInt(), Color.red(ds.bgColor), Color.green(ds.bgColor), Color.blue(ds.bgColor))
        }
      }
      apply(ds)
      ds.isUnderlineText = frag.flags and 1 != 0
      ds.isStrikeThruText = frag.flags and 2 != 0
      if ((frag.shadowDx != 0f || frag.shadowDy != 0f || frag.shadowRadius != 0f) && Color.alpha(frag.shadowColor) != 0) {
        ds.setShadowLayer(frag.shadowRadius, frag.shadowDx, frag.shadowDy, frag.shadowColor)
      }
    }

    override fun updateMeasureState(ds: TextPaint) = apply(ds)

    private fun apply(ds: TextPaint) {
      ds.letterSpacing = if (size > 0f) frag.letterSpacing / size else 0f
      ds.textSize = size
      ds.typeface = typeface(frag.family, frag.weight, frag.italic)
      ds.fontFeatureSettings = features
      // As `CustomStyleSpan`, which React Native only sets for a fragment with a weight, style or family: the paint must
      // measure the way React Native measured the node, or a text that fits Yoga's width to the pixel wraps here.
      ds.isSubpixelText = frag.styled
      ds.isLinearText = frag.styled
    }
  }

  /** `CustomLineHeightSpan`. */
  internal class LineHeight(height: Float) : LineHeightSpan {
    val lineHeight: Int = ceil(height.toDouble()).toInt()

    override fun chooseHeight(text: CharSequence, start: Int, end: Int, spanstartv: Int, v: Int, fm: Paint.FontMetricsInt) {
      val leading = lineHeight - ((-fm.ascent) + fm.descent)
      fm.ascent -= ceil(leading / 2.0f).toInt()
      fm.descent += floor(leading / 2.0f).toInt()
      if (start == 0) fm.top = fm.ascent
      if (end == text.length) fm.bottom = fm.descent
    }
  }

  /** `TextTransform.apply`. */
  internal fun transformed(text: String, mode: Int): String = TextTransform.apply(text, mode)

  /** Visual side of an un-ellipsized non-justified layout (0=left, 1=center, 2=right), or -1 if mixed paragraph directions. */
  private fun layoutVisualSide(layout: Layout): Int {
    val lines = layout.lineCount
    if (lines <= 0) return -1
    val dir0 = layout.getParagraphDirection(0)
    for (ln in 1 until lines) {
      if (layout.getParagraphDirection(ln) != dir0) return -1
    }
    return when (layout.alignment) {
      Layout.Alignment.ALIGN_CENTER -> 1
      Layout.Alignment.ALIGN_NORMAL -> if (dir0 < 0) 2 else 0
      Layout.Alignment.ALIGN_OPPOSITE -> if (dir0 < 0) 0 else 2
    }
  }

  /** Horizontal canvas translation (px) to render a layout built at [layoutWidth] identically inside [boxWidth]. */
  internal fun computeReuseOffsetPx(layoutWidth: Int, boxWidth: Int, visualSide: Int): Float = when (visualSide) {
    1 -> ((boxWidth - layoutWidth) / 2).toFloat()
    2 -> (boxWidth - layoutWidth).toFloat()
    else -> 0f
  }

  private fun reusedBuilt(built: BuiltText, boxWidth: Int, visualSide: Int): BuiltText {
    val dx = computeReuseOffsetPx(built.layout.width, boxWidth, visualSide)
    return if (dx == 0f) built else BuiltText(built.layout, built.verticalOffset, dx, built.spans)
  }

  /**
   * Pre-built Direct Engine text layout transferred directly from JS-thread Yoga measurement to UI-thread
   * `EngineText.rebuild()` via Record 22 (`objects[]`), eliminating duplicate `StaticLayout` builds and
   * `TextLayouts.cache` hash/lock overhead while validating exact width compatibility on resize.
   */
  private class DirectPrepared(
    val built: BuiltText,
    val expectedWidth: Int,
    val minWidth: Int,
    val singleLine: Boolean,
    val reusableVisualSide: Int,
  ) {
    fun resolve(width: Int, spec: TextSpec): BuiltText? {
      if (spec.vAlign != 0 || spec.fit) return null
      if (width == expectedWidth) return built
      if (reusableVisualSide < 0 || width < minWidth) return null
      if (!singleLine && width > expectedWidth) return null
      return reusedBuilt(built, width, reusableVisualSide)
    }
  }

  private val directPreparedLock = Any()
  private val directBatchPrepared = ArrayList<DirectPrepared?>(64)

  @DoNotStrip
  @JvmStatic
  fun clearDirectPreparedBatch() {
    synchronized(directPreparedLock) {
      directBatchPrepared.clear()
    }
  }

  @DoNotStrip
  @JvmStatic
  fun takeDirectPreparedBatch(handles: IntArray): Array<Any?> {
    synchronized(directPreparedLock) {
      val size = directBatchPrepared.size
      val out = Array<Any?>(handles.size) { i ->
        val h = handles[i]
        if (h >= 0 && h < size) directBatchPrepared[h] else null
      }
      directBatchPrepared.clear()
      return out
    }
  }

  /** The prepared layout of the spec when Direct Engine built one; drawn as is with its own vertical/horizontal offset. */
  private fun prepared(spec: TextSpec, width: Int): BuiltText? {
    val o = spec.prepared as? DirectPrepared ?: return null
    return o.resolve(width, spec)
  }

  /** `getTextAlignment` (paragraph versus script direction swap) and `getTextJustificationMode`. */
  private fun alignment(spec: TextSpec, text: CharSequence): Layout.Alignment {
    val scriptRtl = TextDirectionHeuristics.FIRSTSTRONG_LTR.isRtl(text, 0, text.length)
    val swap = spec.rtl != scriptRtl
    var alignment = if (swap) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL
    when (spec.align) {
      1 -> alignment = Layout.Alignment.ALIGN_CENTER
      2 -> alignment = if (swap) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE
    }
    return alignment
  }

  private fun staticLayout(
    text: CharSequence,
    paint: TextPaint,
    width: Int,
    spec: TextSpec,
    limitLines: Boolean,
  ): Layout {
    val builder = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
      .setAlignment(alignment(spec, text))
      .setLineSpacing(0f, 1f)
      .setIncludePad(spec.includeFontPadding)
      .setBreakStrategy(spec.breakStrategy)
      .setHyphenationFrequency(spec.hyphenation)
    if (limitLines && spec.maxLines > 0) {
      val where = when (spec.ellipsize) {
        0 -> TextUtils.TruncateAt.END
        1 -> TextUtils.TruncateAt.START
        2 -> TextUtils.TruncateAt.MIDDLE
        else -> null
      }
      builder.setEllipsize(where).setMaxLines(spec.maxLines)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      builder.setJustificationMode(if (spec.align == 3) Layout.JUSTIFICATION_MODE_INTER_WORD else Layout.JUSTIFICATION_MODE_NONE)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) builder.setUseLineSpacingFromFallbacks(true)
    return builder.build()
  }

  /** The paint of a text that has no span: the first fragment's own size, colour and typeface (it can't ellipsize, so nothing measures with the paint itself). */
  private fun basePaint(first: Fragment): TextPaint {
    val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG)
    val size = pixelSize(first.size)
    paint.textSize = size
    paint.color = first.color
    paint.typeface = typeface(first.family, first.weight, first.italic)
    paint.isSubpixelText = first.styled
    paint.isLinearText = first.styled
    if (size > 0f) paint.letterSpacing = first.letterSpacing / size
    return paint
  }

  /**
   * The paint `ReactTextView` (a `TextView`) lays a text out with when it draws, which is not the one `TextLayoutManager` measures with: the platform's default typeface at
   * the paragraph's size with the hinted flags a `TextView` starts with, and the letter spacing as an em share of that size. The fragments' typeface and the rest come from
   * their spans. It matters where the layout measures with the paint itself and not with a span: the ellipsis (`Layout.calculateEllipsis` measures "…" with the layout's
   * paint), so a line that ends in one fits a letter more or less by how wide that "…" is in the font the view has, not the text's.
   */
  private fun viewPaint(first: Fragment): TextPaint {
    val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG)
    val size = pixelSize(first.size)
    paint.textSize = size
    paint.color = first.color
    if (size > 0f) paint.letterSpacing = first.letterSpacing / size
    return paint
  }

  /**
   * `adjustSpannableFontToFit`: binary search over the font size between the minimum (4 dp, or `minimumFontSize` read as
   * pixels like React Native) and the largest fragment, scaling every fragment by the ratio between steps; leaves the final
   * sizes in [spans] and in [paint].
   */
  private fun adjustToFit(
    text: Spannable,
    spans: List<FragmentSpan>,
    paint: TextPaint,
    width: Int,
    height: Int,
    spec: TextSpec,
    density: Float,
  ) {
    val safeDensity = if (density > 0f && density.isFinite()) density else Resources.getSystem().displayMetrics.density
    val minimum = (if (spec.minFontSize.isNaN()) 4f * safeDensity else spec.minFontSize).toInt()
    var largest = minimum
    for (s in spans) largest = max(largest, s.size.toInt())
    var intervalStart = minimum
    var intervalEnd = largest
    var previous = largest
    while (true) {
      val current = (intervalStart + intervalEnd + 1) / 2
      val ratio = current.toFloat() / previous.toFloat()
      paint.textSize = max((paint.textSize * ratio).toInt(), minimum).toFloat()
      for (s in spans) s.size = max((s.size * ratio).toInt(), minimum).toFloat()
      val layout = staticLayout(text, paint, width, spec, false)
      if (intervalStart == intervalEnd) break
      val singleLineExceedsWidth = text.length == 1 && layout.getLineWidth(0) > width
      val exceedsHeight = height > 0 && layout.height > height
      val exceedsLines = spec.maxLines > 0 && layout.lineCount > spec.maxLines
      if (current > minimum && (exceedsLines || exceedsHeight || singleLineExceedsWidth)) {
        intervalEnd = if (intervalEnd - intervalStart == 1) intervalStart else current
      } else {
        intervalStart = current
      }
      previous = current
    }
  }

  /** `getVerticalOffset`. */
  private fun verticalOffset(layout: Layout, spec: TextSpec, boxHeight: Int): Float {
    if (spec.vAlign == 0 || boxHeight <= 0) return 0f
    val textHeight = layout.height
    if (textHeight > boxHeight) return 0f
    return if (spec.vAlign == 1) (boxHeight - textHeight) / 2f else (boxHeight - textHeight).toFloat()
  }

  /**
   * Layout for [spec] at [width] px (text box, padding excluded); [height] is the box height used by `textAlignVertical` and
   * `adjustsFontSizeToFit`. A prepared layout wins; null when there is nothing to draw. Layouts built here are kept in a
   * bounded cache keyed by everything that decides them (fragments, paragraph options, width, and the height when it
   * matters), so a row that mounts again with the same text, style and width draws the layout it had before. A layout
   * is immutable once built and drawn from the main thread only, so views share cached ones.
   */
  fun build(
    spec: TextSpec,
    width: Int,
    height: Int,
    density: Float = Resources.getSystem().displayMetrics.density,
    colorAgnostic: Boolean = false,
  ): BuiltText? {
    prepared(spec, width)?.let { return it }
    val frags = spec.fragments ?: return null
    if (frags.isEmpty() || width <= 0) return null
    val probe = LayoutKey.threadProbe().also { it.fill(spec, frags, width, height, density, colorAgnostic) }
    synchronized(cacheLock) {
      cache[probe]?.let { return it }
    }
    Trace.beginSection("SvelteEngine.text.build")
    val built = try {
      buildUncached(spec, frags, width, height, density)
    } finally {
      Trace.endSection()
    }
    store(probe.snapshot(), built)
    return built
  }

  private fun maxLineWidth(layout: Layout): Float {
    var maxW = 0f
    for (l in 0 until layout.lineCount) {
      val lw = layout.getLineWidth(l)
      if (lw > maxW) maxW = lw
    }
    return maxW
  }

  private fun clampMeasure(raw: Float, spec: Float, mode: Int): Float = when (mode) {
    1 -> if (spec.isFinite() && spec >= 0f) spec else raw
    2 -> if (spec.isFinite() && spec >= 0f) kotlin.math.min(raw, spec) else raw
    else -> raw
  }

  /**
   * Thread-safe JNI entry called by C++20 `DirectEngineCore`'s `AndroidHostMeasurer` on the JS thread.
   * Builds and caches the `StaticLayout` via [build] so `EngineText.rebuild()` hits the same
   * cached [BuiltText] on draw for measure/draw parity.
   * Returns `[measuredWidthDp, measuredHeightDp]`.
   */
  @DoNotStrip
  @JvmStatic
  fun measureDirect(
    texts: Array<String>,
    fontSizesPx: FloatArray,
    colors: IntArray,
    weights: IntArray,
    italics: BooleanArray,
    families: Array<String?>,
    letterSpacingsPx: FloatArray,
    lineHeightsPx: FloatArray,
    flags: IntArray,
    transforms: IntArray,
    variants: IntArray,
    align: Int,
    maxLines: Int,
    ellipsize: Int,
    breakStrategy: Int,
    includeFontPadding: Boolean,
    hyphenation: Int,
    fit: Boolean,
    minFontSizePx: Float,
    vAlign: Int,
    rtl: Boolean,
    widthPx: Float,
    widthMode: Int,
    heightPx: Float,
    heightMode: Int,
    density: Float,
    batchHandle: Int,
  ): FloatArray {
    val safeDensity = if (density.isFinite() && density > 0f) density else 1f
    val count = texts.size
    if (count == 0) return floatArrayOf(0f, 0f)

    val spec = TextSpec()
    spec.align = align
    spec.maxLines = maxLines
    spec.ellipsize = ellipsize
    spec.breakStrategy = breakStrategy
    spec.includeFontPadding = includeFontPadding
    spec.hyphenation = hyphenation
    spec.fit = fit
    spec.minFontSize = minFontSizePx
    spec.vAlign = vAlign
    spec.rtl = rtl
    val frags = ArrayList<Fragment>(count)
    for (i in 0 until count) {
      val f = Fragment(
        text = texts[i],
        size = fontSizesPx[i],
        color = colors[i],
        weight = weights[i],
        italic = italics[i],
        family = families[i],
        letterSpacing = letterSpacingsPx[i],
        lineHeight = lineHeightsPx[i],
      )
      f.flags = flags[i]
      f.transform = transforms[i]
      f.variant = variants[i]
      frags.add(f)
    }
    spec.fragments = frags

    // MeasureMode: 0 = Undefined, 1 = Exactly, 2 = AtMost
    val constrainedWidth = widthMode != 0 && widthPx.isFinite() && widthPx > 0f
    val availWidthPx = if (constrainedWidth) max(1, ceil(widthPx.toDouble()).toInt()) else 100_000
    val availHeightPx = if (heightMode != 0 && heightPx.isFinite() && heightPx > 0f) ceil(heightPx.toDouble()).toInt() else 0

    val built = build(spec, availWidthPx, availHeightPx, safeDensity, colorAgnostic = true) ?: return floatArrayOf(0f, 0f)
    val layout = built.layout
    val maxLineW = maxLineWidth(layout)
    val measuredW = clampMeasure(ceil(maxLineW), widthPx, widthMode)
    val measuredH = clampMeasure(layout.height.toFloat(), heightPx, heightMode)
    val minW = ceil(maxLineW).toInt()
    val ellipsized = layout.lineCount > 0 && layout.getEllipsisCount(layout.lineCount - 1) > 0
    val singleLine = layout.lineCount == 1
    val reusableSide = if (!ellipsized && align != 3 && vAlign == 0 && !fit) layoutVisualSide(layout) else -1
    if (constrainedWidth && reusableSide >= 0) {
      val roundedW = widthPx.roundToInt()
      if (roundedW > 0 && roundedW != availWidthPx && roundedW >= minW && (singleLine || roundedW <= availWidthPx)) {
        val probe = LayoutKey.threadProbe().also { it.fill(spec, frags, roundedW, availHeightPx, safeDensity, colorAgnostic = true) }
        val present = synchronized(cacheLock) { cache.containsKey(probe) }
        if (!present) store(probe.snapshot(), reusedBuilt(built, roundedW, reusableSide))
      }
    }
    if (reusableSide >= 0 && minW > 0 && minW != availWidthPx && (singleLine || minW <= availWidthPx)) {
      // Yoga shrinks `AtMost` boxes to `minW`: alias `built` (with exact RTL/center horizontal offset)
      // under `minW` so UI-thread `EngineText.rebuild()` hits `TextLayouts.cache` even on C++ cache hits.
      val probe = LayoutKey.threadProbe().also { it.fill(spec, frags, minW, availHeightPx, safeDensity, colorAgnostic = true) }
      val present = synchronized(cacheLock) { cache.containsKey(probe) }
      if (!present) store(probe.snapshot(), reusedBuilt(built, minW, reusableSide))
    }
    if (batchHandle >= 0 && vAlign == 0 && !fit) {
      val entry = DirectPrepared(built, availWidthPx, minW, singleLine, reusableSide)
      synchronized(directPreparedLock) {
        while (directBatchPrepared.size <= batchHandle) directBatchPrepared.add(null)
        directBatchPrepared[batchHandle] = entry
      }
    }
    return floatArrayOf(measuredW / safeDensity, measuredH / safeDensity)
  }

  /**
   * Scalar JNI fast path for single-fragment plain text.
   * Packs `(widthDp.toRawBits() << 32) | heightDp.toRawBits()` into a single `Long`, avoiding
   * 11 Java array allocations per text measurement while still populating [cache] for draw parity.
   */
  @DoNotStrip
  @JvmStatic
  fun measureDirectSingle(
    text: String,
    fontSizePx: Float,
    color: Int,
    weight: Int,
    italic: Boolean,
    family: String?,
    letterSpacingPx: Float,
    lineHeightPx: Float,
    flags: Int,
    transform: Int,
    variant: Int,
    align: Int,
    maxLines: Int,
    ellipsize: Int,
    breakStrategy: Int,
    includeFontPadding: Boolean,
    hyphenation: Int,
    fit: Boolean,
    minFontSizePx: Float,
    vAlign: Int,
    rtl: Boolean,
    widthPx: Float,
    widthMode: Int,
    heightPx: Float,
    heightMode: Int,
    density: Float,
    batchHandle: Int,
  ): Long {
    if (text.isEmpty()) return 0L
    val safeDensity = if (density.isFinite() && density > 0f) density else 1f
    val spec = TextSpec()
    spec.align = align
    spec.maxLines = maxLines
    spec.ellipsize = ellipsize
    spec.breakStrategy = breakStrategy
    spec.includeFontPadding = includeFontPadding
    spec.hyphenation = hyphenation
    spec.fit = fit
    spec.minFontSize = minFontSizePx
    spec.vAlign = vAlign
    spec.rtl = rtl
    val f = Fragment(
      text = text,
      size = fontSizePx,
      color = color,
      weight = weight,
      italic = italic,
      family = if (family.isNullOrEmpty()) null else family,
      letterSpacing = letterSpacingPx,
      lineHeight = lineHeightPx,
    )
    f.flags = flags
    f.transform = transform
    f.variant = variant
    val frags = ArrayList<Fragment>(1)
    frags.add(f)
    spec.fragments = frags

    val constrainedWidth = widthMode != 0 && widthPx.isFinite() && widthPx > 0f
    val availWidthPx = if (constrainedWidth) max(1, ceil(widthPx.toDouble()).toInt()) else 100_000
    val availHeightPx = if (heightMode != 0 && heightPx.isFinite() && heightPx > 0f) ceil(heightPx.toDouble()).toInt() else 0

    val built = build(spec, availWidthPx, availHeightPx, safeDensity, colorAgnostic = true) ?: return 0L
    val layout = built.layout
    val maxLineW = maxLineWidth(layout)
    val measuredW = clampMeasure(ceil(maxLineW), widthPx, widthMode)
    val measuredH = clampMeasure(layout.height.toFloat(), heightPx, heightMode)
    val minW = ceil(maxLineW).toInt()
    val ellipsized = layout.lineCount > 0 && layout.getEllipsisCount(layout.lineCount - 1) > 0
    val singleLine = layout.lineCount == 1
    // Un-ellipsized non-justified layouts with uniform paragraph direction are shape-invariant across
    // widths in [minW, availWidthPx] (or >= minW for single line) with an exact horizontal draw shift.
    val reusableSide = if (!ellipsized && align != 3 && vAlign == 0 && !fit) layoutVisualSide(layout) else -1
    if (constrainedWidth && reusableSide >= 0) {
      // Yoga pixel-rounds frames (`round(x+w) - round(x)`), which can be 1px narrower than `ceil(widthPx)`.
      // Cache under the rounded width too so C++ `singleCache_` hits still hit `TextLayouts.cache` on draw.
      val roundedW = widthPx.roundToInt()
      if (roundedW > 0 && roundedW != availWidthPx && roundedW >= minW && (singleLine || roundedW <= availWidthPx)) {
        val probe = LayoutKey.threadProbe().also { it.fill(spec, frags, roundedW, availHeightPx, safeDensity, colorAgnostic = true) }
        val present = synchronized(cacheLock) { cache.containsKey(probe) }
        if (!present) store(probe.snapshot(), reusedBuilt(built, roundedW, reusableSide))
      }
    }
    if (reusableSide >= 0 && minW > 0 && minW != availWidthPx && (singleLine || minW <= availWidthPx)) {
      val probe = LayoutKey.threadProbe().also { it.fill(spec, frags, minW, availHeightPx, safeDensity, colorAgnostic = true) }
      val present = synchronized(cacheLock) { cache.containsKey(probe) }
      if (!present) store(probe.snapshot(), reusedBuilt(built, minW, reusableSide))
    }
    if (batchHandle >= 0 && vAlign == 0 && !fit) {
      val entry = DirectPrepared(built, availWidthPx, minW, singleLine, reusableSide)
      synchronized(directPreparedLock) {
        while (directBatchPrepared.size <= batchHandle) directBatchPrepared.add(null)
        directBatchPrepared[batchHandle] = entry
      }
    }
    val wBits = (measuredW / safeDensity).toRawBits().toLong() and 0xFFFFFFFFL
    val hBits = (measuredH / safeDensity).toRawBits().toLong() and 0xFFFFFFFFL
    return (wBits shl 32) or hBits
  }

  /**
   * Thread-safe JNI entry measuring an `EngineInput` (`TextInput`) with Android's actual font metrics /
   * `StaticLayout` so single-line and multiline inputs size identically to `EngineInput` draw.
   * Returns packed `(widthDpBits << 32) | heightDpBits`.
   */
  @DoNotStrip
  @JvmStatic
  fun measureInputDirect(
    text: String,
    placeholder: String,
    fontSizePx: Float,
    lineHeightPx: Float,
    multiline: Boolean,
    includeFontPadding: Boolean,
    widthPx: Float,
    widthMode: Int,
    heightPx: Float,
    heightMode: Int,
    density: Float,
  ): Long {
    val safeDensity = if (density.isFinite() && density > 0f) density else 1f
    val sample = when {
      text.isNotEmpty() -> if (multiline && text.endsWith('\n')) "$text " else text
      placeholder.isNotEmpty() -> placeholder
      else -> " "
    }
    val spec = TextSpec()
    spec.maxLines = if (multiline) 0 else 1
    spec.includeFontPadding = includeFontPadding
    val f = Fragment(
      text = sample,
      size = if (fontSizePx > 0f) fontSizePx else 14f * safeDensity,
      color = Color.BLACK,
      weight = 0,
      italic = false,
      family = null,
      letterSpacing = 0f,
      lineHeight = if (multiline && lineHeightPx > 0f) lineHeightPx else 0f,
    )
    val frags = ArrayList<Fragment>(1)
    frags.add(f)
    spec.fragments = frags
    val constrainedWidth = widthMode != 0 && widthPx.isFinite() && widthPx > 0f
    val availWidthPx = if (constrainedWidth) max(1, ceil(widthPx.toDouble()).toInt()) else 100_000
    val availHeightPx = if (heightMode != 0 && heightPx.isFinite() && heightPx > 0f) ceil(heightPx.toDouble()).toInt() else 0
    val built = build(spec, availWidthPx, availHeightPx, safeDensity)
    val rawW = if (built != null && built.layout.lineCount > 0) ceil(maxLineWidth(built.layout)) else 0f
    val rawH = max(built?.layout?.height?.toFloat() ?: (fontSizePx * 1.35f), if (multiline && lineHeightPx > 0f) lineHeightPx else 0f)
    val measuredW = clampMeasure(rawW, widthPx, widthMode)
    val measuredH = clampMeasure(rawH, heightPx, heightMode)
    val wBits = (measuredW / safeDensity).toRawBits().toLong() and 0xFFFFFFFFL
    val hBits = (measuredH / safeDensity).toRawBits().toLong() and 0xFFFFFFFFL
    return (wBits shl 32) or hBits
  }

  /** Drops every cached layout (memory pressure or configuration change). */
  fun clearCache() {
    synchronized(cacheLock) {
      cache.clear()
      cachedChars = 0
    }
  }

  private val cacheLock = Any()
  private val cache = LinkedHashMap<LayoutKey, BuiltText>(256, 0.75f, true)
  private var cachedChars = 0

  private fun store(key: LayoutKey, built: BuiltText) {
    synchronized(cacheLock) {
      cache[key] = built
      cachedChars += key.chars
      if (cache.size <= MAX_ENTRIES && cachedChars <= MAX_CHARS) return
      val it = cache.entries.iterator()
      while (it.hasNext() && (cache.size > MAX_ENTRIES || cachedChars > MAX_CHARS)) {
        val eldest = it.next()
        cachedChars -= eldest.key.chars
        it.remove()
      }
    }
  }

  private const val MAX_ENTRIES = 2048
  private const val MAX_CHARS = 512_000

  /**
   * What decides a layout, compared by value. [probe] is one reusable instance filled for every lookup (so a hit
   * allocates nothing); a miss stores [snapshot], a copy that owns its fragment list because animated props edit the
   * spec's list in place.
   */
  private class LayoutKey {
    var frags: List<Fragment> = emptyList()
    var align = 0
    var maxLines = 0
    var ellipsize = 0
    var breakStrategy = 0
    var includeFontPadding = true
    var hyphenation = 0
    var fit = false
    var minFontSize = 0
    var vAlign = 0
    var rtl = false
    var colorAgnostic = false
    var width = 0
    var height = 0
    var densityBits = 0
    var hash = 0
    var chars = 0

    fun fill(spec: TextSpec, fragments: List<Fragment>, width: Int, height: Int, density: Float, colorAgnostic: Boolean = false) {
      frags = fragments
      align = spec.align
      maxLines = spec.maxLines
      ellipsize = spec.ellipsize
      breakStrategy = spec.breakStrategy
      includeFontPadding = spec.includeFontPadding
      hyphenation = spec.hyphenation
      fit = spec.fit
      minFontSize = spec.minFontSize.toRawBits()
      vAlign = spec.vAlign
      rtl = spec.rtl
      this.colorAgnostic = colorAgnostic
      this.width = width
      // The box height only shapes the layout for vertical alignment and shrink-to-fit.
      this.height = if (spec.vAlign != 0 || spec.fit) height else 0
      this.densityBits = if (spec.fit) density.toRawBits() else 0
      var h = width
      h = h * 31 + this.height
      h = h * 31 + this.densityBits
      h = h * 31 + align
      h = h * 31 + maxLines
      h = h * 31 + ellipsize
      h = h * 31 + breakStrategy
      h = h * 31 + hyphenation
      h = h * 31 + vAlign
      h = h * 31 + minFontSize
      h = h * 31 + ((if (includeFontPadding) 1 else 0) or (if (fit) 2 else 0) or (if (rtl) 4 else 0) or (if (colorAgnostic) 8 else 0))
      var n = 0
      for (i in fragments.indices) {
        val f = fragments[i]
        h = h * 31 + f.text.hashCode()
        h = h * 31 + f.size.toRawBits()
        if (!colorAgnostic) h = h * 31 + f.color
        h = h * 31 + f.weight
        h = h * 31 + (if (f.italic) 1 else 0)
        h = h * 31 + (f.family?.hashCode() ?: 0)
        h = h * 31 + f.letterSpacing.toRawBits()
        h = h * 31 + f.lineHeight.toRawBits()
        h = h * 31 + f.flags
        h = h * 31 + f.transform
        h = h * 31 + f.background
        h = h * 31 + f.opacity.toRawBits()
        h = h * 31 + f.shadowDx.toRawBits()
        h = h * 31 + f.shadowDy.toRawBits()
        h = h * 31 + f.shadowRadius.toRawBits()
        h = h * 31 + f.shadowColor
        h = h * 31 + f.variant
        n += f.text.length
      }
      hash = h
      chars = n
    }

    fun snapshot(): LayoutKey {
      val k = LayoutKey()
      k.frags = ArrayList(frags)
      k.align = align; k.maxLines = maxLines; k.ellipsize = ellipsize; k.breakStrategy = breakStrategy
      k.includeFontPadding = includeFontPadding; k.hyphenation = hyphenation; k.fit = fit; k.minFontSize = minFontSize
      k.vAlign = vAlign; k.rtl = rtl; k.colorAgnostic = colorAgnostic
      k.width = width; k.height = height; k.densityBits = densityBits; k.hash = hash; k.chars = chars
      return k
    }

    override fun hashCode() = hash

    override fun equals(other: Any?): Boolean {
      if (other !is LayoutKey) return false
      if (hash != other.hash || width != other.width || height != other.height || densityBits != other.densityBits || frags.size != other.frags.size) return false
      if (align != other.align || maxLines != other.maxLines || ellipsize != other.ellipsize || breakStrategy != other.breakStrategy ||
        includeFontPadding != other.includeFontPadding || hyphenation != other.hyphenation || fit != other.fit ||
        minFontSize != other.minFontSize || vAlign != other.vAlign || rtl != other.rtl || colorAgnostic != other.colorAgnostic
      ) return false
      for (i in frags.indices) if (!same(frags[i], other.frags[i], colorAgnostic)) return false
      return true
    }

    private fun same(a: Fragment, b: Fragment, ignoreColor: Boolean) =
      a.text == b.text && a.size.toRawBits() == b.size.toRawBits() && (ignoreColor || a.color == b.color) && a.weight == b.weight &&
        a.italic == b.italic && a.family == b.family && a.letterSpacing.toRawBits() == b.letterSpacing.toRawBits() &&
        a.lineHeight.toRawBits() == b.lineHeight.toRawBits() && a.flags == b.flags && a.transform == b.transform &&
        a.background == b.background && a.opacity.toRawBits() == b.opacity.toRawBits() &&
        a.shadowDx.toRawBits() == b.shadowDx.toRawBits() && a.shadowDy.toRawBits() == b.shadowDy.toRawBits() &&
        a.shadowRadius.toRawBits() == b.shadowRadius.toRawBits() && a.shadowColor == b.shadowColor && a.variant == b.variant

    companion object {
      private val localProbe = ThreadLocal.withInitial { LayoutKey() }
      fun threadProbe(): LayoutKey = localProbe.get()!!
    }
  }

  private fun buildUncached(spec: TextSpec, frags: List<Fragment>, width: Int, height: Int, density: Float): BuiltText {

    // A text that can end in an ellipsis has its font from a span, as React Native's has, and the view's paint under it; one that can't keeps its font in the paint.
    val bare = TextPaintRules.fontInPaint(frags.size, frags[0].plain, spec.fit, spec.maxLines)
    val paint = if (bare) basePaint(frags[0]) else viewPaint(frags[0])
    val text: CharSequence
    var spans: ArrayList<FragmentSpan>? = null
    if (bare) {
      val only = frags[0]
      val s = transformed(only.text, only.transform)
      text = if (only.lineHeight > 0f) android.text.SpannableString(s).also {
        it.setSpan(LineHeight(only.lineHeight), 0, it.length, Spannable.SPAN_INCLUSIVE_INCLUSIVE)
      } else s
    } else {
      val sb = SpannableStringBuilder()
      spans = ArrayList(frags.size)
      for (fragIndex in frags.indices) {
        val fr = frags[fragIndex]
        val start = sb.length
        sb.append(transformed(fr.text, fr.transform))
        val end = sb.length
        if (end <= start) continue
        // Exclusive-exclusive prevents subsequent `sb.append()` fragments from stretching earlier spans
        // (e.g. a link's underline/color span) across the remainder of the paragraph.
        val flags = Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
        val span = FragmentSpan(fr, fragIndex)
        spans.add(span)
        sb.setSpan(span, start, end, flags)
        if (fr.lineHeight > 0f) sb.setSpan(LineHeight(fr.lineHeight), start, end, flags)
      }
      text = sb
    }

    if (spec.fit && spans != null && text is Spannable) adjustToFit(text, spans, paint, width, height, spec, density)
    val layout = staticLayout(text, paint, width, spec, true)
    return BuiltText(layout, verticalOffset(layout, spec, height), 0f, spans?.toTypedArray())
  }
}
