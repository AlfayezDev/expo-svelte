import {
  compareVersions,
  parseVersion,
  patchFiles,
  patchKey
} from "./chunk-YVZWR7JU.js";
import {
  collisionMessage,
  vendoredNames
} from "./chunk-ZYQV43LG.js";
import {
  requiredSvelte
} from "./chunk-G2WOYHQL.js";
import "./chunk-VV3FTVYI.js";

// src/init-app.ts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
var appDependencies = {
  expo: "59.0.1",
  "expo-constants": "59.0.0",
  react: "19.3.1",
  "react-native": "0.89.0"
};
var alwaysPatched = ["expo-modules-core"];
var plugin = "expo-svelte";
var pluginNames = [plugin, `${plugin}/app.plugin`, `${plugin}/app.plugin.js`];
var removedPluginName = `${plugin}/expo`;
var scripts = { native: "expo-svelte dev", android: "expo-svelte android", ios: "expo-svelte ios", "check-setup": "expo-svelte doctor" };
var gitignore = [".expo-svelte", ".expo", "/android", "/ios"];
var virtualStoreDirMaxLength = 60;
var installArguments = (terminal) => ["install", "--no-frozen-lockfile", ...terminal.stdin && terminal.stdout ? [] : ["--config.confirmModulesPurge=false"]];
var read = (file) => existsSync(file) ? readFileSync(file, "utf8") : void 0;
var plural = (count, word) => `${count} ${word.endsWith("y") ? count === 1 ? word : `${word.slice(0, -1)}ies` : count === 1 ? word : `${word}s`}`;
var quoteOf = (text) => /from\s+"/.test(text) ? '"' : "'";
function indentOf(text) {
  return /^([ \t]+)"/m.exec(text)?.[1] ?? "	";
}
function setEntry(map, name, value) {
  if (name in map) {
    map[name] = value;
    return;
  }
  const keys = Object.keys(map);
  const sorted = keys.every((key, index) => index === 0 || (keys[index - 1] ?? "") <= key);
  const entries = Object.entries({ ...map, [name]: value });
  if (sorted) entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const key of keys) delete map[key];
  for (const [key, entry] of entries) map[key] = entry;
}
function appNames(packageName, options = {}) {
  const bare = (packageName ?? "app").replace(/^@[^/]+\//, "");
  let slug = bare.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app";
  if (!/^[a-z]/.test(slug)) slug = `app-${slug}`;
  const id = slug.replaceAll("-", "");
  const title = options.name ?? (/^[A-Za-z0-9 ._-]+$/.test(bare) ? bare : slug);
  return { title, slug, androidPackage: options.androidPackage ?? `dev.example.${id}`, iosBundleId: options.iosBundleId ?? `dev.example.${id}` };
}
function installedVersion(root, name) {
  const text = read(join(root, "node_modules", name, "package.json"));
  if (text === void 0) return void 0;
  try {
    return JSON.parse(text).version;
  } catch {
    return void 0;
  }
}
var exactVersion = (spec) => spec !== void 0 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec) ? spec : void 0;
function newestKitVersion(kitPatches) {
  const parsed = kitPatches.flatMap((patch) => {
    const version = parseVersion(patch.version);
    return version ? [{ patch, version }] : [];
  });
  return parsed.sort((a, b) => compareVersions(a.version, b.version)).at(-1)?.patch.version;
}
function planPackageJson(root, original, patches, options) {
  const manifest = JSON.parse(original);
  const summary = [];
  const warnings = [];
  const dependencies = { ...manifest.dependencies ?? {} };
  const devDependencies = { ...manifest.devDependencies ?? {} };
  const setDependency = (name, value, preferred) => {
    const list = name in dependencies ? dependencies : name in devDependencies ? devDependencies : preferred === "dependencies" ? dependencies : devDependencies;
    if (list[name] === value) return false;
    setEntry(list, name, value);
    return true;
  };
  const has = (name) => name in dependencies || name in devDependencies;
  const next = { ...manifest };
  if (next.main !== ".expo-svelte/entry.ts") {
    if (next.main === void 0 || options.force) {
      next.main = ".expo-svelte/entry.ts";
      summary.push('"main"');
    } else {
      warnings.push(`package.json: "main" is "${String(next.main)}", and Expo Svelte needs ".expo-svelte/entry.ts" (the generated entry); change it or run again with --force.`);
    }
  }
  const svelteSpec = dependencies.svelte ?? devDependencies.svelte;
  if (svelteSpec !== requiredSvelte.version) {
    setDependency("svelte", requiredSvelte.version, "devDependencies");
    summary.push(`svelte ${requiredSvelte.version} (exact: the version the library compiles with)`);
  }
  const hasKit = has("@sveltejs/kit");
  const kitPatches = patches.filter((patch) => patch.package === "@sveltejs/kit");
  let kitVersion;
  if (hasKit) {
    const installed = installedVersion(root, "@sveltejs/kit");
    const wanted = exactVersion(dependencies["@sveltejs/kit"] ?? devDependencies["@sveltejs/kit"]);
    kitVersion = [installed, wanted].find((version) => version !== void 0 && kitPatches.some((patch) => patch.version === version)) ?? newestKitVersion(kitPatches);
    if (kitVersion !== void 0 && setDependency("@sveltejs/kit", kitVersion, "devDependencies")) summary.push(`@sveltejs/kit ${kitVersion} (exact: the library patches that version)`);
  }
  let changedPeers = 0;
  for (const [name, version] of Object.entries(appDependencies)) if (setDependency(name, version, "dependencies")) changedPeers++;
  if (changedPeers > 0) summary.push(`${plural(changedPeers, "dependency")} (the versions the library was exercised on)`);
  const listed = vendoredNames.filter(has);
  if (listed.length > 0) warnings.push(`package.json: ${collisionMessage(listed)}`);
  const nextScripts = { ...manifest.scripts ?? {} };
  const addedScripts = [];
  for (const [name, command] of Object.entries(scripts)) {
    const current = nextScripts[name];
    if (current === void 0) {
      nextScripts[name] = command;
      addedScripts.push(name);
    } else if (current !== command) {
      warnings.push(`package.json: the script "${name}" is "${current}", not "${command}"; left as it is.`);
    }
  }
  if (addedScripts.length > 0) {
    next.scripts = nextScripts;
    summary.push(`scripts ${addedScripts.join(", ")}`);
  }
  next.dependencies = dependencies;
  if (Object.keys(devDependencies).length > 0 || manifest.devDependencies !== void 0) next.devDependencies = devDependencies;
  const ordered = {};
  for (const key of Object.keys(next)) {
    if (key === "dependencies") continue;
    if (key === "devDependencies") ordered.dependencies = dependencies;
    ordered[key] = next[key];
  }
  if (!("dependencies" in ordered)) ordered.dependencies = dependencies;
  const text = `${JSON.stringify(ordered, null, indentOf(original))}${original.endsWith("\n") ? "\n" : ""}`;
  return { text, summary, warnings, kitVersion, hasKit, changed: text !== original, name: typeof manifest.name === "string" ? manifest.name : void 0 };
}
var keyOf = (key) => key.startsWith("@") || key.includes(":") ? `"${key}"` : key;
function mergeWorkspaceYaml(text, blocks, atMost = {}) {
  const crlf = text.includes("\r\n");
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const changes = [];
  const manual = [];
  if (/^\s*\{/.test(lines.find((line) => line.trim() !== "" && !line.trim().startsWith("#")) ?? "")) {
    for (const [block, wanted] of Object.entries(blocks)) manual.push(`${block}: ${Object.entries(wanted).map(([key, value]) => `${keyOf(key)}: ${value}`).join(", ")}`);
    for (const [key, limit] of Object.entries(atMost)) manual.push(`${key}: ${limit}`);
    return { text, changes, manual };
  }
  let separated = false;
  for (const [block, wanted] of Object.entries(blocks)) {
    const start = lines.findIndex((line) => new RegExp(`^${block}:\\s*(?:#.*)?$`).test(line));
    if (start < 0) {
      if (lines.some((line) => new RegExp(`^${block}:\\s*\\S`).test(line))) {
        manual.push(`${block}: ${Object.entries(wanted).map(([key, value]) => `${keyOf(key)}: ${value}`).join(", ")}`);
        continue;
      }
      if (!separated && lines.length > 0 && lines.at(-1) !== "") lines.push("");
      separated = true;
      lines.push(`${block}:`, ...Object.entries(wanted).map(([key, value]) => `  ${keyOf(key)}: ${value}`));
      changes.push(`${block}: ${Object.keys(wanted).join(", ")}`);
      continue;
    }
    let end = start + 1;
    while (end < lines.length && /^(?:\s+\S.*|\s*)$/.test(lines[end] ?? "")) end++;
    let last = end - 1;
    while (last > start && /^\s*$/.test(lines[last] ?? "")) last--;
    const existing = /* @__PURE__ */ new Map();
    let indent = "  ";
    for (let index = start + 1; index <= last; index++) {
      const entry = /^(\s+)(?:"([^"]+)"|'([^']+)'|([^\s:#]+))\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))?/.exec(lines[index] ?? "");
      if (entry) {
        indent = entry[1] ?? indent;
        existing.set(entry[2] ?? entry[3] ?? entry[4] ?? "", { index, value: entry[5] ?? entry[6] ?? entry[7] });
      }
    }
    const inserted = [];
    for (const [key, value] of Object.entries(wanted)) {
      const at = existing.get(key);
      const line = `${indent}${keyOf(key)}: ${value}`;
      if (at === void 0) {
        inserted.push(line);
        changes.push(`${block}: ${key}`);
      } else if (at.value !== value) {
        lines[at.index] = line;
        changes.push(`${block}: ${key} (was ${at.value ?? "empty"})`);
      }
    }
    lines.splice(last + 1, 0, ...inserted);
  }
  for (const [key, limit] of Object.entries(atMost)) {
    const index = lines.findIndex((line) => new RegExp(`^${key}:`).test(line));
    const written = index < 0 ? void 0 : /^([^:\s]+:\s*)("[^"]*"|'[^']*'|[^\s#]*)(\s*(?:#.*)?)$/.exec(lines[index] ?? "");
    const was = index < 0 ? void 0 : (written?.[2] ?? "").replace(/^["']|["']$/g, "");
    if (was !== void 0 && /^\d+$/.test(was) && Number(was) <= limit) continue;
    if (index >= 0) lines[index] = written ? `${written[1]}${limit}${written[3]}` : `${key}: ${limit}`;
    else {
      if (lines.length > 0 && lines.at(-1) !== "") lines.push("");
      lines.push(`${key}: ${limit}`);
    }
    changes.push(was === void 0 ? key : `${key} (was ${was === "" ? "empty" : was})`);
  }
  const merged = `${lines.join("\n")}
`;
  return { text: crlf ? merged.replaceAll("\n", "\r\n") : merged, changes, manual };
}
function closing(text, open) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  for (let index = open; index < text.length; index++) {
    const char = text[index] ?? "";
    if (char === "/" && text[index + 1] === "/") {
      index = text.indexOf("\n", index);
      if (index < 0) return -1;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index = text.indexOf("*/", index + 2);
      if (index < 0) return -1;
      index++;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      for (index++; index < text.length && text[index] !== char; index++) if (text[index] === "\\") index++;
      continue;
    }
    if (char in pairs) stack.push(pairs[char] ?? "");
    else if (char === ")" || char === "]" || char === "}") {
      if (stack.pop() !== char) return -1;
      if (stack.length === 0) return index;
    }
  }
  return -1;
}
function expoSvelteViteConfig(text) {
  const quote = quoteOf(text);
  const importLine = /import\s*\{\s*sveltekit\s*\}\s*from\s*['"]@sveltejs\/kit\/vite['"];?/;
  const importMatch = importLine.exec(text);
  const callAt = /\bsveltekit\s*\(/.exec(text.replace(importLine, (line) => " ".repeat(line.length)));
  if (!importMatch || !callAt) return void 0;
  const open = callAt.index + callAt[0].length - 1;
  const close = closing(text, open);
  if (close < 0) return void 0;
  const lineStart = text.lastIndexOf("\n", callAt.index) + 1;
  const indent = /^\s*/.exec(text.slice(lineStart, callAt.index))?.[0] ?? "";
  const afterClose = text.slice(close + 1);
  const trailingComma = /^[ \t]*,/.exec(afterClose);
  const restAfterComma = trailingComma ? afterClose.slice(trailingComma[0].length) : afterClose;
  const isMultiline = /^[ \t]*(?:\/\/[^\n]*)?\r?\n/.test(restAfterComma);
  const insertion = isMultiline ? `,
${indent}expoSvelte()` : ", expoSvelte()";
  let edited = trailingComma ? `${text.slice(0, close + 1)}${insertion}${afterClose.slice(trailingComma[0].length)}` : `${text.slice(0, close + 1)}${insertion}${afterClose}`;
  const semi = importMatch[0].endsWith(";") ? ";" : "";
  const importInsert = `import { expoSvelte } from ${quote}expo-svelte/vite${quote}${semi}`;
  if (!/\bexpoSvelte\b/.test(text)) {
    const insertAt = importMatch.index + importMatch[0].length;
    edited = `${edited.slice(0, insertAt)}
${importInsert}${edited.slice(insertAt)}`;
  }
  return edited;
}
var viteInstructions = (file, quote = "'") => [
  `In ${file}: import { expoSvelte } from ${quote}expo-svelte/vite${quote} and add expoSvelte() alongside sveltekit() in plugins:`,
  "",
  "  export default defineConfig({",
  "    plugins: [sveltekit(), expoSvelte()]",
  "  });"
].join("\n");
var minimalNativeViteConfig = `import { expoSvelte } from 'expo-svelte/vite';

export default {
	plugins: [expoSvelte()]
};
`;
var themeModule = `import { colorScheme } from 'expo-svelte';

// The colours of the native screens, in the system's light and dark mode. A template that reads \`theme.colors\` draws again when the
// user switches, because \`colorScheme.current\` is reactive.
const light = {
	background: '#f2f2f7',
	surface: '#ffffff',
	text: '#000000',
	secondaryText: '#6c6c70',
	accent: '#007aff',
	onAccent: '#ffffff'
};
const dark: typeof light = {
	background: '#000000',
	surface: '#1c1c1e',
	text: '#ffffff',
	secondaryText: '#98989f',
	accent: '#0a84ff',
	onAccent: '#ffffff'
};

export const theme = {
	get colors() {
		return colorScheme.current === 'dark' ? dark : light;
	}
};
`;
var layoutRoute = (theme) => `<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Stack } from 'expo-svelte';
	import { theme } from '${theme}';

	let { children }: { children: Snippet } = $props();
</script>

<!--
	The app shell: children is the root navigator, a native stack of the screens under src/routes. The options of <Stack> are the
	defaults of every screen: an opaque background in the system's light or dark mode, so a pushed screen covers the one below it,
	and a status bar that follows the mode.
-->
<Stack statusBar={{ style: 'auto' }} style={{ backgroundColor: theme.colors.background }}>
	{@render children()}
</Stack>
`;
var homeRoute = (title, theme) => `<script lang="ts">
	import { Pressable, Screen, Text, View, useRouter } from 'expo-svelte';
	import { theme } from '${theme}';

	const router = useRouter();
	let taps = $state(0);
</script>

<Screen title=${JSON.stringify(title)} header={{ large: true }}>
	<View style={{ flex: 1, padding: 24, gap: 16, justifyContent: 'center' }}>
		<Text style={{ color: theme.colors.text, fontSize: 28, fontWeight: '700' }}>Expo Svelte</Text>
		<Text style={{ color: theme.colors.secondaryText, fontSize: 16 }}>Tapped {taps} {taps === 1 ? 'time' : 'times'}.</Text>
		<Pressable onPress={() => taps++} accessibilityRole="button" style={{ padding: 14, borderRadius: 12, backgroundColor: theme.colors.accent }}>
			<Text style={{ color: theme.colors.onAccent, fontSize: 16, fontWeight: '600' }}>Tap</Text>
		</Pressable>
		<Pressable onPress={() => router.goto('/details')} accessibilityRole="button" style={{ padding: 14, borderRadius: 12, backgroundColor: theme.colors.surface }}>
			<Text style={{ color: theme.colors.accent, fontSize: 16, fontWeight: '600' }}>Open details</Text>
		</Pressable>
	</View>
</Screen>
`;
var detailsRoute = (theme) => `<script lang="ts">
	import { Pressable, Screen, Text, View, useRouter } from 'expo-svelte';
	import { theme } from '${theme}';

	const router = useRouter();
</script>

<Screen title="Details">
	<View style={{ flex: 1, padding: 24, gap: 16, justifyContent: 'center' }}>
		<Text style={{ color: theme.colors.text, fontSize: 16 }}>A second screen, pushed onto the stack. The header's back button, the edge swipe and Android's back return to the home screen.</Text>
		<Pressable onPress={() => router.back()} accessibilityRole="button" style={{ padding: 14, borderRadius: 12, backgroundColor: theme.colors.surface }}>
			<Text style={{ color: theme.colors.accent, fontSize: 16, fontWeight: '600' }}>Back</Text>
		</Pressable>
	</View>
</Screen>
`;
function starterTheme(root, manifest) {
  const own = read(join(root, "src/lib/theme.ts"));
  const name = own !== void 0 && !own.includes("expo-svelte") ? "native-theme.ts" : "theme.ts";
  const path = `src/lib/${name}`;
  const imports = manifest.imports;
  const mapped = typeof imports === "object" && imports !== null && "#lib/*" in imports;
  return {
    path,
    exists: existsSync(join(root, path)),
    from: (directory) => mapped ? `#lib/${name}` : relative(directory, path).split("\\").join("/")
  };
}
function mobileRoutes(routes) {
  if (!existsSync(routes)) return [];
  return readdirSync(routes, { recursive: true, encoding: "utf8" }).filter((file) => /(^|[\\/])\+(?:mobile|layout\.mobile)\.svelte$/.test(file));
}
function planInit(root, options = {}) {
  const plan = { root, changes: [], warnings: [], problems: [] };
  const packageText = read(join(root, "package.json"));
  if (packageText === void 0) {
    plan.problems.push(`${root} has no package.json: run \`expo-svelte init\` in the directory of your project (after \`npx sv create\`).`);
    return plan;
  }
  if (!existsSync(join(root, "pnpm-lock.yaml")) && !existsSync(join(root, "pnpm-workspace.yaml")) && (existsSync(join(root, "package-lock.json")) || existsSync(join(root, "yarn.lock")) || existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb")))) {
    plan.problems.push("This project uses another package manager than pnpm. The library's patches are pnpm's (`patchedDependencies`): create the project with pnpm (`npx sv create`, then choose pnpm) or move it to pnpm first.");
    return plan;
  }
  let manifestText = packageText;
  const patches = patchFiles();
  let pkg;
  try {
    pkg = planPackageJson(root, manifestText, patches, options);
  } catch (error) {
    plan.problems.push(`package.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return plan;
  }
  manifestText = pkg.text;
  plan.warnings.push(...pkg.warnings);
  plan.changes.push(pkg.changed ? { path: "package.json", action: "edit", summary: pkg.summary.join(", "), text: pkg.text } : { path: "package.json", action: "keep", summary: "has everything" });
  const names = appNames(pkg.name, options);
  const manifest = JSON.parse(manifestText);
  const needed = [];
  for (const patch of patches) {
    if (alwaysPatched.includes(patch.package)) needed.push(patch);
    else if (patch.package === "@sveltejs/kit" && pkg.hasKit && patch.version === pkg.kitVersion) needed.push(patch);
  }
  const workspacePath = join(root, "pnpm-workspace.yaml");
  const workspaceText = read(workspacePath);
  const overrides = {};
  const expoModules = patches.find((patch) => patch.package === "expo-modules-core");
  if (expoModules) overrides["expo-modules-core"] = expoModules.version;
  const reactNative = appDependencies["react-native"];
  if (reactNative !== void 0) overrides["@react-native/metro-config"] = reactNative;
  const patched = Object.fromEntries(needed.map((patch) => [patchKey(patch), `patches/expo-svelte/${patch.file}`]));
  const merged = mergeWorkspaceYaml(workspaceText ?? "", { allowBuilds: { esbuild: "true" }, overrides, patchedDependencies: patched }, { virtualStoreDirMaxLength });
  if (merged.changes.length > 0) plan.changes.push({ path: "pnpm-workspace.yaml", action: workspaceText === void 0 ? "create" : "edit", summary: merged.changes.join("; "), text: merged.text });
  if (merged.manual.length > 0) {
    plan.changes.push({
      path: "pnpm-workspace.yaml",
      action: "manual",
      summary: "a block is written in a style init does not edit",
      instructions: `Add these to pnpm-workspace.yaml:
${merged.manual.map((line) => `  ${line}`).join("\n")}`
    });
  }
  if (merged.changes.length === 0 && merged.manual.length === 0) plan.changes.push({ path: "pnpm-workspace.yaml", action: "keep", summary: "has everything" });
  if (workspaceText !== void 0) {
    for (const key of patchedKeys(workspaceText)) {
      const at = key.lastIndexOf("@");
      const same = needed.find((patch) => patch.package === key.slice(0, at) && patch.version !== key.slice(at + 1));
      if (same) plan.warnings.push(`pnpm-workspace.yaml declares a patch for ${key}, and the library's is for ${same.version}: remove the entry, or pnpm stops with ERR_PNPM_UNUSED_PATCH.`);
    }
  }
  const copied = [];
  const replaced = [];
  for (const patch of needed) {
    const target = join(root, "patches/expo-svelte", patch.file);
    const content = readFileSync(patch.path);
    const current = existsSync(target) ? readFileSync(target) : void 0;
    if (current?.equals(content)) continue;
    plan.changes.push({ path: relative(root, target), action: current === void 0 ? "create" : "edit", summary: current === void 0 ? "the library's patch" : "differs from the installed library's copy: replaced", text: content });
    (current === void 0 ? copied : replaced).push(patch.file);
  }
  if (copied.length === 0 && replaced.length === 0) plan.changes.push({ path: "patches/expo-svelte", action: "keep", summary: `${plural(needed.length, "patch")} up to date` });
  const metroName = ["metro.config.cjs", "metro.config.js", "metro.config.mjs", "metro.config.ts", "metro.config.mts", "metro.config.cts"].find((file) => existsSync(join(root, file)));
  if (metroName !== void 0) {
    plan.changes.push({
      path: metroName,
      action: "manual",
      summary: "legacy Metro config is no longer used",
      instructions: `Delete ${metroName} — Expo Svelte bundles natively with Vite 8 via expoSvelte() in vite.config.ts.`
    });
  }
  planAppJson(root, names, plan);
  const viteName = ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"].find((file) => existsSync(join(root, file)));
  if (viteName !== void 0) {
    const viteText = read(join(root, viteName)) ?? "";
    if (viteText.includes("expoSvelte(")) plan.changes.push({ path: viteName, action: "keep", summary: "uses expoSvelte()" });
    else {
      const edited = expoSvelteViteConfig(viteText);
      if (edited !== void 0 && syntaxOk(edited, viteName)) plan.changes.push({ path: viteName, action: "edit", summary: "add expoSvelte() peer plugin alongside sveltekit()", text: edited });
      else plan.changes.push({ path: viteName, action: "manual", summary: "not in a shape init edits safely", instructions: viteInstructions(viteName, quoteOf(viteText)) });
    }
  } else if (pkg.hasKit) {
    plan.changes.push({ path: "vite.config.ts", action: "manual", summary: "none found", instructions: viteInstructions("vite.config.ts") });
  } else {
    plan.changes.push({ path: "vite.config.ts", action: "create", summary: "plugins: [expoSvelte()]", text: minimalNativeViteConfig });
  }
  const routes = join(root, "src/routes");
  const existing = mobileRoutes(routes);
  const createLayout = !existing.some((file) => file === "+layout.mobile.svelte");
  const createScreens = !existing.some((file) => /\+mobile\.svelte$/.test(file) && !/layout\.mobile/.test(file));
  const theme = starterTheme(root, manifest);
  if ((createLayout || createScreens) && !theme.exists) plan.changes.push({ path: theme.path, action: "create", summary: "light and dark colours for the native screens", text: themeModule });
  if (createLayout) plan.changes.push({ path: "src/routes/+layout.mobile.svelte", action: "create", summary: "the app shell", text: layoutRoute(theme.from("src/routes")) });
  else plan.changes.push({ path: "src/routes/+layout.mobile.svelte", action: "keep", summary: "exists" });
  if (createScreens) {
    plan.changes.push({ path: "src/routes/+mobile.svelte", action: "create", summary: "a home screen", text: homeRoute(names.title, theme.from("src/routes")) });
    plan.changes.push({ path: "src/routes/details/+mobile.svelte", action: "create", summary: "a second screen", text: detailsRoute(theme.from("src/routes/details")) });
  } else plan.changes.push({ path: "src/routes", action: "keep", summary: `${plural(existing.filter((file) => !/layout/.test(file)).length, "native screen")} already` });
  const ignorePath = join(root, ".gitignore");
  const ignoreText = read(ignorePath);
  const lines = new Set((ignoreText ?? "").split(/\r?\n/).map((line) => line.trim().replace(/^\//, "").replace(/\/$/, "")));
  const missing = gitignore.filter((line) => !lines.has(line.replace(/^\//, "")));
  if (missing.length > 0) {
    const base = ignoreText ?? "";
    plan.changes.push({ path: ".gitignore", action: ignoreText === void 0 ? "create" : "edit", summary: missing.join(", "), text: `${base}${base === "" || base.endsWith("\n") ? "" : "\n"}${base === "" ? "" : "\n"}# Expo Svelte
${missing.join("\n")}
` });
  } else plan.changes.push({ path: ".gitignore", action: "keep", summary: "has the generated folders" });
  return plan;
}
function patchedKeys(workspace) {
  const keys = [];
  let inside = false;
  for (const line of workspace.split(/\r?\n/)) {
    if (/^patchedDependencies:/.test(line)) {
      inside = true;
      continue;
    }
    if (!inside || /^\s*(#.*)?$/.test(line)) continue;
    if (/^\S/.test(line)) break;
    const key = /^\s+(?:"([^"]+)"|'([^']+)'|([^\s:#]+))\s*:/.exec(line);
    keys.push(key?.[1] ?? key?.[2] ?? key?.[3] ?? "");
  }
  return keys.filter((key) => key !== "");
}
function syntaxOk(source, file) {
  try {
    const esbuild = createRequire(import.meta.url)("esbuild");
    esbuild.transformSync(source, { loader: file.endsWith("ts") ? "ts" : "js" });
    return true;
  } catch {
    return false;
  }
}
function planAppJson(root, names, plan) {
  const path = join(root, "app.json");
  const text = read(path);
  const wanted = () => ({
    name: names.title,
    slug: names.slug,
    scheme: names.slug,
    version: "1.0.0",
    // The light and dark colours of `src/lib/theme.ts` follow the system's mode: Expo's default, `light`, would keep the app light on iOS (and, through the library's plugin, on
    // Android). Only an app.json made here says so; an app's own keeps its mode.
    userInterfaceStyle: "automatic",
    android: { package: names.androidPackage },
    ios: { bundleIdentifier: names.iosBundleId },
    plugins: [plugin]
  });
  if (text === void 0) {
    const config = ["app.config.ts", "app.config.js", "app.config.mjs", "app.config.cjs"].find((file) => existsSync(join(root, file)));
    if (config !== void 0) {
      const configText = read(join(root, config)) ?? "";
      const names2 = [`"${removedPluginName}"`, `'${removedPluginName}'`, `\`${removedPluginName}\``].some((quoted) => configText.includes(quoted));
      const instructions = names2 ? `Replace "${removedPluginName}" in \`plugins\` in ${config} with "${plugin}" (that path no longer resolves and the package's name is the plugin's; keep its options):
  plugins: ["${plugin}"]
and give the app an \`android.package\` and \`ios.bundleIdentifier\`.` : `Add the library's plugin to \`plugins\` in ${config}:
  plugins: ["${plugin}"]
and give the app an \`android.package\` and \`ios.bundleIdentifier\`.`;
      plan.changes.push({ path: config, action: "manual", summary: "the app is configured in code", instructions });
      return;
    }
    plan.changes.push({ path: "app.json", action: "create", summary: `${names.title}, ${names.androidPackage}`, text: `${JSON.stringify({ expo: wanted() }, null, "	")}
` });
    return;
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    plan.changes.push({ path: "app.json", action: "manual", summary: "is not valid JSON", instructions: `Add "${plugin}" to expo.plugins in app.json.` });
    return;
  }
  const expo = json.expo ?? json;
  const done = [];
  const configured = wanted();
  for (const key of ["name", "slug", "scheme", "version"]) {
    if (expo[key] === void 0) {
      expo[key] = configured[key];
      done.push(key);
    }
  }
  for (const [block, key] of [["android", "package"], ["ios", "bundleIdentifier"]]) {
    const value = typeof expo[block] === "object" && expo[block] !== null ? expo[block] : {};
    if (value[key] === void 0) {
      expo[block] = { ...value, [key]: configured[block][key] };
      done.push(`${block}.${key}`);
    }
  }
  const listed = Array.isArray(expo.plugins) ? expo.plugins : [];
  const nameOf = (entry) => Array.isArray(entry) ? entry[0] : entry;
  const renamed = listed.some((entry) => nameOf(entry) === removedPluginName);
  const plugins = renamed ? listed.map((entry) => nameOf(entry) !== removedPluginName ? entry : Array.isArray(entry) ? [plugin, ...entry.slice(1)] : plugin) : listed;
  if (renamed) {
    expo.plugins = plugins;
    done.push(`the plugin's name (${removedPluginName} no longer resolves)`);
  }
  const has = plugins.some((entry) => pluginNames.includes(nameOf(entry)));
  if (!has) {
    expo.plugins = [...plugins, plugin];
    done.push("the plugin");
  }
  if (done.length === 0) plan.changes.push({ path: "app.json", action: "keep", summary: "lists the plugin" });
  else plan.changes.push({ path: "app.json", action: "edit", summary: done.join(", "), text: `${JSON.stringify(json, null, indentOf(text))}${text.endsWith("\n") ? "\n" : ""}` });
}
function applyPlan(plan) {
  for (const change of plan.changes) {
    if (change.text === void 0 || change.action !== "create" && change.action !== "edit") continue;
    const file = join(plan.root, change.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, change.text);
  }
}
var USAGE = `Usage: expo-svelte init [options]

Turns a SvelteKit project (npx sv create) into an Expo Svelte app, from the project's directory, after the library is installed in it. It adds the
dependencies, pnpm's settings and patches, the Expo config, the Vite plugin (zero Metro config by default) and a first native screen, then runs
pnpm install and \`expo-svelte doctor\`. Running it again changes nothing. A file it cannot change safely is left alone and the change is printed.

  --dry-run               print what it would do and write nothing
  --force                 replace a "main" or an entry the project has, where init would have written another
  --no-install            write the files; do not run pnpm install and the doctor
  --name <name>           the app's display name (default: the package name)
  --android-package <id>  the Android application id (default: dev.example.<package name>)
  --ios-bundle-id <id>    the iOS bundle identifier (default: the same)
`;
var processIo = { out: (text) => process.stdout.write(`${text}
`), err: (text) => process.stderr.write(`${text}
`) };
function parseInitArguments(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const value = () => {
      const next = args[++index];
      if (next === void 0 || next.startsWith("--")) throw new Error(`${arg} needs a value`);
      return next;
    };
    try {
      if (arg === "--dry-run") options.dryRun = true;
      else if (arg === "--force") options.force = true;
      else if (arg === "--no-install") options.install = false;
      else if (arg === "--name") options.name = value();
      else if (arg === "--android-package") options.androidPackage = value();
      else if (arg === "--ios-bundle-id") options.iosBundleId = value();
      else if (arg === "--help" || arg === "-h") return USAGE;
      else return `Unknown option ${arg}.

${USAGE}`;
    } catch (error) {
      return `${error instanceof Error ? error.message : String(error)}.

${USAGE}`;
    }
  }
  return options;
}
var WORD = { create: "create", edit: "edit  ", keep: "keep  ", manual: "YOU   " };
function formatPlan(plan, dryRun) {
  const lines = [`expo-svelte init: ${plan.root}${dryRun ? " (dry run)" : ""}`, ""];
  const patchDirectory = "patches/expo-svelte/";
  const patches = plan.changes.filter((change) => change.path.startsWith(patchDirectory));
  const rows = [];
  for (const change of plan.changes) {
    if (!change.path.startsWith(patchDirectory)) rows.push(change);
    else if (change === patches[0]) rows.push({ action: patches.every((entry) => entry.action === "create") ? "create" : "edit", path: patchDirectory, summary: `${plural(patches.length, "patch file")} from the installed library` });
  }
  const width = Math.max(...rows.map((row) => row.path.length), 10);
  for (const row of rows) lines.push(`  ${WORD[row.action]}  ${row.path.padEnd(width)}  ${row.summary}`);
  for (const change of plan.changes.filter((entry) => entry.action === "manual")) lines.push("", `${change.path}:`, ...(change.instructions ?? "").split("\n").map((line) => `  ${line}`));
  if (plan.warnings.length > 0) lines.push("", "warnings:", ...plan.warnings.map((warning) => `  ${warning}`));
  return lines.join("\n");
}
function runInit(root, args, io = processIo) {
  const options = parseInitArguments(args);
  if (typeof options === "string") {
    (options.startsWith("Usage") ? io.out : io.err)(options.trimEnd());
    return options.startsWith("Usage") ? 0 : 2;
  }
  const plan = planInit(root, options);
  if (plan.problems.length > 0) {
    for (const problem of plan.problems) io.err(`expo-svelte init: ${problem}`);
    return 1;
  }
  io.out(formatPlan(plan, options.dryRun === true));
  const manual = plan.changes.filter((change) => change.action === "manual").length;
  if (options.dryRun) {
    io.out("\nNothing was written (--dry-run).");
    return 0;
  }
  const written = plan.changes.filter((change) => change.action === "create" || change.action === "edit").length;
  applyPlan(plan);
  io.out(written === 0 ? "\nNothing to change: the project is already set up." : `
Wrote ${plural(written, "file")}.`);
  if (options.install === false) return manual > 0 ? 1 : 0;
  io.out("\n==> pnpm install");
  const install = spawnSync("pnpm", installArguments({ stdin: Boolean(process.stdin.isTTY), stdout: Boolean(process.stdout.isTTY) }), { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (install.status !== 0) {
    io.err("expo-svelte init: pnpm install failed; fix what it says and run `pnpm install` and `pnpm exec expo-svelte doctor`.");
    return install.status ?? 1;
  }
  io.out("\n==> expo-svelte doctor");
  const doctor = spawnSync("pnpm", ["exec", "expo-svelte", "doctor"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (doctor.status !== 0) return doctor.status ?? 1;
  io.out(`
Next: the first \`pnpm android\` (or \`pnpm ios\`, on a Mac) builds the native app, which takes a while; after that \`pnpm native\` starts the dev server for it.${manual > 0 ? `
First, the ${plural(manual, "change")} listed above for you to make.` : ""}`);
  return manual > 0 ? 1 : 0;
}
export {
  appDependencies,
  appNames,
  applyPlan,
  expoSvelteViteConfig,
  formatPlan,
  installArguments,
  mergeWorkspaceYaml,
  parseInitArguments,
  planInit,
  runInit,
  virtualStoreDirMaxLength
};
