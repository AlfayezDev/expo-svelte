package expo.modules.svelteengine.core

/**
 * Exact Kotlin mirror of `native/svelte-core/core/WireConstants.h`.
 * Pure JVM Kotlin — zero `android.*` and zero `com.facebook.react.*` imports.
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
  const val MAX_KIND = KIND_FOREIGN

  // Outbound mounting opcodes (DirectEngineCore -> MountingManagerCore)
  const val OP_CREATE = 1
  const val OP_DELETE = 2
  const val OP_INSERT = 3
  const val OP_REMOVE = 4
  const val OP_UPDATE_PROPS = 5
  const val OP_UPDATE_LAYOUT = 6
  const val OP_UPDATE_STATE = 7
  const val OP_END = 9

  // Bit-packed 32-bit handle/tag layout in [0x40020000..0x5FFFFFFE]
  const val DIRECT_TAG_PREFIX = 0x40000000
  const val DIRECT_TAG_PREFIX_MASK = 0xE0000000.toInt()
  const val SLOT_SHIFT = 1
  const val SLOT_MASK = 0xFFFF
  const val GEN_LOW_SHIFT = 17
  const val GEN_LOW_MASK = 0xFFF
  const val GEN_LOW_MODULUS = 4095

  const val INITIAL_SLOT_CAPACITY = 256
  const val MAX_SLOTS = 65536
  const val NO_SLOT = -1

  // Explicit 5-state slot lifecycle (mirrors SlotState in WireConstants.h)
  const val STATE_FREE: Byte = 0
  const val STATE_ALLOCATED: Byte = 1
  const val STATE_LIVE: Byte = 2
  const val STATE_EXITING: Byte = 3
  const val STATE_PENDING_RECLAIM: Byte = 4

  // Auxiliary subsystem bitmask (mirrors AuxBit in WireConstants.h)
  const val AUX_NONE: Int = 0
  const val AUX_ANIM: Int = 1 shl 0
  const val AUX_SCROLL_DRIVE: Int = 1 shl 1
  const val AUX_KB_DRIVE: Int = 1 shl 2
  const val AUX_INTERACTIVE: Int = 1 shl 3
  const val AUX_FOREIGN: Int = 1 shl 4
  const val AUX_TOUCH_ACTIVE: Int = 1 shl 5
  const val AUX_DIRTY_TEXT: Int = 1 shl 6
  const val AUX_MODAL_ROOT: Int = 1 shl 7

  fun genLowOf(fullGen: Int): Int = if (fullGen == 0) 0 else (((fullGen - 1) % GEN_LOW_MODULUS) + 1)

  fun packDirectTag(slot: Int, fullGen: Int): Int {
    val gLow = genLowOf(fullGen)
    return DIRECT_TAG_PREFIX or ((gLow and GEN_LOW_MASK) shl GEN_LOW_SHIFT) or ((slot and SLOT_MASK) shl SLOT_SHIFT)
  }

  fun isDirectTag(tag: Int): Boolean =
    (tag and DIRECT_TAG_PREFIX_MASK) == DIRECT_TAG_PREFIX &&
      (tag and 1) == 0 &&
      ((tag ushr GEN_LOW_SHIFT) and GEN_LOW_MASK) != 0

  fun slotOf(tag: Int): Int = (tag ushr SLOT_SHIFT) and SLOT_MASK

  fun genLowOfTag(tag: Int): Int = (tag ushr GEN_LOW_SHIFT) and GEN_LOW_MASK
}
