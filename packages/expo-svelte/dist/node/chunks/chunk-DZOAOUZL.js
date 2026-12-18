import {
  isRecord
} from "./chunk-W4VUWICT.js";
import {
  optionalPackages,
  vendoredPackage,
  withRequired
} from "./chunk-ZXBTDMG5.js";

// src/libraries.ts
import { createRequire } from "node:module";

// src/push/config.ts
var otherPushLibraries = ["expo-notifications", "@react-native-firebase/messaging"];
var apsEnvironmentEntitlement = "aps-environment";
var remoteNotificationMode = "remote-notification";
var pemKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
var serviceAccountJson = /"type"\s*:\s*"service_account"|"private_key"\s*:/;
var privateKeyName = /^private[_-]?key$/i;
function findPushSecret(value, where) {
  if (typeof value === "string") {
    if (serviceAccountJson.test(value)) return { where, what: "a service account key" };
    if (pemKey.test(value)) return { where, what: "a PEM private key" };
    if (/\.p8$/i.test(value.trim())) return { where, what: "the path of a .p8 file (an APNs key)" };
    return void 0;
  }
  if (typeof value !== "object" || value === null) return void 0;
  for (const [key, item] of Object.entries(value)) {
    const at = Array.isArray(value) ? `${where}[${key}]` : `${where}.${key}`;
    if (privateKeyName.test(key)) return { where: at, what: "a private key" };
    if (key === "type" && item === "service_account") return { where, what: "a service account key" };
    const found = findPushSecret(item, at);
    if (found) return found;
  }
  return void 0;
}
function googleServicesPackages(parsed) {
  const clients = parsed?.client;
  if (!Array.isArray(clients)) return [];
  return clients.flatMap((client) => {
    const name = client?.client_info?.android_client_info?.package_name;
    return typeof name === "string" ? [name] : [];
  });
}
var pushSecretMessage = ({ where, what }) => `${where} is ${what}: a key that can send to every user must never be in the app or its build. Keep it in the server's environment (the FCM service account, the APNs .p8 with its key id and team id) and give the app identifiers only.`;
var Refusal = class extends Error {
};
var refuse = (message) => {
  throw new Refusal(message);
};
function section(value, where, example) {
  if (!isRecord(value)) return refuse(`${where} takes an object: ${example}`);
  return value;
}
function optionalText(value, where) {
  if (value === void 0) return void 0;
  if (typeof value !== "string" || value.trim() === "") return refuse(`${where} must be a text that is not empty.`);
  return value;
}
function readIos(value) {
  const ios = section(value, "capabilities.push.ios", '`ios: { mode: "production" }`');
  if (ios.mode !== "development" && ios.mode !== "production")
    return refuse(
      'capabilities.push.ios.mode must be "development" or "production": it is the aps-environment entitlement, "development" for a build signed for development and "production" for TestFlight and the App Store.'
    );
  return { mode: ios.mode };
}
function readAndroid(value) {
  const android = section(value, "capabilities.push.android", '`android: { googleServicesFile: "./google-services.json" }`');
  const file = android.googleServicesFile;
  if (typeof file !== "string" || file.trim() === "")
    return refuse(
      'capabilities.push.android needs googleServicesFile, the path of the Firebase project\'s google-services.json (Firebase console, Project settings, your Android app): `android: { googleServicesFile: "./google-services.json" }`. Leave `android` out for an app that has no push on Android.'
    );
  const settings = { googleServicesFile: file };
  const icon = optionalText(android.icon, "capabilities.push.android.icon");
  if (icon !== void 0) {
    if (!/\.png$/i.test(icon)) return refuse(`capabilities.push.android.icon ("${icon}") must be a PNG file: the notification's small icon, white on a transparent background.`);
    settings.icon = icon;
  }
  const color = optionalText(android.color, "capabilities.push.android.color");
  if (color !== void 0) {
    if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return refuse(`capabilities.push.android.color ("${color}") must be a hex color such as "#0a7f5a": the notification's accent color.`);
    settings.color = color;
  }
  if (android.channel !== void 0) {
    const channel = section(android.channel, "capabilities.push.android.channel", '`channel: { name: "Updates" }`');
    if (typeof channel.name !== "string" || channel.name.trim() === "")
      return refuse('capabilities.push.android.channel needs a name, as the user will read it in the app\'s notification settings: `channel: { name: "Updates" }`.');
    const id = optionalText(channel.id, "capabilities.push.android.channel.id");
    const description = optionalText(channel.description, "capabilities.push.android.channel.description");
    settings.channel = { ...id === void 0 ? {} : { id }, name: channel.name, ...description === void 0 ? {} : { description } };
  }
  return settings;
}
function checkPushConfig(push) {
  try {
    const platforms = section(push, "capabilities.push", '`push: { android: { googleServicesFile: "./google-services.json" }, ios: { mode: "production" } }`, or `push: false`');
    if (platforms.android === void 0 && platforms.ios === void 0)
      return refuse(
        "capabilities.push names no platform: give `android` (its google-services.json), `ios` (its aps-environment mode) or both, or turn the capability off with `push: false`."
      );
    const config = {};
    if (platforms.android !== void 0) config.android = readAndroid(platforms.android);
    if (platforms.ios !== void 0) config.ios = readIos(platforms.ios);
    return { config };
  } catch (error) {
    if (error instanceof Refusal) return { problem: error.message };
    throw error;
  }
}
var pushIsOn = (push) => push !== void 0 && push !== null && push !== false;

