/**
 * Binary Navigation Encoder (`src/direct/nav-binary.ts`) — writes canonical `NavSpec` IR directly
 * into `CommandWriter` (`CmdOp.SetNavRecord`), matching `DirectEngineCore::execCommands` and `NavBinaryWire.h` 1:1.
 *
 * ZERO URI encoding, ZERO string parsing, ZERO Fabric/React imports.
 */

import type { NavSpec, OptColor } from "../nav-spec.ts";
import type { CommandWriter } from "./command-wire.ts";
import { CmdOp, Kind } from "./wire-constants.ts";

function writeOptColor(w: CommandWriter, c: OptColor): void {
  w.putInt(c.set ? 1 : 0);
  w.putInt(c.set ? c.argb : 0);
}

/** Encodes a normalized `NavSpec` into `CmdOp.SetNavRecord` for `DirectEngineCore`. */
export function writeNavRecordCommand(w: CommandWriter, tag: number, spec: NavSpec): void {
  if (spec.kind === Kind.Stack || spec.kind === Kind.TabIcon) {
    // Stack and TabIcon carry no extra prop records beyond their view Kind.
    return;
  }
  w.putInt(CmdOp.SetNavRecord);
  w.putInt(tag);
  w.putInt(spec.kind);

  switch (spec.kind) {
    case Kind.Screen: {
      w.putInt(spec.activityState);
      w.putInt(spec.presentationCode);
      w.putInt(spec.gestureEnabled);
      w.putInt(spec.animationCode);
      w.putInt(spec.nativeBack);
      w.putInt(spec.detentFractions.length);
      for (let i = 0; i < spec.detentFractions.length; i++) {
        w.putFloat(spec.detentFractions[i]!);
      }
      w.putInt(spec.initialDetent);
      w.putInt(spec.grabber);
      w.putInt(spec.dismissible);
      w.putInt(spec.noBackdrop);
      w.putInt(spec.hasSystemBars ? 1 : 0);
      if (spec.hasSystemBars) {
        w.putInt(spec.statusBarStyle);
        w.putInt(spec.statusBarHidden);
        writeOptColor(w, spec.navBarColor);
        w.putInt(spec.navBarStyle);
      }
      break;
    }
    case Kind.Header: {
      w.putInt(spec.flags);
      w.putInt(w.addString(spec.title));
      w.putInt(w.addString(spec.subtitle));
      w.putInt(w.addString(spec.backTitle));
      writeOptColor(w, spec.tintColor);
      writeOptColor(w, spec.bgColor);
      w.putInt(spec.slotMask);
      break;
    }
    case Kind.HeaderSlot: {
      w.putInt(spec.slotCode);
      w.putInt(spec.isSearch ? 1 : 0);
      w.putInt(w.addString(spec.placeholder));
      w.putInt(w.addString(spec.value));
      w.putInt(spec.eventCount);
      break;
    }
    case Kind.Tabs: {
      w.putInt(spec.selectedIndex);
      w.putInt(spec.selectCount);
      writeOptColor(w, spec.tintColor);
      writeOptColor(w, spec.inactiveTintColor);
      writeOptColor(w, spec.bgColor);
      w.putInt(spec.hideLabels);
      break;
    }
    case Kind.Tab: {
      w.putInt(w.addString(spec.key));
      w.putInt(w.addString(spec.title));
      w.putInt(w.addString(spec.icon));
      w.putInt(w.addString(spec.selectedIcon));
      w.putInt(spec.iconIsView);
      const hasBadge = spec.badge !== undefined;
      w.putInt(hasBadge ? 1 : 0);
      w.putInt(hasBadge ? w.addString(spec.badge) : -1);
      w.putInt(spec.disabled);
      break;
    }
    case Kind.Toolbar: {
      w.putInt(spec.flags);
      writeOptColor(w, spec.tintColor);
      writeOptColor(w, spec.bgColor);
      w.putInt(spec.slotMask);
      break;
    }
    case Kind.ToolbarItem: {
      w.putInt(w.addString(spec.key));
      w.putInt(w.addString(spec.title));
      w.putInt(w.addString(spec.icon));
      w.putInt(spec.iconIsView);
      const hasBadge = spec.badge !== undefined;
      w.putInt(hasBadge ? 1 : 0);
      w.putInt(hasBadge ? w.addString(spec.badge) : -1);
      w.putInt(spec.disabled);
      w.putInt(spec.spacer);
      break;
    }
  }
}
