/**
 * Vite 8 Native Dev Server (`expo-svelte dev --bundler vite` & unified `vite.config.ts`).
 *
 * Serves React Native's `:8081` HTTP + WebSocket protocol directly on Vite's HTTP server with zero Metro:
 *   - `GET /status` -> `packager-status:running`
 *   - `GET /*.bundle?platform=android|ios` -> single-response Hermes dev bundle (concurrent iOS & Android!)
 *   - `GET /*.map` & `POST /symbolicate` -> exact `.svelte` / `.ts` stack frame symbolication
 *   - `GET /assets/*` -> static assets with `@1x`/`@2x`/`@3x` & platform resolution
 *   - `WS /__expo_svelte_hmr` -> sub-50 ms incremental HMR + terminal log relay + compile error overlay
 *   - `@react-native/dev-middleware` -> native DevMenu reload + Hermes Chrome DevTools CDP proxy
 */
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { pathToFileURL } from "node:url";
import type { Plugin, ViteDevServer } from "vite";
import { platformExtensions, type NativePlatform } from "../native-resolution.ts";
import { discoverAsset } from "./assets.ts";
import { NativeDevBundler } from "./dev-bundle.ts";
import { loadUserViteNativeConfig, resolveNativeOptions, withViteSafeErrorCapture, type ResolvedNativeOptions, type ViteNativeOptions } from "./options.ts";
import { createNativeResolvePlugin, type NativeResolverContext } from "./resolve.ts";
import { createNativeTransformPlugins } from "./transform.ts";

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".json": "application/json",
};

type MinimalWs = {
  readyState: number;
  send(data: string): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
};

type MinimalWss = {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, cb: (ws: MinimalWs) => void): void;
  emit(event: string, ws: MinimalWs, req: IncomingMessage): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  close(): void;
};

function requireChain(root: string): NodeRequire[] {
  const roots: NodeRequire[] = [];
  const seen = new Set<string>();
  const addAnchor = (from: NodeRequire, pkg: string): NodeRequire | undefined => {
    try {
      const target = from.resolve(pkg);
      if (seen.has(target)) return undefined;
      seen.add(target);
      const r = createRequire(target);
      roots.push(r);
      return r;
    } catch {
      return undefined;
    }
  };
  const appReq = createRequire(join(root, "package.json"));
  roots.push(appReq);
  const expoReq = addAnchor(appReq, "expo/package.json");
  if (expoReq) {
    const expoCliReq = addAnchor(expoReq, "@expo/cli/package.json");
    if (expoCliReq) addAnchor(expoCliReq, "@react-native/dev-middleware/package.json");
  }
  const rnReq = addAnchor(appReq, "react-native/package.json");
  if (rnReq) {
    const cliPluginReq = addAnchor(rnReq, "@react-native/community-cli-plugin/package.json");
    if (cliPluginReq) addAnchor(cliPluginReq, "@react-native/dev-middleware/package.json");
  }
  addAnchor(appReq, "@react-native/dev-middleware/package.json");
  addAnchor(appReq, "vite/package.json");
  roots.push(createRequire(import.meta.url));
  return roots;
}

function loadWebSocketServer(root: string): new (opts: { noServer: boolean }) => MinimalWss {
  for (const req of requireChain(root)) {
    try {
      const mod = req("ws") as { WebSocketServer?: new (opts: { noServer: boolean }) => MinimalWss };
      if (mod.WebSocketServer) return mod.WebSocketServer;
    } catch { /* try next */ }
  }
  throw new Error("expo-svelte: `ws` package is required for Vite native HMR WebSocket server");
}

