/**
 * Binary Navigation Encoder (`src/direct/nav-binary.ts`) — writes canonical `NavSpec` IR directly
 * into `CommandWriter` (`CmdOp.SetNavRecord`), matching `DirectEngineCore::execCommands` and `NavBinaryWire.h` 1:1.
 *
 * ZERO URI encoding, ZERO string parsing, ZERO Fabric/React imports.
 */
import type { NavSpec } from "../nav-spec.js";
import type { CommandWriter } from "./command-wire.js";
/** Encodes a normalized `NavSpec` into `CmdOp.SetNavRecord` for `DirectEngineCore`. */
export declare function writeNavRecordCommand(w: CommandWriter, tag: number, spec: NavSpec): void;
