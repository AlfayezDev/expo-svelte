package expo.modules.svelteengine.views

import android.content.Context
import android.view.View
import com.facebook.react.modules.i18nmanager.I18nUtil

/**
 * The app's layout direction: the one `setDirection` chose, else its language's. The configuration has the language's alone, so an app in Arabic on a phone in English
 * turned left to right at the next configuration change (the system's dark mode, the display size).
 */
internal fun isRtlApp(context: Context): Boolean = I18nUtil.instance.isRTL(context)

/**
 * Whether a native chrome view (header, tab bar) lays out and draws right to left: the app's direction, which is the
 * same for every view and known at once.
 *
 * Not `View.getLayoutDirection()`: a view resolves it from its parents when it is measured while attached, and a screen
 * is measured and laid out detached at the end of its batch (`MountingManager.flushScreens`), where every view still
 * answers left to right. A bar laid out then kept its left-to-right order on some launches until something else asked for
 * a layout (the parity suite saw the tab order unmirrored on 2 of 6 launches in Arabic).
 */
internal fun View.isRtlLayout(): Boolean = isRtlApp(context)
