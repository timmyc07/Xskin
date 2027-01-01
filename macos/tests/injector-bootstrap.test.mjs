import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import os from "node:os";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { backgroundHealth, earlyPayloadFor, isValidCdpTarget, nextDiscoveryDelayMs, discoveryLogIntervalMs } from "../scripts/injector.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const injectorPath = path.resolve(here, "../scripts/injector.mjs");
const source = await fs.readFile(injectorPath, "utf8");

const mainTarget = { type: "page", id: "main", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/main" };
assert.equal(isValidCdpTarget(mainTarget, 9341), true);
assert.equal(isValidCdpTarget({ ...mainTarget, url: "app://-/index.html?initialRoute=%2Favatar-overlay" }, 9341), true, "Dot targets still require their complete surface markers before injection.");
assert.equal(isValidCdpTarget({ ...mainTarget, webSocketDebuggerUrl: "ws://example.com:9341/devtools/page/main" }, 9341), false);
assert.equal(nextDiscoveryDelayMs(100, 0), 160);
assert.equal(nextDiscoveryDelayMs(500, 9000), 500);
assert.equal(nextDiscoveryDelayMs(5000, 10000), 5000);
assert.equal(nextDiscoveryDelayMs(30000, 60000), 30000);
assert.equal(discoveryLogIntervalMs(100), 2000);
assert.equal(discoveryLogIntervalMs(5000), 20000);
assert.equal(discoveryLogIntervalMs(30000), 60000);
const watchLoop = source.slice(source.indexOf("async function runWatch"));
assert.match(watchLoop, /targets = await listAppTargets[\s\S]*?outageStartedAt = null/, "A reachable endpoint must reset the outage backoff.");

function createFixture() {
  const observers = [];
  const timers = new Map();
  let nextTimer = 1;
  const markers = { shell: false, sidebar: false };
  const context = {
    window: { installs: [] },
    location: new URL("app://-/index.html"), URLSearchParams,
    document: {
      documentElement: {},
      querySelector(selector) {
        if (selector === 'main[data-app-shell-main-surface]:not([data-app-shell-active-page="false"] *)') return markers.shell ? {} : null;
        if (selector === "aside.app-shell-left-panel") return markers.sidebar ? {} : null;
        if (selector === 'button[aria-controls="app-shell-sidebar"][aria-expanded="false"]') return markers.collapsed ? {} : null;
        return null;
      },
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.connected = true;
        observers.push(this);
      }
      observe(target) { this.target = target; }
      disconnect() { this.connected = false; }
    },
    setTimeout(callback) {
      const id = nextTimer++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  context.window.top = context.window;
  return { context, markers, observers, timers };
}

const guarded = createFixture();
vm.runInNewContext(earlyPayloadFor('window.installs.push("guarded")', "guarded"), guarded.context);
assert.equal(guarded.observers[0].target, guarded.context.document.documentElement);
assert.deepEqual(guarded.context.window.installs, [], "Auxiliary app targets must remain untouched.");
guarded.markers.shell = true;
guarded.observers[0].callback([]);
assert.deepEqual(guarded.context.window.installs, [], "A main surface without the Codex sidebar is not sufficient.");

guarded.markers.collapsed = true;
guarded.observers[0].callback([]);
assert.deepEqual(guarded.context.window.installs, ["guarded"], "The native expand button identifies a collapsed Codex sidebar.");

const childFrame = createFixture();
childFrame.context.window.top = {};
childFrame.markers.shell = childFrame.markers.sidebar = true;
vm.runInNewContext(earlyPayloadFor('window.installs.push("child")', "child"), childFrame.context);
assert.deepEqual(childFrame.context.window.installs, [], "An embedded child frame cannot install the skin.");
assert.equal(childFrame.observers.length, 0);

const rootless = createFixture();
rootless.context.document.documentElement = null;
vm.runInNewContext(earlyPayloadFor('window.installs.push("rootless")', "rootless"), rootless.context);
assert.equal(rootless.observers[0]?.target, rootless.context.document, "A new document must be observed before its HTML element exists.");
assert.equal(rootless.timers.size, 1);
rootless.context.document.documentElement = {};
rootless.observers[0].callback([]);
assert.deepEqual(rootless.context.window.installs, [], "Creating HTML alone must not bypass the shell probe.");
rootless.markers.shell = true;
rootless.observers[0].callback([]);
assert.deepEqual(rootless.context.window.installs, [], "The later main surface still requires the sidebar.");
rootless.markers.sidebar = true;
rootless.observers[0].callback([]);
assert.deepEqual(rootless.context.window.installs, ["rootless"], "The background must install as soon as the new document gains its Codex shell.");
assert.equal(rootless.context.window.__CODEX_DREAM_SKIN_EARLY_APPLIED__, "rootless");
assert.equal(rootless.observers[0].connected, false);
assert.equal(rootless.timers.size, 0, "Early installation must cancel the ten-second deadline without waiting for it.");

const generations = createFixture();
vm.runInNewContext(earlyPayloadFor('window.installs.push("old")', "old"), generations.context);
vm.runInNewContext(earlyPayloadFor('window.installs.push("new")', "new"), generations.context);
generations.markers.shell = true;
generations.markers.sidebar = true;
for (const observer of generations.observers) observer.callback([]);
assert.deepEqual(
  generations.context.window.installs,
  ["new"],
  "A stale early script must yield to the newest watcher generation.",
);
assert.equal(generations.context.window.__CODEX_DREAM_SKIN_EARLY_APPLIED__, "new");

const discoveryStart = source.indexOf("record.earlyScriptId = await registerEarly");
const probeStart = source.indexOf("const probe = await probeSession", discoveryStart);
assert.ok(discoveryStart >= 0 && probeStart > discoveryStart, "Early registration must happen before full shell probing.");
assert.match(
  source,
  /finally\s*\{[\s\S]*Promise\.all\(\[\.\.\.sessions\.values\(\)\][\s\S]*removeEarly\(record\)/,
  "Watcher shutdown must unregister persistent Page scripts before closing CDP sessions.",
);
assert.match(
  source,
  /const earlyApplied = record\.pendingAt !== null && await session\.evaluate\([\s\S]*if \(earlyApplied\) await attachVideoToSession[\s\S]*else await applyToSession/,
  "The watcher must not run the full payload twice after a successful early install."
);

assert.match(source, /A completed CDP command[\s\S]*process\.stdout, process\.stderr[\s\S]*process\.exit\(process\.exitCode \?\? 0\)/, "Completed CLI operations must flush output and exit without waiting on idle debugger sockets.");
console.log("PASS: early injection is shell-guarded, generation-safe, and removed on shutdown.");

const watchSource = source.slice(source.indexOf("async function runWatch"), source.indexOf('\nif (path.resolve(process.argv[1]'));
const listSource = source.slice(source.indexOf("async function listAppTargets"), source.indexOf("async function probeSession"));

{
  const events = new EventEmitter();
  const { context, markers } = createFixture();
  markers.shell = markers.sidebar = true;
  const calls = [];
  const video = { paused: false, currentTime: 1, suspended: false };
  const state = {
    surface: "codex", themeId: "saved", videoKey: "media", videoStatus: () => ({ ...video }),
    ensure() { calls.push("ensure"); stylePresent = true; },
    resumeVideo() { calls.push("resume"); video.paused = false; },
  };
  const style = { firstChild: {}, dataset: { dreamSkinStyleRevision: "css" } };
  let stylePresent = false, videoPresent = true;
  context.document.documentElement = { classList: { contains: () => true }, hasAttribute: () => true };
  context.document.getElementById = id => id === "codex-dream-skin-style" ? (stylePresent && style || null) : videoPresent;
  context.window.__CODEX_DREAM_SKIN_STATE__ = state;
  let now = 1000, reload, wake, windows = false, unblock;
  const session = {
    async send() { return { identifier: "early" }; },
    async evaluate(expression) { return expression.includes("const surface =") ? vm.runInNewContext(expression, context) : false; },
    on(method, listener) { if (method === "Page.loadEventFired") reload = listener; },
    close() {},
  };
  assert.equal((await backgroundHealth(session)).installed, false);
  assert.deepEqual(calls, [], "Reading panel status must not repair a missing style.");
  const fixture = {
    process: events, AbortController, Date: { now: () => now }, backgroundHealth,
    TokenUsageReader: class {}, watchUsageOverlay() { return { close() {} }; },
    console: { log() {}, error(message) { throw new Error(message); } },
    async loadPayload() { return { theme: { id: "saved", videoKey: "media" }, styleRevision: "css", videoSource: {} }; },
    watchPayloadSources(_dir, _refresh, onWake) { wake = onWake; return () => {}; },
    async listAppTargets() { return windows ? [mainTarget] : []; },
    async connectTarget() { return session; },
    async probeSession() { return { codex: true }; },
    earlyPayloadFor() { return ""; },
    async applyToSession() { calls.push("apply"); context.window.__CODEX_DREAM_SKIN_STATE__ = state; },
    async attachVideoToSession() { calls.push("attach"); videoPresent = true; },
    delay(ms, _value, { signal }) {
      return new Promise(resolve => {
        unblock = () => { now += ms; resolve(); return ms; };
        signal.addEventListener("abort", resolve, { once: true });
      });
    },
  };
  const running = vm.runInNewContext(`(${watchSource})({ port: 19341 })`, fixture);
  const tick = async (elapsed = 4000) => {
    now += elapsed;
    const wait = unblock();
    await new Promise(setImmediate);
    return wait;
  };
  await new Promise(setImmediate);
  assert.deepEqual([await tick(), await tick(), await tick(), await tick()], [100, 200, 400, 800],
    "Poll promptly at launch and back off when all windows are closed.");
  windows = true;
  await tick();
  video.paused = true;
  wake();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["apply", "ensure", "resume"], "Wake interrupts discovery and repairs only damaged parts.");
  reload();
  videoPresent = false;
  await tick(0);
  assert.deepEqual(calls, ["apply", "ensure", "resume", "attach"]);
  delete context.window.__CODEX_DREAM_SKIN_STATE__;
  markers.shell = false;
  await tick(12000);
  assert.equal(calls.length, 4, "An unrecognized surface must not receive saved media.");
  markers.shell = true;
  await tick();
  assert.equal(calls.at(-1), "apply", "Recover a replaced document even after the old reload deadline.");
  video.suspended = video.paused = true;
  await tick();
  assert.equal(calls.length, 5, "Intentional playback suspension must not trigger recovery.");
  video.suspended = video.paused = false;
  await tick();
  video.currentTime++;
  await tick();
  assert.equal(calls.length, 5, "Progressing video stays attached.");
  await tick();
  assert.equal(calls.at(-1), "attach", "Reattach when both playhead and frame count stop.");
  context.window.__CODEX_DREAM_SKIN_DISABLED__ = true;
  stylePresent = false;
  wake();
  await new Promise(setImmediate);
  assert.equal(calls.length, 6, "An explicit pause wins over wake.");
  events.emit("SIGTERM");
  await running;
}
console.log("PASS: wake, delayed document replacement and lost or stalled media recover without disturbing a suspended or healthy video.");

async function shutdownFixture(mode) {
  const events = new EventEmitter();
  const calls = [];
  let acknowledge;
  let stoppedAt;
  let finished = false;
  let probes = 0;
  let fixtureNow = Date.now();
  const delayedShell = ["auxiliary", "guest"].includes(mode);
  const stop = () => { stoppedAt = performance.now(); events.emit("SIGTERM"); };
  const session = {
    closed: false,
    async send(method) {
      calls.push(method);
      if (method === "Page.addScriptToEvaluateOnNewDocument") return { identifier: "early-fixture" };
      if (mode === "active" && method === "Page.removeScriptToEvaluateOnNewDocument") return new Promise((resolve) => { acknowledge = resolve; });
      return {};
    },
    async evaluate(expression) { if (expression.includes('EARLY_GENERATION__ = null')) calls.push('cancel-pending'); return true; },
    on() {},
    close() { this.closed = true; calls.push("close"); },
  };
  const context = {
    process: events, AbortController, setTimeout, clearTimeout,
    TokenUsageReader: class {}, watchUsageOverlay() { return { close() {} }; },
    Date: class extends Date { static now() { return delayedShell ? fixtureNow : Date.now(); } },
    console: { error() {}, log() { if (["active", "late-shell", "guest"].includes(mode)) stop(); } },
    async loadPayload() { return { payload: "", revision: "fixture", theme: { id: "fixture" } }; },
    watchPayloadSources() { return () => {}; },
    nextDiscoveryDelayMs() { return 30000; },
    discoveryLogIntervalMs() { return 2000; },
    earlyPayloadFor() { return ""; },
    async connectTarget() { calls.push("connect"); return session; },
    async probeSession() {
      probes++;
      return { codex: mode !== "auxiliary" && (!["guest", "late-shell"].includes(mode) || probes > 2), readyState: "complete" };
    },
    async waitForCodexProbe() { return { codex: true }; },
    async applyToSession() { calls.push("apply"); },
    async attachVideoToSession() { calls.push("video"); },
    delay(ms, value, options) {
      if (delayedShell) {
        calls.push(ms);
        fixtureNow += calls.includes(800) ? 800 : 11000;
        if (mode === "auxiliary" && calls.filter(call => call === 800).length === 3) setImmediate(stop);
        return delay(0, value, options);
      }
      if (mode === "backoff" && ms === 30000) setImmediate(stop);
      return delay(ms, value, options);
    },
    fetch(_url, { signal }) {
      if (mode === "fetch") {
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          setImmediate(stop);
        });
      }
      throw Error("offline");
    },
  };
  vm.createContext(context);
  context.listAppTargets = ["active", "auxiliary", "late-shell", "guest"].includes(mode) ? async () => [{ id: "main", type: mode === "guest" ? "webview" : "page" }] : vm.runInContext(`(${listSource})`, context);
  const run = vm.runInContext(`(${watchSource})`, context);
  const running = run({ port: 19341 }).then(() => { finished = true; });
  if (mode === "active") {
    for (let attempt = 0; attempt < 50 && !acknowledge; attempt += 1) await delay(5);
    assert.ok(acknowledge, "An active shutdown must send the early-script removal");
    assert.equal(finished, false, "Shutdown must wait for the unregister ACK");
    assert.equal(session.closed, false, "An active CDP session must remain open until its ACK");
    acknowledge({});
  }
  await running;
  assert.ok(performance.now() - stoppedAt < 500, `${mode} shutdown must not wait on discovery/backoff`);
  if (mode === "auxiliary") {
    assert.equal(calls.filter(call => call === "connect").length, 1);
    assert.ok(!calls.includes("apply") && !calls.includes("video"), "Pending auxiliary windows must never receive a theme or media handoff.");
    assert.ok(calls.indexOf("Page.removeScriptToEvaluateOnNewDocument") < calls.indexOf("close"));
    assert.ok(calls.indexOf("cancel-pending") < calls.indexOf(800), "Expired pending observers must be invalidated before returning to steady polling.");
    assert.equal(calls.filter(call => call === "Page.addScriptToEvaluateOnNewDocument").length, 1,
      "Persistent auxiliary windows must not receive the payload again.");
  }
  if (mode === "guest") {
    assert.equal(probes, 3);
    assert.equal(calls.filter(call => call === "connect").length, 1);
    assert.deepEqual(calls.filter(call => typeof call === "number").slice(0, 2), [800, 800]);
    assert.ok(calls.indexOf("Page.addScriptToEvaluateOnNewDocument") > calls.indexOf(800, calls.indexOf(800) + 1));
    assert.equal(calls.filter(call => call === "apply").length, 1, "An existing guest is skinned only after becoming Work.");
  }
  if (mode === "late-shell") {
    assert.equal(probes, 3);
    assert.equal(calls.filter(call => call === "connect").length, 1, "A completed document must keep its guarded connection while React creates the shell.");
    assert.equal(calls.filter(call => call === "Page.addScriptToEvaluateOnNewDocument").length, 1);
    assert.equal(calls.filter(call => call === "video").length, 1, "Attach video immediately when the late shell becomes recognizable.");
  }
  if (mode === "active") {
    assert.ok(calls.indexOf("Page.removeScriptToEvaluateOnNewDocument") < calls.indexOf("close"));
    assert.equal(calls.filter((value) => value === "Page.addScriptToEvaluateOnNewDocument").length, 1);
  }
}
await shutdownFixture("active");
await shutdownFixture("auxiliary");
await shutdownFixture("guest");
await shutdownFixture("late-shell");
await shutdownFixture("fetch");
await shutdownFixture("backoff");

{
  const events = new EventEmitter();
  const calls = [];
  const connections = [];
  let dirty;
  let loads = 0;
  let polls = 0;
  const context = {
    process: events, AbortController, Date, clearTimeout,
    setTimeout: callback => setTimeout(callback, 0),
    TokenUsageReader: class {},
    watchUsageOverlay(session) { return { close() { calls.push(`usage-stop:${session.id}`); } }; },
    console: { error() {}, log(message) {
      if (message.includes("injected")) {
        if (connections.length === 1) dirty({});
        else events.emit("SIGTERM");
      }
    } },
    async loadPayload() {
      const revision = ++loads === 1 ? "old" : "new";
      return { revision, payload: revision, theme: { id: revision }, timings: { buildMs: 0 } };
    },
    watchPayloadSources(_directory, callback) { dirty = callback; return () => {}; },
    async listAppTargets() { return [{ id: "main" }]; },
    async connectTarget() {
      const session = {
        id: connections.length + 1, closed: false,
        async send(method) {
          calls.push(`${method}:${this.id}`);
          return { identifier: `early-${this.id}` };
        },
        async evaluate() { return false; }, on() {},
        close() { this.closed = true; calls.push(`close:${this.id}`); },
      };
      connections.push(session);
      return session;
    },
    async probeSession() { return { codex: true, surface: "main" }; },
    earlyPayloadFor() { return ""; },
    async applyToSession(session, loaded) {
      calls.push(`apply:${session.id}:${loaded.revision}`);
      if (session.id === 1 && loaded.revision === "new") throw new Error("transient renderer failure");
    },
    async attachVideoToSession() {},
    async delay() {
      if (++polls >= 8) events.emit("SIGTERM");
      await new Promise(resolve => setTimeout(resolve, 5));
    },
  };
  await vm.runInNewContext(`(${watchSource})({ port: 19341 })`, context);
  assert.ok(calls.includes("apply:2:new"), "A failed live refresh must reconnect and apply the current theme without another file change.");
  const failed = calls.indexOf("apply:1:new");
  const unregistered = calls.indexOf("Page.removeScriptToEvaluateOnNewDocument:1", failed);
  assert.ok(unregistered > failed && unregistered < calls.indexOf("close:1"), "Remove persistent scripts before replacing the failed connection.");
  assert.ok(calls.includes("usage-stop:1"), "A failed refresh must release its usage subscription.");
}
console.log("PASS: failed live theme refreshes reconnect and apply the latest revision.");

for (const media of ["image", "video"]) for (const hold of ["register", "apply"]) {
  const events = new EventEmitter();
  const calls = [];
  const scripts = new Set();
  let dirty, debounce, reload;
  let revision = "old";
  let release, begin;
  const blocked = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { begin = resolve; });
  const session = {
    closed: false,
    async send(method, { source, identifier }) {
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        calls.push(`register:${source}`);
        if (source === "old" && hold === "register") { begin(); await blocked; }
        scripts.add(source);
        return { identifier: source };
      }
      scripts.delete(identifier);
      return {};
    },
    async evaluate() { return false; },
    on(method, listener) { if (method === "Page.loadEventFired") reload = listener; },
    close() { this.closed = true; },
  };
  const context = {
    process: events, AbortController, Date,
    setTimeout(callback) { debounce = callback; return 1; }, clearTimeout() {},
    TokenUsageReader: class {}, watchUsageOverlay() { return { close() {} }; },
    console: { error() {}, log() {} },
    async loadPayload() {
      calls.push(`read:${revision}`);
      return { revision, payload: revision, theme: { id: revision }, timings: { buildMs: 0 },
        videoSource: media === "video" ? {} : null };
    },
    watchPayloadSources(_directory, callback) { dirty = callback; return () => {}; },
    async listAppTargets() { return [{ id: "main", type: "webview" }]; },
    async connectTarget() { return session; },
    async probeSession() { return { codex: true, surface: "work" }; },
    earlyPayloadFor(payload) { return payload; },
    async applyToSession(_session, loaded) {
      if (loaded.revision === "old" && hold === "apply") { begin(); await blocked; }
      calls.push(`apply:${loaded.revision}`);
    },
    async attachVideoToSession() {},
    async delay() { await new Promise(setImmediate); },
  };
  const running = vm.runInNewContext(`(${watchSource})({ port: 19341 })`, context);
  try {
    await started;
    revision = "new";
    dirty({});
    debounce();
    if (hold === "apply" && media === "video") { reload(); reload(); }
    await new Promise(setImmediate);
    assert.ok(!calls.includes("read:new"), `${media}/${hold}: refresh must wait for the ongoing renderer write`);
    release();
    for (let i = 0; i < 20 && !calls.includes("apply:new"); i++) await new Promise(setImmediate);
    assert.ok(calls.indexOf("apply:old") < calls.indexOf("apply:new") && calls.includes("apply:new"));
    assert.deepEqual([...scripts], ["new"], "The next document must receive only the latest revision.");
  } finally {
    events.emit("SIGTERM");
    release();
    await running;
  }
  assert.deepEqual([...scripts], [], "Shutdown removes every registered script after interleaved work.");
}
console.log("PASS: four startup/Apply and theme-refresh interleavings retain only the newest renderer script.");

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "dream-skin-stop-test-"));
try {
  const stateRoot = path.join(temporary, "Library/Application Support/CodexDreamSkinStudio");
  await fs.mkdir(stateRoot, { recursive: true });
  await fs.writeFile(path.join(stateRoot, "state.json"), "{}");
  const fixture = `
set -euo pipefail
. "$1/scripts/common-macos.sh"
CODEX_EXE=/fixture/Codex
state_field() {
  case "$1" in
    injectorPid) printf 700 ;;
    port) printf 19341 ;;
    injectorStartedAt) printf FixtureStart ;;
    nodePath) printf '%s' "$NODE" ;;
    injectorPath) printf '%s' "$INJECTOR" ;;
    codexPid) printf 800 ;;
    codexExe) printf '%s' "$CODEX_EXE" ;;
  esac
}
function /bin/launchctl() { :; }
port_belongs_to_codex() { return 1; }
function /bin/ps() {
  if [ "$2" = 800 ]; then
    case "$4" in stat=) [ "$mode" = owner-dead ] && printf Z || printf S ;; comm=) printf '%s' "$CODEX_EXE" ;; esac
    return
  fi
  [ "$mode" != unreadable ] || return 0
  case "$4" in
    stat=) printf '%s' "$watcher_state" ;;
    command=) if [ "$reused" = true ]; then printf '/unrelated'; else printf '%s %s --watch --port 19341 --theme-dir /fixture/theme' "$NODE" "$INJECTOR"; fi ;;
    lstart=) printf FixtureStart ;;
  esac
}
function /bin/kill() {
  case "$1" in
    -TERM)
      signals="$signals TERM"
      if [ "$mode" = reused ]; then reused=true; elif [ "$mode" != owner-dead ]; then watcher_state=Z; fi
      ;;
    -KILL) signals="$signals KILL"; watcher_state=Z ;;
    *) return 0 ;;
  esac
}
for mode in zombie graceful reused owner-dead unreadable; do
  watcher_state=S
  [ "$mode" != zombie ] || watcher_state=Z
  reused=false
  signals=""
  if [ "$mode" = unreadable ]; then
    if stop_recorded_injector 2>/dev/null; then exit 1; fi
    [ -z "$signals" ]
    continue
  fi
  stop_recorded_injector
  case "$mode" in zombie) [ -z "$signals" ] ;; owner-dead) [ "$signals" = ' TERM KILL' ] ;; *) [ "$signals" = ' TERM' ] ;; esac
done
`;
  const started = performance.now();
  await promisify(execFile)("/bin/bash", ["-c", fixture, "_", path.resolve(here, "..")], { env: { ...process.env, HOME: temporary, NODE: process.execPath }, timeout: 5000 });
  assert.ok(performance.now() - started < 1000, "Zombie, PID reuse, and a dead owner must not consume the six-second stop timeout");
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
console.log("PASS: shutdown cancels discovery/backoff, awaits active unregister, and safely stops dead-owner/zombie/reused PID fixtures.");
