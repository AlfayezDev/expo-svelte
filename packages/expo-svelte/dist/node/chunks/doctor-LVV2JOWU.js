import {
  describeSource,
  readApns,
  readFcm,
  variables
} from "./chunk-4R4GQGEO.js";
import {
  createApns,
  createFcm
} from "./chunk-BIZYUYN2.js";
import {
  LibrariesConfigError,
  appPluginOptions,
  apsEnvironmentEntitlement,
  checkLibraries,
  checkPushConfig,
  findPushSecret,
  googleServicesPackages,
  otherPushLibraries,
  pushIsOn,
  pushSecretMessage,
  remoteNotificationMode
} from "./chunk-GKEXAJPV.js";
import "./chunk-W4VUWICT.js";
import {
  patchFiles,
  patchKey,
  patchSpecs
} from "./chunk-FRJ4FLV6.js";
import {
  collisionMessage,
  declaredVendored,
  vendoredPackages,
  vendoredRoot
} from "./chunk-MWM7LIBP.js";
import {
  requiredSvelte
} from "./chunk-G2WOYHQL.js";
import {
  packageRoot
} from "./chunk-VV3FTVYI.js";

// src/doctor/index.ts
import { spawnSync } from "node:child_process";
import { existsSync as existsSync4, realpathSync as realpathSync3 } from "node:fs";
import { basename as basename2, dirname as dirname3, join as join6, resolve as resolve3 } from "node:path";

// src/doctor/checks.ts
import { existsSync as existsSync3, readFileSync as readFileSync4, realpathSync as realpathSync2 } from "node:fs";
import { join as join5 } from "node:path";

// src/doctor/declared.ts
import { readFileSync as readFileSync2 } from "node:fs";
import { dirname as dirname2, join as join2, resolve as resolve2 } from "node:path";

// src/doctor/resolve.ts
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
function readerFor(directory) {
  return {
    read(path) {
      try {
        return readFileSync(join(directory, path), "utf8");
      } catch {
        return void 0;
      }
    },
    list(path) {
      try {
        return readdirSync(join(directory, path));
      } catch {
        return [];
      }
    }
  };
}
function readJson(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function findPackage(name, from) {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    const candidate = join(basename(directory) === "node_modules" ? directory : join(directory, "node_modules"), name);
    const json = readJson(join(candidate, "package.json"));
    if (json && typeof json.version === "string") return { name, version: json.version, directory: realpathSync(candidate), json };
    if (dirname(directory) === directory) return void 0;
  }
}
function findUp(file, from) {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    if (existsSync(join(directory, file))) return directory;
    if (dirname(directory) === directory) return void 0;
  }
}

// src/doctor/declared.ts
function patchedDependenciesOfYaml(text3) {
  const entries = /* @__PURE__ */ new Map();
  let inside = false;
  for (const line of text3.split(/\r?\n/)) {
    if (/^patchedDependencies:\s*(#.*)?$/.test(line)) {
      inside = true;
      continue;
    }
    if (!inside || /^\s*(#.*)?$/.test(line)) continue;
    if (/^\S/.test(line)) break;
    const entry = /^\s+(?:"([^"]+)"|'([^']+)'|([^\s:#]+))\s*:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))/.exec(line);
    if (entry) entries.set(entry[1] ?? entry[2] ?? entry[3] ?? "", entry[4] ?? entry[5] ?? entry[6] ?? "");
  }
  return entries;
}
function declaredPatches(appRoot) {
  const declared = /* @__PURE__ */ new Map();
  const add = (entries, base, source) => {
    for (const [key, path] of entries) if (!declared.has(key)) declared.set(key, { path, file: resolve2(base, path), source });
  };
  const fromJson = (json) => {
    const pnpm = json?.pnpm;
    const patched = typeof pnpm === "object" && pnpm !== null ? pnpm.patchedDependencies : void 0;
    return typeof patched === "object" && patched !== null ? Object.entries(patched).filter((entry) => typeof entry[1] === "string") : [];
  };
  const workspace = findUp("pnpm-workspace.yaml", appRoot);
  if (workspace) {
    try {
      add(patchedDependenciesOfYaml(readFileSync2(join2(workspace, "pnpm-workspace.yaml"), "utf8")), workspace, "pnpm-workspace.yaml");
    } catch {
    }
  }
  const top = workspace ?? resolve2(appRoot);
  for (let directory = resolve2(appRoot); ; directory = dirname2(directory)) {
    add(fromJson(readJson(join2(directory, "package.json"))), directory, "package.json");
    if (directory === top || dirname2(directory) === directory) break;
  }
  return declared;
}

// src/doctor/integration.ts
import { existsSync as existsSync2, readFileSync as readFileSync3 } from "node:fs";
import { join as join3 } from "node:path";
var VITE_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"];
var APP_CONFIG_FILES = ["app.config.ts", "app.config.js", "app.config.cjs", "app.config.mjs", "app.config.mts", "app.config.cts"];
function withoutJsComments(text3) {
  return text3.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}
var firstExisting = (root, names) => names.find((name) => existsSync2(join3(root, name)));
function viteFinding(appRoot) {
  const file = firstExisting(appRoot, VITE_FILES);
  if (!file) return { state: "no-file" };
  const code = withoutJsComments(readFileSync3(join3(appRoot, file), "utf8"));
  return { state: /\bexpoSvelte\b/.test(code) ? "found" : "unclear", file };
}
var pluginName = (entry) => typeof entry === "string" ? entry : Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : void 0;
function expoPluginFinding(appRoot, library2) {
  const names = [library2, `${library2}/app.plugin`, `${library2}/app.plugin.js`];
  const removed = `${library2}/expo`;
  const json = firstExisting(appRoot, ["app.json"]);
  const code = firstExisting(appRoot, APP_CONFIG_FILES);
  const parsed = json ? readJson(join3(appRoot, json)) : void 0;
  const expo = parsed?.expo ?? parsed;
  const plugins = Array.isArray(expo?.plugins) ? expo.plugins : [];
  const listedInJson = (name) => plugins.some((entry) => pluginName(entry) === name);
  const source = code ? withoutJsComments(readFileSync3(join3(appRoot, code), "utf8")) : "";
  const namedInCode = (name) => ['"', "'", "`"].some((quote) => source.includes(`${quote}${name}${quote}`));
  if (json && listedInJson(removed)) return { state: "removed", file: json, name: removed };
  if (code && namedInCode(removed)) return { state: "removed", file: code, name: removed };
  const listed = json ? names.find(listedInJson) : void 0;
  if (listed) return { state: "found", file: json, name: listed };
  if (code) {
    const named = names.find(namedInCode);
    return named ? { state: "found", file: code, name: named } : { state: "unclear", file: code };
  }
  return json ? { state: "absent", file: json } : { state: "no-file" };
}
var record = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
function appJson(appRoot, library2) {
  const file = firstExisting(appRoot, ["app.json"]);
  const parsed = file ? readJson(join3(appRoot, file)) : void 0;
  if (!file || !parsed) return void 0;
  const expo = record(parsed.expo ?? parsed);
  const names = [library2, `${library2}/app.plugin`, `${library2}/app.plugin.js`];
  const entry = (Array.isArray(expo.plugins) ? expo.plugins : []).find((candidate) => names.includes(pluginName(candidate) ?? ""));
  return { file, expo, plugin: entry === void 0 ? void 0 : record(Array.isArray(entry) ? entry[1] : void 0) };
}
var codeConfig = (appRoot) => firstExisting(appRoot, APP_CONFIG_FILES);

// src/doctor/hunks.ts
function parsePatch(text3) {
  const lines = text3.replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let current;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.startsWith("diff --git ")) {
      current = { path: (/ b\/(.+)$/.exec(line)?.[1] ?? "").trim(), created: false, removed: false, hunks: [] };
      files.push(current);
    } else if (current && line.startsWith("new file mode")) {
      current.created = true;
    } else if (current && line.startsWith("deleted file mode")) {
      current.removed = true;
    } else if (current && line.startsWith("@@")) {
      const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      let before = Number(header?.[1] ?? 1);
      let after = Number(header?.[2] ?? 1);
      const hunk = { before: [], after: [] };
      while ((before > 0 || after > 0) && index + 1 < lines.length) {
        const body = lines[++index] ?? "";
        const mark = body[0] ?? " ";
        if (mark === "\\") continue;
        if (mark === " " || body === "") {
          hunk.before.push(body.slice(1));
          hunk.after.push(body.slice(1));
          before--;
          after--;
        } else if (mark === "+") {
          hunk.after.push(body.slice(1));
          after--;
        } else if (mark === "-") {
          hunk.before.push(body.slice(1));
          before--;
        } else throw new Error(`patch line ${index + 1} is not part of a hunk: ${body}`);
      }
      current.hunks.push(hunk);
    }
  }
  return files;
}
function indexOfBlock(haystack, block) {
  if (block.length === 0) return 0;
  for (let start = haystack.indexOf(block[0] ?? ""); start >= 0 && start + block.length <= haystack.length; start = haystack.indexOf(block[0] ?? "", start + 1)) {
    if (block.every((line, offset) => haystack[start + offset] === line)) return start;
  }
  return -1;
}
function missingFromPackage(patch, installed) {
  const missing = [];
  for (const file of parsePatch(patch)) {
    const text3 = installed.read(file.path);
    if (file.removed) {
      if (text3 !== void 0) missing.push(`${file.path} should be gone`);
      continue;
    }
    if (text3 === void 0) {
      missing.push(`${file.path} is not there`);
      continue;
    }
    const lines = text3.replace(/\r\n/g, "\n").split("\n");
    file.hunks.forEach((hunk, index) => {
      if (indexOfBlock(lines, hunk.after) < 0) missing.push(`${file.path}: hunk ${index + 1} of ${file.hunks.length} of the patch is not in the installed file`);
    });
  }
  return missing;
}

