/**
 * A React Native DevTools request id for a download of `uri`, recorded with the caller's stack as its
 * initiator. Returns `undefined` for a source that is not a remote URL, and when network inspection
 * is not installed.
 */
export declare function captureDevToolsRequestId(uri: string | undefined): string | undefined;
