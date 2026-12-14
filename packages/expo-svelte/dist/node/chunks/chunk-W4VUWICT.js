// src/push/common.ts
function failure(reason, detail, status, retryAfter) {
  return { ok: false, reason, ...status !== void 0 ? { status } : {}, ...retryAfter !== void 0 ? { retryAfter } : {}, detail };
}
function retryAfterOf(value) {
  const header = (Array.isArray(value) ? value[0] : value)?.trim();
  if (header === void 0 || header === "") return void 0;
  if (/^\d+$/.test(header)) return Number(header) * 1e3;
  const date = Date.parse(header);
  return Number.isNaN(date) ? void 0 : Math.max(0, date - Date.now());
}
function describeNetworkError(error) {
  if (!(error instanceof Error)) return withoutSecrets(String(error));
  const cause = error.cause instanceof Error ? error.cause.message : void 0;
  return withoutSecrets(cause === void 0 || cause === error.message ? error.message : `${error.message} (${cause})`);
}
function hostOf(url) {
  try {
    return new URL(url).host || "the endpoint";
  } catch {
    return "the endpoint";
  }
}
var withoutSecrets = (text) => text.replace(/\b([a-z][a-z\d+.-]*:\/\/)[^\s"'<>]+/gi, (url, scheme) => `${scheme}${hostOf(url)}`);
function parseJson(text) {
  if (text === "") return void 0;
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function httpUrl(value, name) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new TypeError(`${name} must be an http or https URL, not ${JSON.stringify(value)}.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError(`${name} must be an http or https URL, not ${JSON.stringify(value)}.`);
  return url.href.replace(/\/+$/, "");
}

export {
  failure,
  retryAfterOf,
  describeNetworkError,
  hostOf,
  parseJson,
  isRecord,
  httpUrl
};
