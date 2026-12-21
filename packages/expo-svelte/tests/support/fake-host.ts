import { type DirectTestHost, type DirectTestHostOptions, directHost } from "./direct-host.ts";

/** Direct Engine test host lifecycle helper installed around each test (or file when `scope: "file"`). */
export function fakeHost(options: DirectTestHostOptions = {}): DirectTestHost {
  return directHost(options);
}
