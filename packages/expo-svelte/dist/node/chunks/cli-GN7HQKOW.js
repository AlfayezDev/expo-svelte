import {
  readApns,
  readFcm,
  variables
} from "./chunk-4R4GQGEO.js";
import {
  createPush
} from "./chunk-VK6CEE6L.js";
import "./chunk-BIZYUYN2.js";
import "./chunk-W4VUWICT.js";

// src/push/cli.ts
import { resolve } from "node:path";
var SEND_USAGE = `Usage: expo-svelte push send --token <token> [options]

Sends one message to one device with the credentials of the server's environment (the variables \`expo-svelte doctor --server\` checks), and prints what the provider
answered. Exits 0 when the message was accepted, 1 when it was not, and 2 when nothing was sent because an argument or the environment is not usable.

Which device:
  --token <token>        the device's token: the JSON of the PushToken exactly as \`push.subscribe\`'s save received it
                         ({"provider":"fcm","token":"…","app":"io.example.app"}), or a raw token string, with the three options below
  --provider fcm|apns    a raw token's provider
  --app <id>             a raw token's app: the Android package or the iOS bundle id (the APNs topic)
  --environment <env>    an APNs raw token's environment: development or production (which APNs host it is sent to)

The message (a notification needs a title or a body; a silent one neither):
  --title <text>         the notification's title
  --body <text>          the notification's text
  --url <link>           the link a tap opens: a path of the app (/orders/42) or a full link
  --data key=value       a data entry (repeat it for more); strings only
  --silent               a data message: nothing is shown, the app's background hook gets it
  --badge <n>            iOS: the badge number
  --sound default|none   default: the default sound; none: no sound
  --channel <id>         Android: the notification channel's id
  --collapse-key <key>   a newer message with the same key replaces the older one
  --priority high|normal
  --ttl <seconds>        how long the provider keeps the message for a device that is offline

Output:
  --json                 print the result as JSON ({"ok":true,"id":…} or {"ok":false,"reason":…,"detail":…})

Environment (nothing is passed on the command line, so no key lands in a shell history):
  FCM_SERVICE_ACCOUNT    the service account key's JSON, or the path of its file (Android tokens)
  APNS_KEY               the .p8's PEM, or the path of its file; with APNS_KEY_ID and APNS_TEAM_ID (iOS tokens)
  FCM_BASE_URL, FCM_TOKEN_URL, APNS_PRODUCTION_URL, APNS_SANDBOX_URL   replace the provider's endpoints (tests, proxies)
`;
var USAGE = `Usage: expo-svelte push <command>

  send     send one message to one device with the server's credentials; \`push send --help\` lists its options
`;
var VALUE_FLAGS = ["token", "provider", "app", "environment", "title", "body", "url", "data", "badge", "sound", "channel", "collapse-key", "priority", "ttl"];
var REPEATED = /* @__PURE__ */ new Set(["data"]);
var SWITCHES = ["silent", "json", "help"];
var UsageError = class extends Error {
};
function parseFlags(args) {
  const values = /* @__PURE__ */ new Map();
  const switches = /* @__PURE__ */ new Set();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (!arg.startsWith("--")) throw new UsageError(arg.startsWith("-") ? `Unknown option ${arg}` : `Unexpected argument ${arg}`);
    const equals = arg.indexOf("=");
    const name = arg.slice(2, equals < 0 ? void 0 : equals);
    if (SWITCHES.includes(name)) {
      if (equals >= 0) throw new UsageError(`--${name} takes no value`);
      switches.add(name);
      continue;
    }
    if (!VALUE_FLAGS.includes(name)) throw new UsageError(`Unknown option --${name}`);
    let value;
    if (equals >= 0) value = arg.slice(equals + 1);
    else {
      value = args[index + 1];
      if (value === void 0 || value.startsWith("--")) throw new UsageError(`--${name} needs a value`);
      index++;
    }
    const seen = values.get(name) ?? [];
    if (seen.length > 0 && !REPEATED.has(name)) throw new UsageError(`--${name} is given twice`);
    values.set(name, [...seen, value]);
  }
  return { values, switches };
}
function wholeNumber(flags, name) {
  const value = flags.values.get(name)?.[0];
  if (value === void 0) return void 0;
  if (!/^\d+$/.test(value)) throw new UsageError(`--${name} must be a whole number of 0 or more`);
  return Number(value);
}
function choice(flags, name, allowed) {
  const value = flags.values.get(name)?.[0];
  if (value === void 0) return void 0;
  if (!allowed.includes(value)) throw new UsageError(`--${name} must be ${allowed.join(" or ")}`);
  return value;
}
function tokenOf(flags) {
  const given = flags.values.get("token")?.[0];
  if (given === void 0) throw new UsageError("--token is needed: the device's token (the PushToken's JSON, or a raw token with --provider and --app)");
  const provider = choice(flags, "provider", ["fcm", "apns"]);
  const app = flags.values.get("app")?.[0];
  const environment = choice(flags, "environment", ["development", "production"]);
  if (given.trim().startsWith("{")) {
    if (provider !== void 0 || app !== void 0 || environment !== void 0) throw new UsageError("--token is a PushToken's JSON, which has its provider, app and environment: --provider, --app and --environment are for a raw token");
    let parsed;
    try {
      parsed = JSON.parse(given);
    } catch {
      throw new UsageError("--token starts with { but is not valid JSON: pass the PushToken as `push.subscribe`'s save received it");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new UsageError("--token must be a PushToken's JSON object");
    const token = parsed;
    if (token.provider !== "fcm" && token.provider !== "apns") throw new UsageError(`The token's "provider" must be "fcm" or "apns"`);
    if (typeof token.token !== "string" || token.token === "") throw new UsageError(`The token's "token" must be a text that is not empty`);
    if (typeof token.app !== "string" || token.app === "") throw new UsageError(`The token's "app" must be a text that is not empty: the Android package or the iOS bundle id`);
    if (token.environment !== void 0 && token.environment !== "development" && token.environment !== "production") throw new UsageError(`The token's "environment" must be "development" or "production"`);
    return { provider: token.provider, token: token.token, app: token.app, ...token.environment === void 0 ? {} : { environment: token.environment } };
  }
  if (provider === void 0) throw new UsageError("A raw --token needs --provider fcm|apns (or pass the PushToken's JSON)");
  if (app === void 0) throw new UsageError("A raw --token needs --app: the Android package or the iOS bundle id");
  if (provider === "apns" && environment === void 0) throw new UsageError("An APNs --token needs --environment development|production: the token belongs to one APNs, and the other answers BadDeviceToken");
  if (provider === "fcm" && environment !== void 0) throw new UsageError("--environment is for an APNs token");
  return { provider, token: given, app, ...environment === void 0 ? {} : { environment } };
}
function messageOf(flags) {
  const message = {};
  const text = (flag, key) => {
    const value = flags.values.get(flag)?.[0];
    if (value !== void 0) message[key] = value;
  };
  text("title", "title");
  text("body", "body");
  text("url", "url");
  text("channel", "channel");
  const collapseKey = flags.values.get("collapse-key")?.[0];
  if (collapseKey !== void 0) message.collapseKey = collapseKey;
  const data = flags.values.get("data");
  if (data !== void 0) {
    message.data = {};
    for (const entry of data) {
      const equals = entry.indexOf("=");
      if (equals < 1) throw new UsageError("--data takes key=value, with a key");
      const key = entry.slice(0, equals);
      if (Object.hasOwn(message.data, key)) throw new UsageError(`--data ${key} is given twice`);
      message.data[key] = entry.slice(equals + 1);
    }
  }
  if (flags.switches.has("silent")) message.silent = true;
  const badge = wholeNumber(flags, "badge");
  if (badge !== void 0) message.badge = badge;
  const ttl = wholeNumber(flags, "ttl");
  if (ttl !== void 0) message.ttl = ttl;
  const sound = choice(flags, "sound", ["default", "none"]);
  if (sound !== void 0) message.sound = sound === "none" ? null : "default";
  const priority = choice(flags, "priority", ["high", "normal"]);
  if (priority !== void 0) message.priority = priority;
  return message;
}
function optionsFor(token, io) {
  const timeout = io.timeout === void 0 ? {} : { timeout: io.timeout };
  if (token.provider === "fcm") {
    const fcm = readFcm(io.env, io.cwd);
    if (fcm.state === "unset") throw new UsageError(`${variables.fcmServiceAccount} is not set: an FCM token is sent with the service account key (its JSON, or the path of its file)`);
    if (fcm.state === "invalid") throw new UsageError(fcm.problem);
    return { fcm: fcm.options, ...timeout };
  }
  const apns = readApns(io.env, io.cwd);
  if (apns.state === "unset") throw new UsageError(`${variables.apnsKey}, ${variables.apnsKeyId} and ${variables.apnsTeamId} are not set: an APNs token is sent with the .p8 key (its PEM, or the path of its file), its key id and the team id`);
  if (apns.state === "invalid") throw new UsageError(apns.problem);
  return { apns: apns.options, ...timeout };
}
var ADVICE = {
  gone: "the token will never work again (uninstalled, expired, unregistered): delete it",
  "invalid-token": "the provider does not take this token for this app or environment; do not retry it as it is",
  "invalid-message": "the provider refused the message itself; do not retry it as it is",
  "rate-limited": "try again later",
  unavailable: "the provider could not be reached or did not answer: try again later",
  auth: "the server's credentials are wrong or revoked: run `expo-svelte doctor --server`",
  error: "the provider answered something the sender cannot place; the detail is its own text"
};
function report(result, token, json) {
  if (json) return `${JSON.stringify(result, null, 2)}
`;
  if (result.ok) return `sent to ${token.provider} (${token.app}): ${result.id}
`;
  const lines = [`not sent (${token.provider}, ${token.app}): ${result.reason}${result.status === void 0 ? "" : ` (HTTP ${result.status})`}: ${result.detail}`];
  if (result.retryAfter !== void 0) lines.push(`retry after ${result.retryAfter} ms`);
  lines.push(ADVICE[result.reason]);
  return `${lines.join("\n")}
`;
}
async function runPush(root, args, io = {}) {
  const full = { out: process.stdout, err: process.stderr, env: process.env, cwd: resolve(root), ...io };
  const [command, ...rest] = args;
  if (command === "--help" || command === "-h" || command === "help") {
    full.out.write(USAGE);
    return 0;
  }
  if (command === void 0) {
    full.err.write(`Missing command

${USAGE}`);
    return 2;
  }
  if (command !== "send") {
    full.err.write(`Unknown command ${command}

${USAGE}`);
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    full.out.write(SEND_USAGE);
    return 0;
  }
  let token;
  let message;
  let options;
  let json;
  try {
    const flags = parseFlags(rest);
    json = flags.switches.has("json");
    token = tokenOf(flags);
    message = messageOf(flags);
    options = optionsFor(token, full);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    full.err.write(`expo-svelte push send: ${error.message}

Run \`expo-svelte push send --help\` for the options.
`);
    return 2;
  }
  let push;
  try {
    push = createPush(options);
    const result = await push.send(token, message);
    full.out.write(report(result, token, json));
    return result.ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    full.err.write(`expo-svelte push send: ${error.message}
`);
    return 2;
  } finally {
    await push?.close();
  }
}
export {
  runPush
};