// src/doctor/push.ts
import { join as join4 } from "node:path";
var ANDROID_PUSH_FLAG = "expo.modules.sveltepush.enabled";
var IOS_PUSH_FLAG = "SveltePushEnabled";
var group = "push";
var text = (value) => typeof value === "string" && value !== "" ? value : void 0;
function plistString(plist, key) {
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1];
}
function plistStrings(plist, key) {
  const array = new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(plist)?.[1];
  return array === void 0 ? void 0 : [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1] ?? "");
}
function readConfig(context, library2) {
  const json = appJson(context.appRoot, library2);
  const code = codeConfig(context.appRoot);
  if (!json) return { config: void 0, code };
  const capabilities = record(json.plugin?.capabilities);
  const push = pushIsOn(capabilities.push) ? record(capabilities.push) : void 0;
  const android = record(json.expo.android);
  return { config: { file: json.file, push, value: capabilities.push, androidPackage: text(android.package), googleServicesFile: text(android.googleServicesFile), conclusive: code === void 0 }, code };
}
function otherLibraries(context, dependencies) {
  const found = otherPushLibraries.filter((name) => name in dependencies || findPackage(name, context.appRoot) !== void 0);
  if (found.length === 0) return [{ group, status: "pass", message: `no other push library (${otherPushLibraries.join(", ")}) is installed` }];
  return found.map((name) => ({
    group,
    status: "fail",
    message: `${name} is installed and capabilities.push is on: an app has one push library (Android delivers a message to one FirebaseMessagingService, iOS has one notification center delegate), and the config plugin refuses the build`,
    fix: `pnpm remove ${name}, or turn capabilities.push off and use ${name} for push (the guide's "Push notifications" page sets up each)`
  }));
}
function capabilityCheck(config) {
  if (!config) return [];
  if (config.push) {
    const secret = findPushSecret(config.value, "capabilities.push");
    if (secret) {
      return [{
        group,
        status: "fail",
        message: `${config.file} turns capabilities.push on, and the config plugin refuses it: ${pushSecretMessage(secret)}`,
        fix: "take it out of the config (and out of the repository's history), revoke the key if it was ever committed, and give it to the server's environment (FCM_SERVICE_ACCOUNT, APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID); the app's config holds identifiers only"
      }];
    }
    const checked = checkPushConfig(config.value);
    if ("problem" in checked) {
      const code = config.conclusive ? "" : ", unless the app's config code changes it";
      return [{
        group,
        status: config.conclusive ? "fail" : "unknown",
        message: `${config.file} turns capabilities.push on, and the config plugin refuses it${code}: ${checked.problem}`,
        fix: `change capabilities.push in ${config.file} as the message says (PUSH.md, "The config"), or turn it off with \`push: false\``
      }];
    }
    const platforms = ["android", "ios"].filter((name) => config.push?.[name] !== void 0);
    return [{ group, status: "pass", message: `${config.file} turns capabilities.push on (${platforms.join(", ")})` }];
  }
  return [];
}
function gradleApplicationId(reader) {
  for (const file of ["android/app/build.gradle", "android/app/build.gradle.kts"]) {
    const gradle = reader.read(file);
    const id = gradle === void 0 ? void 0 : /^\s*applicationId\s*=?\s*["']([^"']+)["']/m.exec(gradle)?.[1];
    if (id) return id;
  }
  return void 0;
}
function locateGoogleServices(config, reader) {
  const named = text(record(config?.push?.android).googleServicesFile) ?? config?.googleServicesFile;
  if (named !== void 0) return named.replace(/^\.\//, "");
  const inRoot = reader.list(".").filter((name) => /^google-services.*\.json$/.test(name)).sort((a, b) => a === "google-services.json" ? -1 : b === "google-services.json" ? 1 : a.localeCompare(b));
  if (inRoot[0] !== void 0) return inRoot[0];
  return reader.read("android/app/google-services.json") === void 0 ? void 0 : "android/app/google-services.json";
}
var FIREBASE_FIX = "download google-services.json from the Firebase console (Project settings, your Android app) and save it in the app's directory, then name it in capabilities.push.android.googleServicesFile";
function androidChecks(context, config, code, reader) {
  if (config?.conclusive) {
    if (!config.push) return [];
    if (!config.push.android) return [{ group, status: "skip", message: `${config.file} has no capabilities.push.android: no Google services file to check` }];
  }
  const file = locateGoogleServices(config, reader);
  if (file === void 0) {
    return [{
      group,
      status: "unknown",
      message: `could not find the Google services file: ${code ?? "the app's config"} is code that the doctor does not run, and the app's directory has no google-services*.json`,
      fix: `keep google-services.json in the app's directory, or name it in app.json (capabilities.push.android.googleServicesFile); ${FIREBASE_FIX}`
    }];
  }
  const contents = reader.read(file);
  if (contents === void 0) {
    return [{ group, status: "fail", message: `${file} does not exist (${join4(context.appRoot, file)}), and ${config?.file ?? "the app's config"} names it as the Google services file`, fix: FIREBASE_FIX }];
  }
  const secret = findPushSecret(contents, file);
  if (secret) {
    return [{
      group,
      status: "fail",
      message: `${file} holds ${secret.what}, which is a server secret: a key that can send to every user must never be in the app or its build, and the config plugin refuses it`,
      fix: `delete it from the app (and from the repository's history, and from any build that carried it) and revoke the key in the Google Cloud console (IAM and admin, Service accounts, Keys); create a new one for the server's environment (FCM_SERVICE_ACCOUNT). The app needs the other file, which holds identifiers only: ${FIREBASE_FIX}`
    }];
  }
  let parsed;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return [{ group, status: "fail", message: `${file} is not JSON`, fix: `download google-services.json from the Firebase console again (Project settings, your Android app)` }];
  }
  const project = text(record(record(parsed).project_info).project_id);
  const checks = [{ group, status: "pass", message: `${file} is JSON and holds no server secret${project ? ` (Firebase project ${project})` : ""}` }];
  const clients = googleServicesPackages(parsed);
  const appPackage = config?.androidPackage ?? gradleApplicationId(reader);
  if (appPackage === void 0) {
    checks.push({
      group,
      status: "unknown",
      message: `could not tell the app's Android package to look for its client in ${file} (${config ? `${config.file} has no android.package` : "the config is code"}, and android/ has no build.gradle yet)`,
      fix: `set android.package in app.json, or run npx expo prebuild; the file has ${clients.length === 0 ? "no Android client" : clients.map((name) => `"${name}"`).join(", ")}`
    });
  } else if (clients.includes(appPackage)) {
    checks.push({ group, status: "pass", message: `${file} has a client for the app's package "${appPackage}"` });
  } else {
    checks.push({
      group,
      status: "fail",
      message: `${file} has no client for the app's package "${appPackage}" (${clients.length === 0 ? "it has no Android client" : `it has ${clients.map((name) => `"${name}"`).join(", ")}`}): Firebase would not deliver to this app`,
      fix: "add an Android app with that package to the Firebase project and download google-services.json again, or fix android.package"
    });
  }
  return checks;
}
function iosAppDirectory(reader) {
  const entries = reader.list("ios");
  const project = entries.find((name) => name.endsWith(".xcodeproj"));
  if (project !== void 0) return project.slice(0, -".xcodeproj".length);
  const candidates = entries.filter((name) => !/^(Pods|build)$|\.(xcodeproj|xcworkspace)$|^\./.test(name) && reader.read(`ios/${name}/Info.plist`) !== void 0);
  return candidates.length === 1 ? candidates[0] : void 0;
}
function iosChecks(config, reader) {
  if (config?.conclusive) {
    if (!config.push) return [];
    if (!config.push.ios) return [{ group, status: "skip", message: `${config.file} has no capabilities.push.ios: no entitlement or background mode to check` }];
  }
  if (reader.list("ios").length === 0) {
    return [{ group, status: "skip", message: "no ios/ directory yet: the aps-environment entitlement and the remote-notification background mode are written by `expo prebuild`, which has not run" }];
  }
  const directory = iosAppDirectory(reader);
  const fix = "npx expo prebuild --platform ios (with capabilities.push.ios set), so that the entitlement and the background mode are written";
  if (directory === void 0) {
    return [{ group, status: "unknown", message: "could not find the iOS app in ios/ (no <name>.xcodeproj, and not one directory with an Info.plist): the entitlement and the background mode were not checked", fix: "run npx expo prebuild --platform ios" }];
  }
  const checks = [];
  const base = `ios/${directory}`;
  const entitlementsFile = reader.list(base).find((name) => name.endsWith(".entitlements"));
  const entitlements = entitlementsFile === void 0 ? void 0 : reader.read(`${base}/${entitlementsFile}`);
  if (entitlements === void 0) {
    checks.push({ group, status: "fail", message: `${base} has no .entitlements file: the Push Notifications capability (aps-environment) was not written by the last prebuild`, fix });
  } else {
    const environment2 = plistString(entitlements, apsEnvironmentEntitlement);
    const wanted = text(record(config?.push?.ios).mode);
    if (environment2 === void 0) {
      checks.push({ group, status: "fail", message: `${base}/${entitlementsFile} has no ${apsEnvironmentEntitlement}: the app cannot register with APNs`, fix });
    } else if (wanted !== void 0 && wanted !== environment2) {
      checks.push({ group, status: "fail", message: `${base}/${entitlementsFile} has ${apsEnvironmentEntitlement} ${environment2}, and capabilities.push.ios.mode is ${wanted}: the last prebuild is older than the config`, fix });
    } else {
      checks.push({ group, status: "pass", message: `${base}/${entitlementsFile} has ${apsEnvironmentEntitlement} ${environment2}` });
    }
  }
  const infoPlist = reader.read(`${base}/Info.plist`);
  if (infoPlist === void 0) {
    checks.push({ group, status: "unknown", message: `could not read ${base}/Info.plist: the background modes were not checked`, fix: "run npx expo prebuild --platform ios" });
  } else if (infoPlist.startsWith("bplist")) {
    checks.push({ group, status: "unknown", message: `${base}/Info.plist is a binary plist: the background modes were not checked` });
  } else if (plistStrings(infoPlist, "UIBackgroundModes")?.includes(remoteNotificationMode)) {
    checks.push({ group, status: "pass", message: `${base}/Info.plist lists ${remoteNotificationMode} in UIBackgroundModes` });
  } else {
    checks.push({ group, status: "fail", message: `${base}/Info.plist does not list ${remoteNotificationMode} in UIBackgroundModes: a silent push would not wake the app`, fix });
  }
  return checks;
}
function prebuiltPush(reader) {
  const manifest = reader.read("android/app/src/main/AndroidManifest.xml");
  const directory = iosAppDirectory(reader);
  const infoPlist = directory === void 0 ? void 0 : reader.read(`ios/${directory}/Info.plist`);
  return {
    android: manifest === void 0 ? void 0 : new RegExp(`android:name="${ANDROID_PUSH_FLAG.replaceAll(".", "\\.")}"\\s+android:value="true"`).test(manifest),
    ios: infoPlist === void 0 ? void 0 : new RegExp(`<key>${IOS_PUSH_FLAG}</key>\\s*<true/>`).test(infoPlist)
  };
}
function prebuildChecks(config, prebuilt) {
  if (!config?.push) return [];
  const checks = [];
  for (const platform of ["android", "ios"]) {
    if (config.push[platform] === void 0 || prebuilt[platform] === void 0) continue;
    const where = platform === "android" ? `android/app/src/main/AndroidManifest.xml (${ANDROID_PUSH_FLAG})` : `ios/…/Info.plist (${IOS_PUSH_FLAG})`;
    checks.push(prebuilt[platform] ? { group, status: "pass", message: `the last prebuild turned push on for ${platform}: ${where}` } : { group, status: "fail", message: `capabilities.push names ${platform}, and the last prebuild did not turn push on there (no ${where}): the prebuild is older than the config`, fix: `npx expo prebuild --platform ${platform}, then build the app again` });
  }
  return checks;
}
function pushChecks(context, library2, appPackage) {
  const dependencies = { ...record(appPackage.dependencies), ...record(appPackage.devDependencies), ...record(appPackage.optionalDependencies) };
  const { config, code } = readConfig(context, library2.name);
  const reader = readerFor(context.appRoot);
  const prebuilt = prebuiltPush(reader);
  const inPlay = config?.push !== void 0 || config?.conclusive !== true && (prebuilt.android === true || prebuilt.ios === true);
  if (!inPlay) return [];
  return [
    ...otherLibraries(context, dependencies),
    ...capabilityCheck(config),
    ...androidChecks(context, config, code, reader),
    ...iosChecks(config, reader),
    ...prebuildChecks(config, prebuilt)
  ];
}

