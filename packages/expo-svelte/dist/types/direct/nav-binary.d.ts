/**
 * Binary navigation encoder: writes canonical `NavSpec` IR into `CommandWriter`
 * (`CmdOp.SetNavRecord`), matching `DirectEngineCore::execCommands` and `NavBinaryWire.h`.
 * No URI encoding, string parsing, or Fabric/React imports.
 */
import type { NavSpec } from "../nav-spec.js";
import type { CommandWriter } from "./command-wire.js";
/** Encodes a normalized `NavSpec` into `CmdOp.SetNavRecord` for `DirectEngineCore`. */
export declare function writeNavRecordCommand(w: CommandWriter, tag: number, spec: NavSpec): void;