// src/libraries.ts
var LibrariesConfigError = class extends Error {
  name = "LibrariesConfigError";
};
var libraryNames = optionalPackages.map((vendored) => vendored.name);
var enableMessage = (name) => `${name} is not in this app: turn it on with \`libraries: { "${name}": true }\` in the expo-svelte plugin options (app.json or app.config.*), then prebuild and build the app again`;
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function checkLibraries(option) {
  if (option === void 0 || option === null) return { listed: /* @__PURE__ */ new Map(), enabled: [] };
  if (!isObject(option)) throw new LibrariesConfigError('`libraries` takes an object of library names: `libraries: { "react-native-maps": true }`');
  const listed = /* @__PURE__ */ new Map();
  for (const [name, value] of Object.entries(option)) {
    const vendored = vendoredPackage(name);
    if (vendored?.optional === void 0) {
      const always = vendored !== void 0 ? ` ${name} is in every app: there is nothing to turn on.` : "";
      throw new LibrariesConfigError(`\`libraries\` names "${name}", which is not one of the optional libraries expo-svelte carries.${always} The libraries: ${libraryNames.join(", ")}.`);
    }
    if (value === false) continue;
    if (value === true) {
      listed.set(name, void 0);
      continue;
    }
    if (!isObject(value)) throw new LibrariesConfigError(`libraries["${name}"] is \`true\`, \`false\` or the options of ${name}'s config plugin (an object), not ${JSON.stringify(value) ?? String(value)}`);
    if (vendored.optional.plugin === void 0 && Object.keys(value).length > 0) {
      throw new LibrariesConfigError(`libraries["${name}"] has options (${Object.keys(value).join(", ")}), and ${name} has no config plugin to give them to: write \`libraries: { "${name}": true }\``);
    }
    listed.set(name, value);
  }
  const wanted = withRequired(listed.keys());
  return { listed, enabled: libraryNames.filter((name) => wanted.includes(name)) };
}
var PLUGIN_NAMES = /* @__PURE__ */ new Set(["expo-svelte", "expo-svelte/app.plugin", "expo-svelte/app.plugin.js", "expo-svelte/expo"]);
function isLibraryPlugin(entry) {
  if (typeof entry !== "string") return false;
  if (PLUGIN_NAMES.has(entry)) return true;
  const path = entry.replace(/\\/g, "/").replace(/\/$/, "").replace(/\.js$/, "");
  return [...PLUGIN_NAMES].some((name) => path.endsWith(`/node_modules/${name}`));
}
function appPluginOptions(projectRoot, from = import.meta.url) {
  let plugins;
  try {
    const { getConfig } = createRequire(from)("expo/config");
    plugins = getConfig(projectRoot, { skipSDKVersionRequirement: true }).exp.plugins;
  } catch (error) {
    return { unknown: `could not read the app's config: ${error instanceof Error ? error.message : String(error)}`, error };
  }
  const entry = (Array.isArray(plugins) ? plugins : []).find((plugin) => isLibraryPlugin(Array.isArray(plugin) ? plugin[0] : plugin));
  if (entry === void 0) return { unknown: "no entry of the app's `plugins` names expo-svelte" };
  const options = Array.isArray(entry) ? entry[1] : void 0;
  return { options: isObject(options) ? options : void 0 };
}
function pushPlatformsOf(options) {
  const push = isObject(options?.capabilities) ? options.capabilities.push : void 0;
  if (!pushIsOn(push)) return { android: false, ios: false };
  const checked = checkPushConfig(push);
  return "config" in checked ? { android: checked.config.android !== void 0, ios: checked.config.ios !== void 0 } : void 0;
}
function enabledLibraries(options) {
  try {
    return checkLibraries(options?.libraries);
  } catch (error) {
    if (error instanceof LibrariesConfigError) return void 0;
    throw error;
  }
}

export {
  otherPushLibraries,
  apsEnvironmentEntitlement,
  remoteNotificationMode,
  findPushSecret,
  googleServicesPackages,
  pushSecretMessage,
  checkPushConfig,
  pushIsOn,
  LibrariesConfigError,
  libraryNames,
  enableMessage,
  checkLibraries,
  appPluginOptions,
  pushPlatformsOf,
  enabledLibraries
};