// src/doctor/requirements.ts
var requirements = {
  node: {
    repository: ">=25.0.0",
    app: "^22.17.0 || ^24.3.0 || >=26.0.0"
  },
  pnpm: ">=12.3.4"
};
var nodeAdvice = {
  repository: "install Node 25.0.0 or newer (the repository pins 25.0.0) and put it on the PATH",
  app: "install Node 24 LTS (24.3 or newer; Node 22.17 or newer and Node 26 or newer work too) and put it on the PATH. Node 25 is not supported: React Native 0.88 and its tools exclude it, and pnpm stops with ERR_PNPM_UNSUPPORTED_ENGINE (docs/60-appendix/20-troubleshooting.md)"
};

// src/doctor/semver.ts
var VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
function parseVersion(text3) {
  const match = VERSION.exec(text3.trim());
  if (!match) return void 0;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ? match[4].split(".") : [] };
}
function compareIdentifiers(a, b) {
  const numericA = /^\d+$/.test(a);
  const numericB = /^\d+$/.test(b);
  if (numericA && numericB) return Math.sign(Number(a) - Number(b));
  if (numericA) return -1;
  if (numericB) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}
function compareVersions(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return Math.sign(a[key] - b[key]);
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) return Math.sign(b.prerelease.length - a.prerelease.length);
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    if (left === void 0) return -1;
    if (right === void 0) return 1;
    const order = compareIdentifiers(left, right);
    if (order !== 0) return order;
  }
  return 0;
}
var PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
function comparatorsOf(token) {
  const operator = /^(\^|~|>=|<=|>|<|=)?\s*(.*)$/.exec(token);
  const match = PARTIAL.exec(operator?.[2] ?? "");
  if (!match) return void 0;
  const wildcard = (part) => part === void 0 || /^[xX*]$/.test(part);
  const [, major, minor, patch, prerelease] = match;
  const make = (a, b, c, pre = "") => ({ major: a, minor: b, patch: c, prerelease: pre ? pre.split(".") : [] });
  const lowest = make(wildcard(major) ? 0 : Number(major), wildcard(minor) ? 0 : Number(minor), wildcard(patch) ? 0 : Number(patch), prerelease);
  const lowestOfNext = () => {
    if (wildcard(major)) return void 0;
    if (wildcard(minor)) return make(Number(major) + 1, 0, 0, "0");
    if (wildcard(patch)) return make(Number(major), Number(minor) + 1, 0, "0");
    return void 0;
  };
  const op = operator?.[1] ?? "";
  const partial = wildcard(major) || wildcard(minor) || wildcard(patch);
  if (op === "^") {
    const upper = lowest.major > 0 || wildcard(minor) ? make(lowest.major + 1, 0, 0, "0") : lowest.minor > 0 || wildcard(patch) ? make(0, lowest.minor + 1, 0, "0") : make(0, 0, lowest.patch + 1, "0");
    return [{ operator: ">=", version: lowest }, { operator: "<", version: upper }];
  }
  if (op === "~") {
    const upper = wildcard(minor) ? make(lowest.major + 1, 0, 0, "0") : make(lowest.major, lowest.minor + 1, 0, "0");
    return [{ operator: ">=", version: lowest }, { operator: "<", version: upper }];
  }
  if (op === "" || op === "=") {
    if (!partial) return [{ operator: "=", version: lowest }];
    const upper = lowestOfNext();
    return upper ? [{ operator: ">=", version: lowest }, { operator: "<", version: upper }] : [];
  }
  if (partial) {
    if (op === ">") return [{ operator: ">=", version: lowestOfNext() ?? lowest }];
    if (op === "<=") return lowestOfNext() ? [{ operator: "<", version: lowestOfNext() }] : [];
  }
  return [{ operator: op, version: lowest }];
}
function holds(version, { operator, version: bound }) {
  const order = compareVersions(version, bound);
  return operator === "=" ? order === 0 : operator === ">=" ? order >= 0 : operator === ">" ? order > 0 : operator === "<=" ? order <= 0 : order < 0;
}
function satisfies(version, range) {
  const installed = parseVersion(version);
  if (!installed) return void 0;
  let readable = false;
  for (const alternative of range.split("||")) {
    const tokens = alternative.trim().replace(/(\^|~|>=|<=|>|<|=)\s+/g, "$1").split(/\s+/).filter(Boolean);
    const sets = tokens.map(comparatorsOf);
    if (tokens.length === 0 || sets.some((set) => set === void 0)) return void 0;
    readable = true;
    const comparators = sets.flat();
    const allowsPrerelease = installed.prerelease.length === 0 || comparators.some(({ version: bound }) => bound.prerelease.length > 0 && bound.major === installed.major && bound.minor === installed.minor && bound.patch === installed.patch);
    if (allowsPrerelease && comparators.every((comparator) => holds(installed, comparator))) return true;
  }
  return readable ? false : void 0;
}

