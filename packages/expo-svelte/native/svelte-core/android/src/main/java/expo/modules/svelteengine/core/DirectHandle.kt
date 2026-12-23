package expo.modules.svelteengine.core

/**
 * Exact Kotlin mirror of `native/svelte-core/core/WireConstants.h`.
 * Pure JVM Kotlin with no `android.*` or `com.facebook.react.*` imports.
 */
object DirectHandle {
  // View kinds (matches MountingManager.kt & WireConstants.h)
  const val KIND_SKIP = 0
  const val KIND_VIEW = 1
  const val KIND_TEXT = 2
  const val KIND_SCROLL = 4
  const val KIND_INPUT = 5
  const val KIND_SWITCH = 6
  const val KIND_PROGRESS = 7
  const val KIND_IMAGE = 8
  const val KIND_MODAL = 9
  const val KIND_STACK = 10
  const val KIND_SCREEN = 11
  const val KIND_HEADER = 12
  const val KIND_HEADER_SLOT = 13
  const val KIND_TABS = 14
  const val KIND_TAB = 15
  const val KIND_TAB_ICON = 16
  const val KIND_TOOLBAR = 17
  const val KIND_TOOLBAR_ITEM = 18
  const val KIND_FOREIGN = 19
  const val KIND_LIST = 20
  const val KIND_SWIPE_ROW = 21
  const val KIND_BLUR = 22
  const val KIND_DIRECT_PLUGIN = 23
  const val KIND_CANVAS = 24
  const val MAX_KIND = KIND_CANVAS

  // Outbound mounting opcodes (DirectEngineCore -> MountingManagerCore)
  const val OP_CREATE = 1
  const val OP_DELETE = 2
  const val OP_INSERT = 3
  const val OP_REMOVE = 4
  const val OP_UPDATE_PROPS = 5
  const val OP_UPDATE_LAYOUT = 6
  const val OP_UPDATE_STATE = 7
  const val OP_END = 9
  const val OP_SET_VISIBILITY = 10

  // 2-bit subtree visibility/occlusion FSM states (matches WireConstants.h)
  const val VIS_VISIBLE = 0
  const val VIS_OFFSCREEN = 1
  const val VIS_OCCLUDED = 2
  const val VIS_BACKGROUND = 3

  // Bit-packed 32-bit handle/tag layout in [0x40020000..0x5FFFFFFE]
  const val DIRECT_TAG_PREFIX = 0x40000000
  const val DIRECT_TAG_PREFIX_MASK = 0xE0000000.toInt()
  const val SLOT_SHIFT = 1
  const val SLOT_MASK = 0xFFFF
  const val GEN_LOW_SHIFT = 17
  const val GEN_LOW_MASK = 0xFFF

  const val INITIAL_SLOT_CAPACITY = 256
  const val MAX_SLOTS = 65536
  const val NO_SLOT = -1

  // Slot lifecycle states used by `MountingManagerCore`
  const val STATE_FREE: Byte = 0
  const val STATE_ALLOCATED: Byte = 1
  const val STATE_LIVE: Byte = 2
  const val STATE_EXITING: Byte = 3

  // Auxiliary subsystem bitmask used by `MountingManagerCore`
  const val AUX_NONE: Int = 0
  const val AUX_ANIM: Int = 1 shl 0
  const val AUX_INTERACTIVE: Int = 1 shl 3
  const val AUX_FOREIGN: Int = 1 shl 4
  const val AUX_TOUCH_ACTIVE: Int = 1 shl 5
  const val AUX_DIRTY_TEXT: Int = 1 shl 6

  fun isDirectTag(tag: Int): Boolean =
    (tag and DIRECT_TAG_PREFIX_MASK) == DIRECT_TAG_PREFIX &&
      (tag and 1) == 0 &&
      ((tag ushr GEN_LOW_SHIFT) and GEN_LOW_MASK) != 0

  /** Virtual inline text-span tags (`[0x60000002..0x7FFFFFFC]`, even) used for nested `<Text>` / `<a>` touch & a11y click targets. */
  fun isVirtualSpanTag(tag: Int): Boolean =
    (tag and DIRECT_TAG_PREFIX_MASK) == 0x60000000 &&
      (tag and 1) == 0 &&
      tag != 0x60000000

  fun slotOf(tag: Int): Int = (tag ushr SLOT_SHIFT) and SLOT_MASK
}
