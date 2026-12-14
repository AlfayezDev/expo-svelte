import { readFileSync, statSync, utimesSync } from "node:fs";
import { expect } from "bun:test";

/** Waits for `condition`, polling, for at most `ms`: what a test of a file watcher waits with. */
export const until = async (condition: () => boolean, ms = 5_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
};

/**
 * Gives the files a modification time of an hour ago and returns what asserts that nothing wrote them since: a file that is written again gets the current time, so there is
 * nothing to sleep for. Call the returned function after the step that must leave them alone.
 */
export function watchUntouched(files: string[]): () => void {
  const before = files.map((file) => readFileSync(file, "utf8"));
  const hourAgo = new Date(Date.now() - 3_600_000);
  for (const file of files) utimesSync(file, hourAgo, hourAgo);
  const times = files.map((file) => statSync(file).mtimeMs);
  return () => {
    files.forEach((file, index) => {
      expect(readFileSync(file, "utf8"), file).toBe(before[index] as string);
      expect(statSync(file).mtimeMs, `${file} was not written again`).toBe(times[index] as number);
    });
  };
}