// src/doctor/checks.ts
var text2 = (value) => typeof value === "string" ? value : void 0;
function environment(context) {
  const checks = [];
  const scope = context.repository ? "repository" : "app";
  const range = requirements.node[scope];
  if (context.node === void 0) {
    checks.push({ group: "environment", status: "unknown", message: `could not run node (needs ${range})`, fix: nodeAdvice[scope] });
  } else {
    const ok = satisfies(context.node, range);
    checks.push(ok ? { group: "environment", status: "pass", message: `node ${context.node} (needs ${range})` } : { group: "environment", status: "fail", message: `node ${context.node} does not satisfy ${range}`, fix: nodeAdvice[scope] });
  }
  const pnpm = context.pnpm();
  if (pnpm === void 0) {
    checks.push({ group: "environment", status: "unknown", message: `could not run pnpm (needs ${requirements.pnpm})`, fix: `install pnpm ${requirements.pnpm.slice(2)} or newer (corepack enable pnpm); the patches are applied by pnpm` });
  } else if (satisfies(pnpm, requirements.pnpm)) {
    checks.push({ group: "environment", status: "pass", message: `pnpm ${pnpm} (needs ${requirements.pnpm})` });
  } else {
    checks.push({ group: "environment", status: "fail", message: `pnpm ${pnpm} does not satisfy ${requirements.pnpm}`, fix: `use pnpm ${requirements.pnpm.slice(2)} or newer (corepack use pnpm@${requirements.pnpm.slice(2)})` });
  }
  return checks;
}
function library(context, name, version, appPackage) {
  const dependencies = { ...record(appPackage.dependencies), ...record(appPackage.devDependencies), ...record(appPackage.optionalDependencies) };
  return name in dependencies ? { group: "build integration", status: "pass", message: `${name} ${version} is a dependency of the app` } : { group: "build integration", status: "fail", message: `${name} is not a dependency of the app (${join5(context.appRoot, "package.json")})`, fix: `add it to the app's dependencies (README: "Install in an app"), or run \`pnpm exec expo-svelte init\`` };
}
function svelte(context, peers) {
  const installed = findPackage("svelte", context.appRoot);
  const fix = `install svelte ${requiredSvelte.version} from the registry: \`pnpm exec expo-svelte init\` does it (docs/10-getting-started/20-creating-a-project.md), or by hand, README "Install in an app"`;
  if (!installed) return { group: "svelte", status: "fail", message: "svelte is not installed", fix };
  const entry = record(installed.json.exports)["./renderer"];
  const target = text2(entry) ?? text2(record(entry).default);
  const exported = target !== void 0 && existsSync3(join5(installed.directory, target));
  const compiler = ["src/compiler/validate-options.js", "compiler/index.js"].some((file) => {
    try {
      return readFileSync4(join5(installed.directory, file), "utf8").includes("customRenderer");
    } catch {
      return false;
    }
  });
  if (!exported || !compiler) {
    return {
      group: "svelte",
      status: "fail",
      message: `svelte ${installed.version} has no custom renderers: ${!exported ? "it has no ./renderer export" : "its compiler has no customRenderer option"} (${installed.directory})`,
      fix
    };
  }
  const range = text2(peers.svelte);
  if (range !== void 0 && satisfies(installed.version, range) === false) {
    return { group: "svelte", status: "fail", message: `svelte ${installed.version} has ./renderer but does not satisfy ${range}`, fix };
  }
  return { group: "svelte", status: "pass", message: `svelte ${installed.version} has the ./renderer export and the customRenderer compiler option` };
}
function peerDependencies(context, peers, optional) {
  const checks = [];
  const absent = [];
  for (const [name, wanted] of Object.entries(peers).sort(([a], [b]) => a.localeCompare(b))) {
    const range = text2(wanted);
    if (range === void 0 || name === "svelte") continue;
    const installed = findPackage(name, context.appRoot);
    if (!installed) {
      if (optional.has(name)) absent.push(name);
      else checks.push({ group: "peer dependencies", status: "fail", message: `${name} is not installed (needs ${range})`, fix: `pnpm add ${name}@${range}` });
      continue;
    }
    const ok = satisfies(installed.version, range);
    if (ok === true) checks.push({ group: "peer dependencies", status: "pass", message: `${name} ${installed.version} satisfies ${range}` });
    else if (ok === false) checks.push({ group: "peer dependencies", status: "fail", message: `${name} ${installed.version} does not satisfy ${range}`, fix: `pnpm add ${name}@${range}` });
    else checks.push({ group: "peer dependencies", status: "unknown", message: `${name} ${installed.version}: could not compare it with ${range}` });
  }
  if (absent.length > 0) checks.push({ group: "peer dependencies", status: "skip", message: `optional peer dependencies not installed, nothing to check: ${absent.join(", ")}` });
  return checks;
}
var EXPO_RUNTIME_FILES = ["src/winter/index.ts", "src/winter/runtime.native.ts"];
function expoRuntime(context) {
  const expo = findPackage("expo", context.appRoot);
  if (!expo) return [];
  const missing = EXPO_RUNTIME_FILES.filter((file) => !existsSync3(join5(expo.directory, file)));
  if (missing.length === 0) return [{ group: "peer dependencies", status: "pass", message: `expo ${expo.version} has src/winter, the runtime (URL, fetch, TextDecoder) that the library's polyfills import` }];
  return [{
    group: "peer dependencies",
    status: "fail",
    message: `expo ${expo.version} has no ${missing.join(", ")} (${expo.directory}): the library's polyfills import expo/src/winter for the standard URL, and the router starts blank without it`,
    fix: `npx expo install expo (the version this library was exercised on is in its peerDependencies)`
  }];
}
function vendored(context, libraryName) {
  const declared = new Set(declaredVendored(context.appRoot));
  const checks = [];
  const optionalCopies = [];
  for (const { name, version, optional } of vendoredPackages) {
    const directory = vendoredRoot(name, context.packageRoot);
    const copy = readJson(join5(directory, "package.json"));
    if (copy === void 0 || copy.version !== version) {
      checks.push({
        group: "vendored packages",
        status: "fail",
        message: copy === void 0 ? `${libraryName} has no copy of ${name} (${directory}): the installed library is incomplete` : `${directory} is ${name} ${String(copy.version)}, the library pins ${version}`,
        fix: `install ${libraryName} again (a package manager that dropped the library's vendor/ folder, or a stale cache, leaves it incomplete)`
      });
    } else if (declared.has(name)) {
      checks.push({ group: "vendored packages", status: "fail", message: `${name} is a dependency of the app (${join5(context.appRoot, "package.json")}): ${collisionMessage([name], libraryName)}`, fix: `pnpm remove ${name}, then npx expo prebuild` });
    } else if (optional === void 0) {
      checks.push({ group: "vendored packages", status: "pass", message: `${name} ${version} comes with ${libraryName} (vendor/${name}); the app does not list it` });
    } else optionalCopies.push(name);
  }
  if (optionalCopies.length > 0) checks.push({ group: "vendored packages", status: "pass", message: `the ${optionalCopies.length} optional libraries come with ${libraryName} (vendor/), at the versions it pins; the app lists none of them` });
  checks.push(libraries(context, libraryName));
  return checks;
}
function libraries(context, libraryName) {
  const group3 = "vendored packages";
  const fix = `fix \`libraries\` in the ${libraryName} plugin's options (app.json or app.config.*), then prebuild again`;
  const read = appPluginOptions(context.appRoot, join5(context.appRoot, "package.json"));
  if ("error" in read && read.error instanceof Error && read.error.name === "LibrariesConfigError") {
    return { group: group3, status: "fail", message: read.error.message, fix };
  }
  if ("unknown" in read) return { group: group3, status: "skip", message: `${read.unknown}, so the optional libraries it turns on were not checked (\`npx expo config\` shows the config)` };
  try {
    const { enabled, listed } = checkLibraries(read.options?.libraries);
    if (enabled.length === 0) return { group: group3, status: "pass", message: "no optional library is turned on (libraries): none of their native code is in the app" };
    const implied = enabled.filter((name) => !listed.has(name));
    return { group: group3, status: "pass", message: `libraries turned on: ${enabled.join(", ")}${implied.length > 0 ? ` (${implied.join(", ")}: needed by another)` : ""}; the others are not linked, and the bundler stubs them` };
  } catch (error) {
    if (!(error instanceof LibrariesConfigError)) throw error;
    return { group: group3, status: "fail", message: error.message, fix };
  }
}
function vendoredPatches(context, libraryName) {
  const checks = [];
  for (const spec of patchSpecs) {
    if (!spec.vendored) continue;
    const directory = vendoredRoot(spec.package, context.packageRoot);
    if (readJson(join5(directory, "package.json")) === void 0) continue;
    const problems = spec.inspect(readerFor(directory), "");
    checks.push(problems.length === 0 ? { group: "vendored packages", status: "pass", message: `${spec.package}: ${spec.does} (in ${libraryName}'s copy)` } : { group: "vendored packages", status: "fail", message: `${spec.package} in ${libraryName}'s copy is not patched: ${spec.does}`, details: problems.slice(0, 4), fix: `install ${libraryName} again: the copy in vendor/${spec.package} is not the one the library was built with` });
  }
  return checks;
}
function patches(context, libraryName, optional) {
  const declared = declaredPatches(context.appRoot);
  const checks = [];
  for (const patch of patchFiles(join5(context.packageRoot, "patches"))) {
    const key = patchKey(patch);
    const spec = patchSpecs.find((candidate) => candidate.package === patch.package);
    if (!spec) continue;
    const parent = spec.via ? findPackage(spec.via, context.appRoot) : void 0;
    const installed = findPackage(patch.package, parent?.directory ?? context.appRoot);
    if (!installed) {
      checks.push(optional.has(patch.package) ? { group: "patches", status: "skip", message: `${key}: ${patch.package} is not installed (optional), nothing to patch` } : { group: "patches", status: "fail", message: `${key}: ${patch.package} is not installed${spec.via && !parent ? ` (${spec.via} is not either)` : ""}`, fix: `pnpm add ${patch.package}@${patch.version}` });
      continue;
    }
    if (installed.version !== patch.version) {
      const fix2 = spec.via ? `pin ${patch.package} for the install: \`overrides:\` with \`${patch.package}: ${patch.version}\` in pnpm-workspace.yaml (${spec.via} asks for it by a range, so a fresh install takes a newer version and pnpm reports ERR_PNPM_UNUSED_PATCH), then pnpm install (README: "Install in an app")` : `pnpm add ${patch.package}@${patch.version}`;
      checks.push({ group: "patches", status: "fail", message: `${patch.package} ${installed.version} is installed, the patch is for exactly ${patch.version}: pnpm would not apply it`, fix: fix2 });
      continue;
    }
    const reader = readerFor(installed.directory);
    const patchText = readFileSync4(patch.path, "utf8");
    const changed = spec.inspect(reader, patchText);
    const differing = changed.length === 0 ? missingFromPackage(patchText, reader) : [];
    if (changed.length === 0 && differing.length === 0) {
      checks.push({ group: "patches", status: "pass", message: `${key} applied: ${spec.does}` });
      continue;
    }
    const entry = declared.get(key);
    const copy = `node_modules/${libraryName}/patches/${patch.file}`;
    const fix = !entry ? `copy ${copy} into your repository (patches/expo-svelte/), declare "${key}: patches/expo-svelte/${patch.file}" under patchedDependencies in pnpm-workspace.yaml, then pnpm install (README: "Apply the patches")` : !existsSync3(entry.file) ? `${entry.source} declares ${key} at ${entry.path}, which does not exist: copy ${copy} there, then pnpm install` : `${entry.source} declares ${key} (${entry.path}); run pnpm install, and if the package is still not patched copy ${copy} over that file (an older copy of the patch does not match this version of the library)`;
    const problems = changed.length > 0 ? changed : differing;
    checks.push({
      group: "patches",
      status: "fail",
      message: changed.length > 0 ? `${key} is not applied: ${spec.does}` : `${key} is patched, but not with this version of the library's patch`,
      details: problems.slice(0, 4).concat(problems.length > 4 ? [`and ${problems.length - 4} more`] : []),
      fix
    });
  }
  return checks;
}
function integration(context, name) {
  const bundler = (vite) => {
    const viteFile = vite.file ?? "";
    if (vite.state === "found") {
      return { group: "build integration", status: "pass", message: `${viteFile} uses expoSvelte (Vite 8 native bundler)` };
    }
    if (vite.state === "unclear") {
      return {
        group: "build integration",
        status: "unknown",
        message: `could not tell: ${viteFile} does not mention expoSvelte (a config that applies it from a file it imports is fine)`,
        fix: `add expoSvelte() from "${name}/vite" to plugins in ${viteFile}`
      };
    }
    return {
      group: "build integration",
      status: "fail",
      message: "no vite.config.ts in the app: add expoSvelte() from expo-svelte/vite",
      fix: `create vite.config.ts exporting plugins: [expoSvelte()] (from "${name}/vite")`
    };
  };
  const plugin = (finding) => {
    const file = finding.file ?? "";
    if (finding.state === "found") return { group: "build integration", status: "pass", message: `${file} lists the ${finding.name ?? name} plugin` };
    if (finding.state === "removed") return { group: "build integration", status: "fail", message: `${file} lists ${finding.name}, a path removed in 0.4.0-rc.7 that no longer resolves: expo prebuild fails on it`, fix: `write "${name}" in plugins in ${file}, in place of "${finding.name}"` };
    if (finding.state === "unclear") return { group: "build integration", status: "unknown", message: `could not tell: ${file} does not name ${name} (a config that builds its plugins in code may add it)`, fix: `plugins: ["${name}"] in the Expo config` };
    if (finding.state === "absent") return { group: "build integration", status: "fail", message: `${file} does not list the ${name} plugin`, fix: `add "${name}" to plugins in ${file}` };
    return { group: "build integration", status: "fail", message: "no app.json or app.config.* in the app", fix: `create an Expo config with plugins: ["${name}"]` };
  };
  return [bundler(viteFinding(context.appRoot)), plugin(expoPluginFinding(context.appRoot, name))];
}
function targetsAndroid(appRoot) {
  const expo = readJson(join5(appRoot, "app.json"))?.expo;
  const platforms = typeof expo === "object" && expo !== null ? expo.platforms : void 0;
  return !Array.isArray(platforms) || platforms.includes("android");
}
function storePath(context, name) {
  let path;
  try {
    path = realpathSync2(context.packageRoot);
  } catch {
    return [];
  }
  if (!path.includes("=")) return [];
  const segments = path.split(/[\\/]/);
  let store = -1;
  for (let at = segments.length - 1; at > 0 && store < 0; at--) if (segments[at] === ".pnpm" && segments[at - 1] === "node_modules") store = at;
  const folder = store < 0 ? void 0 : segments[store + 1];
  if (!targetsAndroid(context.appRoot)) {
    return [{ group: "build integration", status: "skip", message: `${name} is installed at ${path}, a path with an "=" in it, which Android's prefab tool cannot take: not checked, app.json's platforms has no android` }];
  }
  if (folder?.includes("=")) {
    return [{
      group: "build integration",
      status: "fail",
      message: `${name} is installed in pnpm's folder ${folder}, a name with an "=" in it: Android's prefab tool reads the path as an option and the CMake build of ${name}'s native libraries stops with CXX1429 ("no such option")`,
      fix: `set \`virtualStoreDirMaxLength: 60\` in pnpm-workspace.yaml (\`pnpm exec expo-svelte init\` writes it) and install again: pnpm cuts a folder name longer than the limit, or with an uppercase letter, to \`limit - 33\` characters and adds a hash, which at the default of 120 keeps the "=" of \`patch_hash=\` and at 60 does not; pnpm removes node_modules and installs again (\`pnpm install --config.confirmModulesPurge=false\` when there is no terminal to ask)`
    }];
  }
  const marked = segments.filter((segment) => segment.includes("="));
  return [{
    group: "build integration",
    status: "unknown",
    message: `${name} is installed at ${path}, a path with an "=" in it outside pnpm's folder for it (${marked.map((segment) => `"${segment}"`).join(", ")}): Android's prefab tool reads a package path with an "=" as an option and the CMake build of ${name}'s native libraries may stop with CXX1429 ("no such option")`,
    fix: "if the \"=\" is in the project's own path, move the project; if it is in the name of a folder of a virtual store that is not node_modules/.pnpm (pnpm's virtualStoreDir), pnpm's virtualStoreDirMaxLength cuts the name before it (`virtualStoreDirMaxLength: 60`, as `pnpm exec expo-svelte init` writes it)"
  }];
}
function runChecks(context) {
  const own = readJson(join5(context.packageRoot, "package.json")) ?? {};
  const name = text2(own.name) ?? "expo-svelte";
  const appPackage = readJson(join5(context.appRoot, "package.json"));
  if (!appPackage) {
    return [{ group: "environment", status: "fail", message: `${context.appRoot} has no package.json: this is not an app directory`, fix: "run expo-svelte doctor from the app's directory" }];
  }
  const peers = record(own.peerDependencies);
  const optional = new Set(Object.entries(record(own.peerDependenciesMeta)).filter(([, meta]) => record(meta).optional === true).map(([peer]) => peer));
  return [
    ...environment(context),
    svelte(context, peers),
    ...peerDependencies(context, peers, optional),
    ...expoRuntime(context),
    ...vendored(context, name),
    ...vendoredPatches(context, name),
    ...patches(context, name, optional),
    library(context, name, text2(own.version) ?? "?", appPackage),
    ...integration(context, name),
    ...storePath(context, name),
    ...pushChecks(context, { name, version: text2(own.version) ?? "?" }, appPackage)
  ];
}