function loadDevMiddleware(root: string): ((opts: { serverBaseUrl: string }) => {
  middleware: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;
  websocketEndpoints: Record<string, MinimalWss>;
}) | undefined {
  for (const req of requireChain(root)) {
    try {
      const mod = req("@react-native/dev-middleware") as { createDevMiddleware?: unknown };
      if (typeof mod.createDevMiddleware === "function") {
        return mod.createDevMiddleware as (opts: { serverBaseUrl: string }) => {
          middleware: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;
          websocketEndpoints: Record<string, MinimalWss>;
        };
      }
    } catch { /* try next */ }
  }
  return undefined;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

export type NativeDevServerOptions = Omit<ViteNativeOptions, "platform" | "dev"> & {
  port?: number;
  host?: string | boolean;
  platforms?: readonly NativePlatform[];
  /** Custom logger callback for device console forwarding (defaults to `console.log`). */
  onDeviceLog?: (platform: NativePlatform, level: string, args: readonly string[]) => void;
  /** Mount `@react-native/dev-middleware` for Hermes CDP DevTools (defaults to `true` outside `NODE_ENV=test`). */
  devMiddleware?: boolean;
};

export type NativeDevServerHandle = {
  server: ViteDevServer;
  port: number;
  url: string;
  reloadAll(): void;
  bundlerFor(platform: NativePlatform): NativeDevBundler;
  close(): Promise<void>;
};

function makePlatformPlugins(
  opts: ResolvedNativeOptions,
): { plugins: Plugin[]; resolveCtx: NativeResolverContext } {
  const { plugin: resolvePlugin, context: resolveCtx } = createNativeResolvePlugin(opts);
  const { plugins: transformPlugins } = createNativeTransformPlugins(opts);
  const scoped = [resolvePlugin, ...transformPlugins].map(
    (p): Plugin => ({
      ...p,
      applyToEnvironment(env) {
        return env.name === opts.platform;
      },
    }),
  );
  return { plugins: scoped, resolveCtx };
}

/**
 * Starts a standalone Vite 8 dev server speaking React Native's `:8081` dev & HMR protocol
 * for both `android` and `ios` concurrently.
 */
export async function startNativeDevServer(input: NativeDevServerOptions = {}): Promise<NativeDevServerHandle> {
  const root = resolve(input.root ?? process.cwd());
  const port = input.port ?? 8081;
  const host = input.host ?? true;
  const platforms = input.platforms ?? (["android", "ios"] as const);

  const userConfig = input.loadViteConfig === false
    ? { alias: {}, define: {} }
    : await loadUserViteNativeConfig(root, "serve");
  const hasUserAlias = Object.keys(userConfig.alias).length > 0;

  const optsByPlatform = new Map<NativePlatform, ResolvedNativeOptions>();
  const ctxByPlatform = new Map<NativePlatform, NativeResolverContext>();
  const allPlugins: Plugin[] = [];
  const environments: Record<string, object> = {};

  for (const platform of platforms) {
    const resolved = resolveNativeOptions({
      ...input,
      root,
      platform,
      dev: true,
      css: input.css ?? userConfig.css,
      continuousCorners: input.continuousCorners ?? userConfig.continuousCorners,
      runes: input.runes ?? userConfig.runes,
      async: input.async ?? userConfig.async,
      variant: input.variant ?? userConfig.variant,
      lowerPackages: input.lowerPackages ?? userConfig.lowerPackages,
      rasterizeSvgPackages: input.rasterizeSvgPackages ?? userConfig.rasterizeSvgPackages,
      rasterizeIconSize: input.rasterizeIconSize ?? userConfig.rasterizeIconSize,
      htmlImage: input.htmlImage ?? userConfig.htmlImage,
      stubbedPackages: input.stubbedPackages ?? userConfig.stubbedPackages,
      stubbedFiles: input.stubbedFiles ?? userConfig.stubbedFiles,
      stubbedDirectories: input.stubbedDirectories ?? userConfig.stubbedDirectories,
      liveDirection: input.liveDirection ?? userConfig.liveDirection,
    });
    optsByPlatform.set(platform, resolved);
    const { plugins, resolveCtx } = makePlatformPlugins(resolved);
    ctxByPlatform.set(platform, resolveCtx);
    allPlugins.push(...plugins);
    environments[platform] = {
      consumer: "server",
      resolve: {
        extensions: [...platformExtensions(platform)],
        mainFields: ["react-native", "browser", "module", "main"],
        conditions: ["react-native", "import", "module", "default"],
        ...(hasUserAlias ? { alias: userConfig.alias } : {}),
      },
    };
  }

  const bundlers = new Map<NativePlatform, NativeDevBundler>();
  const clientsByPlatform = new Map<NativePlatform, Set<MinimalWs>>([
    ["android", new Set()],
    ["ios", new Set()],
  ]);
  const WebSocketServer = loadWebSocketServer(root);
  const hmrWss = new WebSocketServer({ noServer: true });
  let devMiddlewareEndpoints: Record<string, MinimalWss> = {};

  const getBundler = (server: ViteDevServer, platform: NativePlatform): NativeDevBundler => {
    let bundler = bundlers.get(platform);
    if (!bundler) {
      const env = server.environments[platform];
      const opts = optsByPlatform.get(platform);
      const ctx = ctxByPlatform.get(platform);
      if (!env || !opts || !ctx) throw new Error(`expo-svelte: native platform "${platform}" is not enabled on this dev server`);
      bundler = new NativeDevBundler(opts, env, ctx, userConfig.define);
      bundlers.set(platform, bundler);
    }
    return bundler;
  };

  const broadcast = (platform: NativePlatform, payload: unknown): void => {
    const json = JSON.stringify(payload);
    for (const ws of clientsByPlatform.get(platform) ?? []) {
      if (ws.readyState === 1) {
        try { ws.send(json); } catch { /* ignore dropped socket */ }
      }
    }
  };

  const devProtocolPlugin: Plugin = {
    name: "expo-svelte:native-dev-server",
    configureServer(server) {
      // Mount `@react-native/dev-middleware` for Hermes CDP DevTools & native DevMenu reload.
      // (`@react-native/dev-middleware` throws in `NODE_ENV=test` unless mocked.)
      const enableDevMiddleware = input.devMiddleware ?? process.env.NODE_ENV !== "test";
      const createDevMiddleware = enableDevMiddleware ? loadDevMiddleware(root) : undefined;
      if (createDevMiddleware) {
        try {
          const dm = createDevMiddleware({ serverBaseUrl: `http://localhost:${port}` });
          devMiddlewareEndpoints = dm.websocketEndpoints ?? {};
          server.middlewares.use(dm.middleware);
        } catch {
          // Best-effort: core bundling & HMR still work if dev-middleware cannot bind.
        }
      }

      // Wire WebSocket upgrade for `/__expo_svelte_hmr` + `@react-native/dev-middleware` inspector endpoints.
      server.httpServer?.on("upgrade", (req, socket, head) => {
        const parsed = new URL(req.url ?? "/", `http://localhost:${port}`);
        if (parsed.pathname === "/__expo_svelte_hmr") {
          const platform = parsed.searchParams.get("platform") === "ios" ? "ios" : "android";
          hmrWss.handleUpgrade(req, socket, head, (ws) => {
            clientsByPlatform.get(platform)?.add(ws);
            ws.send(JSON.stringify({ type: "connected" }));
            ws.on("message", (raw: unknown) => {
              const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : "";
              try {
                const msg = JSON.parse(text) as { type?: string; level?: string; data?: string[] };
                if (msg.type === "log" && Array.isArray(msg.data)) {
                  if (input.onDeviceLog) {
                    input.onDeviceLog(platform, msg.level ?? "log", msg.data);
                  } else {
                    const tag = (msg.level ?? "log").toUpperCase().slice(0, 3);
                    console.log(` ${tag}  [${platform}] ${msg.data.join(" ")}`);
                  }
                }
              } catch { /* ignore malformed ws frame */ }
            });
            ws.on("close", () => {
              clientsByPlatform.get(platform)?.delete(ws);
            });
          });
          return;
        }
        const endpoint = devMiddlewareEndpoints[parsed.pathname];
        if (endpoint) {
          endpoint.handleUpgrade(req, socket, head, (ws) => {
            endpoint.emit("connection", ws, req);
          });
        }
      });

      // Push incremental HMR patches whenever Vite's watcher sees a file change.
      let hmrChain = Promise.resolve();
      const onFileEvent = (filePath: string) => {
        if (bundlers.size === 0) return;
        hmrChain = hmrChain.then(async () => {
          for (const [platform, bundler] of bundlers) {
            try {
              const patch = await bundler.handleFileChange(filePath);
              if (!patch) continue;
              broadcast(platform, {
                type: "update",
                modules: patch.modules,
                invalidated: patch.invalidated,
                elapsedMs: Math.round(patch.elapsedMs),
              });
              console.log(
                `  [expo-svelte:${platform}] hmr ${patch.modules.length} module${patch.modules.length === 1 ? "" : "s"} (${Math.round(patch.elapsedMs)}ms)`,
              );
            } catch (error) {
              const err = error as Error & { loc?: { file?: string; line?: number; column?: number }; frame?: string };
              console.error(`  [expo-svelte:${platform}] compile error:\n${err.message}`);
              broadcast(platform, {
                type: "error",
                message: err.message,
                filename: err.loc?.file,
                line: err.loc?.line,
                column: err.loc?.column,
                frame: err.frame,
              });
            }
          }
        });
      };
      server.watcher.on("change", onFileEvent);
      server.watcher.on("add", onFileEvent);
      server.watcher.on("unlink", onFileEvent);

      // HTTP protocol endpoints expected by iOS & Android React Native binaries.
      server.middlewares.use(async (req, res, next) => {
        const parsed = new URL(req.url ?? "/", `http://localhost:${port}`);
        const pathname = parsed.pathname;

        // 1. Health check (`GET /status`).
        if (pathname === "/status") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("packager-status:running");
          return;
        }

        // 2. Manual full reload (`POST /reload` or `GET /reload`).
        if (pathname === "/reload") {
          for (const platform of platforms) broadcast(platform, { type: "reload" });
          res.statusCode = 200;
          res.end("OK");
          return;
        }

        // 3. Stack symbolication (`POST /symbolicate`).
        if (pathname === "/symbolicate" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req)) as {
              stack?: Array<{ file?: string | null; lineNumber?: number | null; column?: number | null; methodName?: string | null }>;
            };
            const platform: NativePlatform = parsed.searchParams.get("platform") === "ios"
              ? "ios"
              : bundlers.has("android")
                ? "android"
                : bundlers.has("ios")
                  ? "ios"
                  : "android";
            const bundler = bundlers.get(platform);
            const stack = bundler ? bundler.symbolicate(body.stack ?? []) : (body.stack ?? []);
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ stack, codeFrame: null }));
          } catch (error) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: (error as Error).message }));
          }
          return;
        }

        // 4. Static assets (`GET /assets/<path>?platform=android|ios`).
        if (pathname.startsWith("/assets/")) {
          const platform: NativePlatform = parsed.searchParams.get("platform") === "ios" ? "ios" : "android";
          const relPart = decodeURIComponent(pathname.slice("/assets/".length))
            .split("/")
            .map((seg) => (seg === "_" ? ".." : seg))
            .join("/");
          const candidate = resolve(root, relPart);
          let fileToServe: string | undefined;
          // Resolve via `discoverAsset` FIRST so `.android`/`.ios` > `.native` > generic overrides win
          // even when an unprefixed 1x base file also exists on disk.
          const discovered = discoverAsset(candidate, root, platform);
          if (discovered) {
            const scaleMatch = /@(\d+(?:\.\d+)?)x(?:\.(?:android|ios|native))?\.[^.]+$/.exec(candidate);
            const wantedScale = scaleMatch ? Number(scaleMatch[1]) : 1;
            fileToServe = discovered.filesByScale.get(wantedScale)
              ?? discovered.filesByScale.get(discovered.scales[0]!)
              ?? [...discovered.filesByScale.values()][0];
          } else if (existsSync(candidate)) {
            fileToServe = candidate;
          }
          if (fileToServe && existsSync(fileToServe)) {
            const ext = extname(fileToServe).toLowerCase();
            res.statusCode = 200;
            res.setHeader("Content-Type", MIME_BY_EXT[ext] ?? "application/octet-stream");
            res.setHeader("Cache-Control", "no-cache");
            res.end(readFileSync(fileToServe));
            return;
          }
          res.statusCode = 404;
          res.end(`Asset not found: ${pathname}`);
          return;
        }

        // 5. Dev JS bundle (`GET /*.bundle?platform=android|ios`) and source map (`GET /*.map`).
        if (pathname.endsWith(".bundle") || pathname.endsWith(".map")) {
          const platform: NativePlatform = parsed.searchParams.get("platform") === "ios" ? "ios" : "android";
          try {
            const bundler = getBundler(server, platform);
            const result = await bundler.buildBundle();
            res.statusCode = 200;
            res.setHeader("X-React-Native-Project-Root", root);
            if (pathname.endsWith(".map")) {
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.end(result.map);
            } else {
              res.setHeader("Content-Type", "application/javascript; charset=utf-8");
              res.end(result.code);
              console.log(`  [expo-svelte:${platform}] bundled ${result.moduleCount} modules in ${Math.round(result.buildMs)}ms`);
            }
          } catch (error) {
            const err = error as Error;
            console.error(`  [expo-svelte:${platform}] bundle error:\n${err.message}`);
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ type: "TransformError", message: err.message }));
          }
          return;
        }

        next();
      });
    },
  };

  // Guard `Error.captureStackTrace` / `Error.prepareStackTrace` across BOTH `import("vite")` and `createServer(...)`
  // (Vite's lazy CJS `http-proxy-3` initializes `CustomError` inside `createServer` and trips Bun after `@babel/core`).
  const server: ViteDevServer = await withViteSafeErrorCapture(async () => {
    let loaded: typeof import("vite") | undefined;
    try {
      const viteEntry = createRequire(join(root, "package.json")).resolve("vite");
      loaded = (await import(pathToFileURL(viteEntry).href)) as typeof import("vite");
    } catch {
      loaded = await import("vite");
    }
    return loaded.createServer({
      root,
      configFile: false,
      logLevel: "warn",
      server: {
        port,
        strictPort: true,
        host,
        hmr: false,
        watch: {
          ignored: ["**/.expo-svelte/**", "**/android/build/**", "**/ios/build/**", "**/ios/Pods/**"],
        },
      },
      environments: environments as never,
      plugins: [...allPlugins, devProtocolPlugin],
    });
  });

  await server.listen();
  const address = server.httpServer?.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    reloadAll() {
      for (const platform of platforms) broadcast(platform, { type: "reload" });
    },
    bundlerFor(platform: NativePlatform) {
      return getBundler(server, platform);
    },
    async close() {
      hmrWss.close();
      for (const endpoint of Object.values(devMiddlewareEndpoints)) endpoint.close();
      await server.close();
    },
  };
}
