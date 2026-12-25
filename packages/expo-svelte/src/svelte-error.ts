type SvelteDiagnostic = Error & { code?: string; start?: { line: number; column: number } };

/** The place in the developer's file of a place in the code that was compiled. */
export type Locate = (line: number, column: number) => { line: number; column: number } | undefined;

function frameOf(source: string, line: number, column: number): string {
  const lines = source.split("\n").map((text) => text.replace(/\r$/, ""));
  const last = Math.min(lines.length, line + 2);
  const width = String(last).length;
  const frame: string[] = [];
  for (let at = Math.max(1, line - 2); at <= last; at++) {
    const text = lines[at - 1] ?? "";
    frame.push(`${at === line ? ">" : " "} ${String(at).padStart(width)} | ${text}`);
    if (at === line) frame.push(`  ${" ".repeat(width)} | ${text.slice(0, column).replace(/[^\t]/g, " ")}^`);
  }
  return frame.join("\n");
}

/** An error of `svelte/compiler` with the file, the place and the code around it in its text. */
export function formatSvelteError(error: unknown, filename: string, source: string, locate: Locate = (line, column) => ({ line, column })): unknown {
  if (!(error instanceof Error) || error.name !== "CompileError") return error;
  const { start, code } = error as SvelteDiagnostic;
  const at = start ? locate(start.line, start.column) : undefined;
  const header = at ? `${filename}:${at.line}:${at.column + 1}: ${error.message}` : `${filename}: ${error.message}`;
  const frame = at ? frameOf(source, at.line, at.column) : undefined;
  const fullMessage = frame ? `${header}\n${frame}` : header;
  return Object.assign(new Error(fullMessage), {
    name: error.name,
    ...(code === undefined ? {} : { code }),
    ...(at ? { loc: { file: filename, line: at.line, column: at.column }, frame } : {}),
  });
}