// src/doctor/server.ts
var group2 = "push server";
var placeholderTopic = "com.example.expo-svelte-doctor";
var impossibleDeviceToken = "0".repeat(64);
function sourceDetails(source) {
  return source.file ? [`read from ${describeSource(source)}`, "createPush takes the file's contents, not its path: the server's own variable must hold the text"] : [`read from ${describeSource(source)}`];
}
function fcmAdvice(detail) {
  const text3 = detail.toLowerCase();
  if (/short-lived|reasonable timeframe|\biat\b|\bexp\b|clock/.test(text3)) {
    return "the assertion's timestamps were refused: this machine's clock is off (compare `date -u` with a time server and fix the clock; Google accepts about five minutes of drift)";
  }
  if (/signature/.test(text3)) {
    return "Google does not accept the key's signature: the key was deleted or disabled (Google Cloud console, IAM and admin, Service accounts, Keys), or the private_key was changed; create a new key and set FCM_SERVICE_ACCOUNT again";
  }
  if (/invalid_client|oauth client|not a valid email|unauthorized_client/.test(text3)) {
    return "Google does not know this client_email as a service account of the key; use the key file of the service account as Google gave it";
  }
  if (/account not found|deleted|disabled/.test(text3)) {
    return "the service account was deleted or disabled (Google Cloud console, IAM and admin, Service accounts); use a key of a service account that exists";
  }
  return "Google refused the key: it was revoked or disabled, or the file was changed; create a new key (Google Cloud console, IAM and admin, Service accounts, Keys) and set FCM_SERVICE_ACCOUNT again";
}
async function fcmChecks(env, cwd, timeout) {
  const name = variables.fcmServiceAccount;
  const credential = readFcm(env, cwd);
  if (credential.state === "unset") return [{ group: group2, status: "skip", message: `${name} is not set: FCM (Android) is not configured here, nothing to check` }];
  if (credential.state === "invalid") return [{ group: group2, status: "fail", message: credential.problem, fix: `set ${name} to the service account key's JSON (or the path of its file): Firebase console, Project settings, Service accounts, Generate new private key (the role "Firebase Cloud Messaging API Admin")` }];
  const checks = [{
    group: group2,
    status: "pass",
    message: `${name} is a service account key for project ${credential.projectId} (${credential.clientEmail}) with a private key that loads as RSA`,
    details: sourceDetails(credential.source)
  }];
  const sender = createFcm(credential.options, timeout);
  if (sender === void 0) return checks;
  const result = await sender.verify();
  if (result.ok) {
    checks.push({ group: group2, status: "pass", message: `${credential.tokenHost} gave an access token for ${credential.clientEmail} (valid ${result.expiresIn} s): Google accepts the key` });
  } else if (result.reason === "auth") {
    checks.push({ group: group2, status: "fail", message: `${credential.tokenHost} refused the key${result.status ? ` (HTTP ${result.status})` : ""}: ${result.detail}`, fix: fcmAdvice(result.detail) });
  } else if (result.reason === "rate-limited") {
    checks.push({ group: group2, status: "unknown", message: `${credential.tokenHost} is rate limiting token requests (${result.detail})`, fix: "try again in a while" });
  } else {
    checks.push({ group: group2, status: "fail", message: `could not get an access token from ${credential.tokenHost}: ${result.detail}`, fix: `the server must reach ${credential.tokenHost} over HTTPS (a firewall or proxy may be in the way); if the failure is the provider's, try again` });
  }
  return checks;
}
function apnsAdvice(reason) {
  if (reason === "ExpiredProviderToken") return "APNs found the provider token expired: it is signed with the current time, so this machine's clock is off; fix the clock";
  if (reason === "InvalidProviderToken") {
    return "APNs does not accept the key with this key id and team id: APNS_KEY_ID must be the id of this very key (the .p8 is named AuthKey_<KEYID>.p8), APNS_TEAM_ID the team's (Apple Developer, Membership), and the key must not be revoked";
  }
  if (reason === "MissingProviderToken") return "APNs received no provider token: this is a fault of the doctor's request; report it";
  return "APNs refused the credentials: check APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID against the key in the Apple Developer account (Certificates, Identifiers and Profiles, Keys), which must have Apple Push Notifications service enabled";
}
async function apnsChecks(env, cwd, timeout, app) {
  const credential = readApns(env, cwd);
  if (credential.state === "unset") return [{ group: group2, status: "skip", message: `${variables.apnsKey} is not set: APNs (iOS) is not configured here, nothing to check` }];
  if (credential.state === "invalid") return [{ group: group2, status: "fail", message: credential.problem, fix: `set ${variables.apnsKey} to the .p8's contents (or the path of the file), ${variables.apnsKeyId} to the key's id and ${variables.apnsTeamId} to the team's id (Apple Developer account, Keys: an APNs key with Apple Push Notifications service enabled)` }];
  const checks = [{
    group: group2,
    status: "pass",
    message: `${variables.apnsKey} loads as a P-256 key; key id ${credential.keyId}, team id ${credential.teamId}`,
    details: sourceDetails(credential.source)
  }];
  const sender = createApns(credential.options, timeout);
  if (sender === void 0) return checks;
  const topic = app ?? placeholderTopic;
  const host = credential.sandboxHost;
  try {
    const result = await sender.send({ provider: "apns", token: impossibleDeviceToken, environment: "development", app: topic }, { title: "expo-svelte doctor", body: "This device token does not exist." });
    if (result.ok) {
      checks.push({ group: group2, status: "pass", message: `${host} accepted a request signed with the key (it answered ok to a device token that cannot exist)` });
    } else if (result.reason === "invalid-token" && (result.detail === "BadDeviceToken" || result.detail === "DeviceTokenNotForTopic")) {
      checks.push({ group: group2, status: "pass", message: `${host} accepted the credentials: it signed in the provider token and then answered ${result.detail} to a device token that cannot exist` });
    } else if (result.reason === "auth") {
      checks.push({ group: group2, status: "fail", message: `${host} refused the credentials (HTTP ${result.status ?? "?"}): ${result.detail}`, fix: apnsAdvice(result.detail) });
    } else if (result.reason === "invalid-message" && /^(BadTopic|TopicDisallowed|MissingTopic)$/.test(result.detail)) {
      checks.push(app === void 0 ? { group: group2, status: "unknown", message: `${host} answered ${result.detail} to the placeholder topic ${topic}: it did not get as far as the device token, so the credentials are not confirmed`, fix: "run again with --app <the app's bundle id>, a topic that the key's team owns" } : { group: group2, status: "fail", message: `${host} answered ${result.detail} for the topic ${topic}: the key's team cannot push to it`, fix: `check that ${topic} is the app's bundle id, and that APNS_TEAM_ID is the team that owns the app` });
    } else if (result.reason === "rate-limited") {
      checks.push({ group: group2, status: "unknown", message: `${host} is rate limiting requests (${result.detail})`, fix: "try again in a while" });
    } else {
      checks.push({ group: group2, status: "fail", message: `could not get an answer to the credentials from ${host}: ${result.detail}${result.status ? ` (HTTP ${result.status})` : ""}`, fix: `the server must reach ${host} over HTTP/2 on port 443 (a firewall or proxy may be in the way); if the failure is Apple's, try again` });
    }
  } finally {
    await sender.close();
  }
  return checks;
}
async function serverChecks(options = {}) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const timeout = options.timeout ?? 15e3;
  const checks = [...await fcmChecks(env, cwd, timeout), ...await apnsChecks(env, cwd, timeout, options.app)];
  if (checks.every((check) => check.status === "skip")) {
    checks.push({
      group: group2,
      status: "fail",
      message: "no push provider is configured in this environment: neither FCM_SERVICE_ACCOUNT nor APNS_KEY is set",
      fix: "set FCM_SERVICE_ACCOUNT (Android) and/or APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID (iOS) in the server's environment, as the sender reads them"
    });
  }
  return checks;
}

