#!/usr/bin/env bash
# Host checks of the pure-Kotlin WebSocket logic behind `SvelteWebSocketModule` (`#167`):
# binary & UTF-8 roundtrips, subprotocol negotiation, Authorization header forwarding, HTTP 302 redirect refusal
# (verifying zero redirect-target hits / zero Authorization leaks), clean close, and rapid abort/shutdown.
# No device, no Android SDK. Needs kotlinc, java, bun, and OkHttp/Okio jars from the Gradle cache.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
server=""
cleanup() {
  [ -n "$server" ] && kill "$server" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
main="$here/../main/java/expo/modules/sveltecore"

cache="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
okhttp="${OKHTTP_JAR:-$(find "$cache/com.squareup.okhttp3/okhttp/4.9.2" -name 'okhttp-4.9.2.jar' 2>/dev/null | head -n 1)}"
okio="${OKIO_JAR:-$(find "$cache/com.squareup.okio/okio/2.9.0" -name 'okio-jvm-2.9.0.jar' 2>/dev/null | head -n 1)}"
if [ -z "$okhttp" ] || [ -z "$okio" ]; then
  echo "websocket.sh: okhttp 4.9.2 and okio 2.9.0 jars not found in $cache (build any React Native app once, or set OKHTTP_JAR and OKIO_JAR)" >&2
  exit 1
fi

kotlinc -nowarn -cp "$okhttp:$okio" \
  "$main/WebSocketRules.kt" "$main/WebSocketClient.kt" \
  "$here/kotlin/expo/modules/sveltecore/WebSocketCheck.kt" -include-runtime -d "$work/ws-check.jar"

# Local Bun WebSocket echo + redirect trap server (tracks whether any redirected request leaked to `/leaked`).
cat > "$work/server.ts" <<'EOF'
const leakedFile = process.argv[2]!;
let leakedHits = 0;
const server = Bun.serve<{ auth: string }>({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/leaked") {
      leakedHits++;
      Bun.write(leakedFile, String(leakedHits));
      return new Response("leaked", { status: 200 });
    }
    if (url.pathname === "/redirect") {
      const to = url.searchParams.get("to") ?? "/leaked";
      return new Response(null, { status: 302, headers: { Location: to } });
    }
    if (url.pathname === "/echo") {
      const reqProto = req.headers.get("sec-websocket-protocol") ?? "";
      const chosen = reqProto.split(",").map((s) => s.trim()).find((s) => s === "v1.bsatn");
      const ok = srv.upgrade(req, {
        data: { auth: req.headers.get("authorization") ?? "" },
        headers: chosen ? { "Sec-WebSocket-Protocol": chosen } : undefined,
      });
      if (ok) return undefined;
      return new Response("upgrade failed", { status: 400 });
    }
    return new Response("not found", { status: 404 });
  },
  websocket: {
    message(ws, msg) {
      if (typeof msg === "string") {
        ws.send(`echo:${msg}|auth=${ws.data.auth}`);
      } else {
        ws.sendBinary(msg);
      }
    },
  },
});
console.log(`PORT=${server.port}`);
EOF

bun "$work/server.ts" "$work/leaked.txt" > "$work/server.log" 2>&1 &
server=$!
port=""
for _ in $(seq 1 50); do
  if grep -q '^PORT=' "$work/server.log" 2>/dev/null; then
    port="$(grep '^PORT=' "$work/server.log" | head -n 1 | cut -d= -f2)"
    break
  fi
  sleep 0.05
done
if [ -z "$port" ]; then
  cat "$work/server.log" >&2
  echo "websocket.sh: test server failed to start" >&2
  exit 1
fi

java -cp "$work/ws-check.jar:$okhttp:$okio" expo.modules.sveltecore.WebSocketCheckKt \
  "ws://127.0.0.1:$port" "http://127.0.0.1:$port/leaked"

if [ -f "$work/leaked.txt" ]; then
  echo "websocket.sh: FAIL — redirect target was contacted ($(cat "$work/leaked.txt") hits)" >&2
  exit 1
fi
