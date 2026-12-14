import {
  createApns,
  createFcm
} from "./chunk-BIZYUYN2.js";
import {
  failure
} from "./chunk-W4VUWICT.js";

// src/push/server.ts
import { inspect } from "node:util";
var DEFAULT_TIMEOUT = 3e4;
var MAX_TIMEOUT = 2147483647;
var show = (value) => inspect(value, { depth: 0 });
function checkText(name, value) {
  if (value !== void 0 && typeof value !== "string") throw new TypeError(`${name} must be a string, not ${show(value)}.`);
}
function checkName(name, value) {
  if (typeof value !== "string" || value === "") throw new TypeError(`${name} must be a non-empty string, not ${show(value)}.`);
}
function checkToken(token) {
  if (typeof token !== "object" || token === null) throw new TypeError(`A push token is the { provider, token, app } the device saved, not ${show(token)}.`);
  if (token.provider !== "fcm" && token.provider !== "apns") throw new TypeError(`The token's \`provider\` must be "fcm" or "apns", not ${show(token.provider)}.`);
  checkName("The token's `token`", token.token);
  checkName("The token's `app`", token.app);
  if (token.environment !== void 0 && token.environment !== "development" && token.environment !== "production") {
    throw new TypeError(`The token's \`environment\` must be "development" or "production", not ${show(token.environment)}.`);
  }
}
function checkMessage(message) {
  if (typeof message !== "object" || message === null) throw new TypeError(`A message is an object such as { title, body, url }, not ${show(message)}.`);
  checkText("`title`", message.title);
  checkText("`body`", message.body);
  checkText("`url`", message.url);
  if (message.collapseKey !== void 0) checkName("`collapseKey`", message.collapseKey);
  if (message.channel !== void 0) checkName("`channel`", message.channel);
  if (message.silent !== void 0 && typeof message.silent !== "boolean") throw new TypeError(`\`silent\` must be a boolean, not ${show(message.silent)}.`);
  if (message.badge !== void 0 && (!Number.isInteger(message.badge) || message.badge < 0)) throw new TypeError(`\`badge\` must be a whole number of 0 or more, not ${show(message.badge)}.`);
  if (message.sound !== void 0 && message.sound !== null && message.sound !== "default") throw new TypeError(`\`sound\` must be "default" or null, not ${show(message.sound)}.`);
  if (message.priority !== void 0 && message.priority !== "high" && message.priority !== "normal") throw new TypeError(`\`priority\` must be "high" or "normal", not ${show(message.priority)}.`);
  if (message.ttl !== void 0 && (!Number.isInteger(message.ttl) || message.ttl < 0)) throw new TypeError(`\`ttl\` must be a whole number of seconds, 0 or more, not ${show(message.ttl)}.`);
  if (message.data !== void 0) {
    if (typeof message.data !== "object" || message.data === null || Array.isArray(message.data)) throw new TypeError(`\`data\` must be an object of strings, not ${show(message.data)}.`);
    for (const [key, value] of Object.entries(message.data)) {
      if (typeof value !== "string") throw new TypeError(`\`data.${key}\` must be a string (both providers carry strings only), not ${show(value)}.`);
    }
    if (message.url !== void 0 && Object.hasOwn(message.data, "url")) throw new TypeError("`url` is carried as the data key `url`: pass the link as `url`, not also in `data`.");
  }
  if (message.silent) {
    for (const name of ["title", "body", "badge", "sound", "channel"]) {
      if (message[name] !== void 0 && message[name] !== null) throw new TypeError(`A \`silent\` message shows nothing, so it has no \`${name}\`.`);
    }
  } else if (!message.title && !message.body) {
    throw new TypeError("A notification needs a `title` or a `body`; a message for the app's background hook is `silent: true`.");
  }
}
function createPush(options = {}) {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT) throw new TypeError(`\`timeout\` must be a number of milliseconds above 0 and at most ${MAX_TIMEOUT}, not ${show(timeout)}.`);
  const fcm = createFcm(options.fcm, timeout);
  const apns = createApns(options.apns, timeout);
  let closed = false;
  const pending = /* @__PURE__ */ new Set();
  return {
    async send(token, message) {
      checkToken(token);
      checkMessage(message);
      const sender = token.provider === "fcm" ? fcm : apns;
      if (sender === void 0) {
        throw new TypeError(token.provider === "fcm" ? "A send to an FCM token needs `fcm: { serviceAccount }` in createPush's options." : "A send to an APNs token needs `apns: { key, keyId, teamId }` in createPush's options.");
      }
      if (closed) return failure("unavailable", "The sender was closed.");
      const work = deliver(sender, token, message);
      const settled = work.then(
        () => void 0,
        () => void 0
      );
      pending.add(settled);
      void settled.then(() => pending.delete(settled));
      return work;
    },
    async close() {
      closed = true;
      await Promise.all(pending);
      await apns?.close();
    }
  };
}
async function deliver(sender, token, message) {
  try {
    return await sender.send(token, message);
  } catch (error) {
    if (error instanceof TypeError) throw error;
    return failure("error", error instanceof Error ? error.message : String(error));
  }
}

export {
  createPush
};