// src/doctor/index.ts
var USAGE = `Usage: expo-svelte doctor [--json]
       expo-svelte doctor --server [--app <bundle id>] [--json]

Checks, from the app's directory, that the setup the library needs is complete: Node and pnpm, the custom-renderer Svelte, the peer
dependencies, the patches applied to the installed packages, and the app's Vite and Expo configs; and, when the app has push
(capabilities.push), its push setup: the Google services file, the iOS entitlement and background mode, and a prebuild as new as the config. One
line per check; the exit status is 1 when a required check fails.

  --json          print the checks as JSON instead of text
  --server        check the push server's environment instead of the app: FCM_SERVICE_ACCOUNT (the service account key's JSON, or the path of
                  its file), APNS_KEY (the .p8's PEM, or the path of its file), APNS_KEY_ID and APNS_TEAM_ID must load as the keys they are,
                  and one request each goes to Google's token endpoint and to the APNs sandbox to see that they are accepted. A provider whose
                  variables are unset is skipped. FCM_BASE_URL, FCM_TOKEN_URL, APNS_PRODUCTION_URL and APNS_SANDBOX_URL replace the endpoints.
  --app <id>      with --server: the app's bundle id, the topic of the APNs request (default: a placeholder, which APNs may refuse as a topic)
`;
var WORDS = { pass: "pass", fail: "FAIL", skip: "skip", unknown: "????" };
var COLORS = { pass: "32", fail: "31", skip: "2", unknown: "33" };
function formatReport(checks, { color = false, appRoot = "", title = "expo-svelte doctor" } = {}) {
  const paint = (status) => color ? `\x1B[${COLORS[status]}m${WORDS[status]}\x1B[0m` : WORDS[status];
  const lines = [`${title}${appRoot ? `: ${appRoot}` : ""}`];
  let group3;
  for (const check of checks) {
    if (check.group !== group3) {
      group3 = check.group;
      lines.push("", group3);
    }
    lines.push(`  ${paint(check.status)}  ${check.message}`);
    for (const detail of check.details ?? []) lines.push(`        ${detail}`);
    if (check.fix && (check.status === "fail" || check.status === "unknown")) lines.push(`        fix: ${check.fix}`);
  }
  const count = (status) => checks.filter((check) => check.status === status).length;
  lines.push("", `${count("pass")} passed, ${count("fail")} failed, ${count("unknown")} could not tell, ${count("skip")} skipped`);
  return `${lines.join("\n")}
`;
}
function nodeVersion() {
  if (!process.versions.bun) return process.versions.node;
  const result = spawnSync("node", ["--version"], { encoding: "utf8", timeout: 15e3, shell: process.platform === "win32" });
  const version = result.status === 0 ? result.stdout.trim().replace(/^v/, "") : void 0;
  return version && /^\d+\.\d+\.\d+/.test(version) ? version : void 0;
}
function workspaceRoot(directory) {
  for (let current = directory; ; current = dirname3(current)) {
    if (existsSync4(join6(current, "pnpm-workspace.yaml"))) return current;
    if (dirname3(current) === current) return void 0;
  }
}
function isRepositoryApp(appRoot, packageRoot2) {
  const packages = dirname3(packageRoot2);
  if (basename2(packages) !== "packages") return false;
  try {
    const root = workspaceRoot(realpathSync3(appRoot));
    return root !== void 0 && root === realpathSync3(dirname3(packages));
  } catch {
    return false;
  }
}
function pnpmVersion(directory) {
  const result = spawnSync("pnpm", ["--version"], { cwd: directory, encoding: "utf8", timeout: 6e4, shell: process.platform === "win32" });
  const version = result.status === 0 ? result.stdout.trim().split(/\r?\n/).pop() : void 0;
  return version && /^\d+\.\d+\.\d+/.test(version) ? version : void 0;
}
function parseArguments(args) {
  const parsed = { json: false, server: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg === "--json") parsed.json = true;
    else if (arg === "--server") parsed.server = true;
    else if (arg === "--app" || arg.startsWith("--app=")) {
      const value = arg === "--app" ? args[++index] : arg.slice("--app=".length);
      if (value === void 0 || value === "" || value.startsWith("--")) return { ...parsed, problem: "--app needs the app's bundle id" };
      if (!/^[\x21-\x7e]+$/.test(value)) return { ...parsed, problem: "--app must be the app's bundle id (printable ASCII, no spaces)" };
      parsed.app = value;
    } else return { ...parsed, problem: `Unknown argument ${arg}` };
  }
  if (parsed.app !== void 0 && !parsed.server) return { ...parsed, problem: "--app goes with --server" };
  return parsed;
}
function runDoctor(root, args, out = process.stdout, context = {}, server = {}) {
  if (args.includes("--help") || args.includes("-h")) {
    out.write(USAGE);
    return 0;
  }
  const parsed = parseArguments(args);
  if (parsed.problem !== void 0) {
    out.write(`${parsed.problem}

${USAGE}`);
    return 2;
  }
  const appRoot = resolve3(root);
  const report = (checks, options) => {
    const failed = checks.some((check) => check.status === "fail");
    if (parsed.json) out.write(`${JSON.stringify({ ok: !failed, ...options.appRoot ? { appRoot: options.appRoot } : { server: true }, checks }, null, 2)}
`);
    else out.write(formatReport(checks, { color: out.isTTY === true && !process.env.NO_COLOR, ...options }));
    return failed ? 1 : 0;
  };
  if (parsed.server) {
    return serverChecks({ cwd: appRoot, ...parsed.app === void 0 ? {} : { app: parsed.app }, ...server }).then((checks) => report(checks, { title: "expo-svelte doctor --server" }));
  }
  return report(
    runChecks({
      appRoot,
      packageRoot,
      node: nodeVersion(),
      pnpm: () => pnpmVersion(appRoot),
      repository: isRepositoryApp(appRoot, packageRoot),
      ...context
    }),
    { appRoot }
  );
}
export {
  formatReport,
  isRepositoryApp,
  nodeVersion,
  pnpmVersion,
  runChecks,
  runDoctor
};
