import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { CdpSession, earlyPayloadFor } from "../scripts/injector.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const injectorPath = path.resolve(here, "../scripts/injector.mjs");
const source = await fs.readFile(injectorPath, "utf8");

for (const data of ["null", "false", "42", '"unexpected"', "not-json"]) {
  const session = Object.create(CdpSession.prototype);
  Object.assign(session, { pending: new Map(), closed: false, ws: { close() {} } });
  assert.doesNotThrow(() => session.onMessage({ data }));
  assert.equal(session.closed, true, "Malformed CDP data must close only its Xskin connection.");
}
{
  const session = Object.create(CdpSession.prototype);
  const received = [];
  const errors = [];
  const originalError = console.error;
  Object.assign(session, { listeners: new Map([["fixture", [
    () => { throw new Error("listener failure"); },
    params => received.push(params.value),
  ]]]) });
  try {
    console.error = message => errors.push(message);
    assert.doesNotThrow(() => session.onMessage({ data: JSON.stringify({ method: "fixture", params: { value: 42 } }) }));
  } finally { console.error = originalError; }
  assert.deepEqual(received, [42], "A failing CDP callback cannot suppress the other listeners.");
  assert.match(errors[0], /listener failure/);
}

function createFixture() {
  const observers = [];
  const timers = new Map();
  let nextTimer = 1;
  const markers = { shell: false, sidebar: false };
  const context = {
    location: new URL('app://codex/'),
    URLSearchParams,
    window: { installs: [] },
    document: {
      documentElement: {},
      body: {},
      querySelector(selector) {
        if (selector === 'main[data-app-shell-main-surface]:not([data-app-shell-active-page="false"] *)') return markers.shell ? {} : null;
        if (selector === "aside.app-shell-left-panel") return markers.sidebar ? {} : null;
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
  return { context, markers, observers };
}

const guarded = createFixture();
vm.runInNewContext(earlyPayloadFor('window.installs.push("guarded")', "guarded"), guarded.context);
assert.deepEqual(guarded.context.window.installs, [], "Auxiliary app targets must remain untouched.");
guarded.markers.shell = true;
guarded.observers[0].callback([]);
assert.deepEqual(guarded.context.window.installs, [], "A main surface without the Codex sidebar is not sufficient.");
guarded.markers.sidebar = true;
guarded.observers[0].callback([]);
assert.deepEqual(guarded.context.window.installs, ["guarded"], "The guarded payload should install once the shell is complete.");

const childFrame = createFixture();
childFrame.context.window.top = {};
childFrame.markers.shell = childFrame.markers.sidebar = true;
vm.runInNewContext(earlyPayloadFor('window.installs.push("child")', "child"), childFrame.context);
assert.deepEqual(childFrame.context.window.installs, [], "An embedded child frame cannot install the skin.");
assert.equal(childFrame.observers.length, 0);

const rootless = createFixture();
rootless.context.document.documentElement = null;
vm.runInNewContext(earlyPayloadFor('window.installs.push("rootless")', "rootless"), rootless.context);
assert.equal(rootless.observers[0].target, rootless.context.document);
rootless.context.document.documentElement = {};
rootless.markers.shell = rootless.markers.sidebar = true;
rootless.observers[0].callback([]);
assert.deepEqual(rootless.context.window.installs, ["rootless"]);
assert.equal(rootless.observers[0].connected, false);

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

const registrationStart = source.indexOf("earlyScriptId = await registerEarlyPayload");
const evaluateStart = source.indexOf("await session.evaluate(earlyPayloadFor", registrationStart);
const probeStart = source.indexOf("const probe = await probeSession", registrationStart);
assert.ok(registrationStart >= 0 && evaluateStart > registrationStart && probeStart > evaluateStart,
  "New targets must register and run the early payload before full shell probing.");
assert.match(source, /attachLoadFallback\(target.id, session\)/,
  "Load events must also hand video files to early-injected documents after reload.");
assert.match(source, /\(fallbackTargets\.get\(id\) \|\| loadedPayload.videoSource\)/,
  "Successful early injection needs a load callback only for video handoff.");
assert.match(source, /Page\.removeScriptToEvaluateOnNewDocument/,
  "Watcher shutdown and theme refresh must unregister persistent Page scripts.");

console.log("PASS: Windows early injection is shell-guarded, generation-safe, ordered before probing, and fallback-scoped.");

const watchSource = source.slice(source.indexOf('async function runWatch'), source.indexOf('\nif (path.resolve(process.argv[1]'));
for (const mode of ['late-target', 'late-shell', 'auxiliary', 'guest', 'stop', 'pause']) {
  const events = new EventEmitter();
  const calls = [];
  const pauses = [];
  let clock = 0, probes = 0, pauseChecks = 0;
  const anchor = {closed:false, close() {this.closed = true;}};
  const stop = () => events.emit('SIGTERM');
  const session = {
    closed:false,
    async evaluate(expression) {calls.push(expression.includes('GENERATION__ = null') ? 'cancel' : 'evaluate'); return true;},
    on() {},
    close() {this.closed = true; calls.push('close'); if (mode === 'pause') stop();},
  };
  const context = {
    process:events, Date:{now:() => clock}, STRONG_THEME_AUDIT_MS:30000,
    TokenUsageReader:class {}, watchUsageOverlay() {return {close() {}};},
    console:{error() {}, log() {if (['late-target', 'late-shell', 'guest'].includes(mode)) stop();}},
    setTimeout(callback, ms) {pauses.push(ms); clock += ms; if (mode === 'stop' || (mode === 'auxiliary' && pauses.filter(value => value === 1200).length === 3)) stop(); return setImmediate(callback);},
    async connectBrowserIdentityAnchor() {return anchor;},
    async loadPayload() {return {fingerprint:'fixture', sourceStamp:'stamp', payload:'', theme:{id:'fixture'}, videoSource:{}};},
    async fileExists() {return mode === 'pause' && ++pauseChecks > 2;},
    async readThemeSourceStamp() {return 'stamp';},
    async listAppTargets() {
      if (mode === 'late-target' && clock < 100) return [];
      return [{id:'fixture', type:mode === 'guest' ? 'webview' : 'page'}];
    },
    async connectTarget() {calls.push('connect'); return session;},
    async registerEarlyPayload() {calls.push('register'); return 'early';},
    earlyPayloadFor() {return '';},
    async removeEarlyPayload() {calls.push('unregister');},
    async probeSession() {
      probes++;
      calls.push('probe');
      return {codex:mode === 'late-target' || (['late-shell', 'guest'].includes(mode) && probes > 2), readyState:'complete'};
    },
    async attachVideoToSession() {calls.push('video');},
    async applyToSession() {calls.push('apply');},
    CdpIdentityMismatchError:class extends Error {},
  };
  await vm.runInNewContext(watchSource + '\nrunWatch({port:9335})', context);
  assert.equal(calls.filter(call => call === 'connect').length, 1, `${mode}: retain the original pending connection`);
  assert.equal(calls.filter(call => call === 'register').length, 1);
  if (mode === 'late-target') {
    assert.deepEqual(pauses, [50, 50, 1200], 'Wait briefly for the first target, then return to idle polling.');
    assert.equal(calls.filter(call => call === 'video').length, 1);
  } else if (mode === 'late-shell') {
    assert.equal(probes, 3);
    assert.deepEqual(pauses.slice(0, 2), [50, 50], 'Probe pending startup shells promptly instead of waiting for the steady-state heartbeat.');
    assert.equal(pauses.at(-1), 1200, 'Restore idle polling once the shell is ready.');
    assert.equal(calls.filter(call => call === 'video').length, 1);
    assert.equal(calls.includes('apply'), false, 'Do not replace artwork that early injection already installed.');
  } else if (mode === 'guest') {
    assert.equal(probes, 3);
    assert.ok(pauses.every(value => value === 1200));
    assert.ok(calls.indexOf('register') > calls.lastIndexOf('probe'));
    assert.equal(calls.filter(value => value === 'apply').length, 1);
  } else {
    assert.ok(calls.includes('cancel'));
    assert.ok(calls.includes('unregister'));
    assert.ok(calls.indexOf('cancel') < calls.indexOf('unregister'));
    assert.ok(calls.indexOf('unregister') < calls.indexOf('close'));
    if (mode === 'auxiliary') assert.deepEqual(pauses.slice(-3), [1200, 1200, 1200]);
  }
  assert.equal(anchor.closed, true);
}
console.log('PASS: late native shells retain early injection; expiry, pause and shutdown cancel pending observers.');

{
  const events = new EventEmitter();
  const loads = [];
  const applied = [];
  let polls = 0;
  let paused = false;
  let fingerprint = 'initial';
  const session = {
    closed: false, target: { id: 'fixture' },
    async evaluate() { return fingerprint !== 'changed'; },
    on(method, listener) { if (method === 'Page.loadEventFired') loads.push(listener); },
    close() { this.closed = true; },
  };
  const context = {
    process: events, Date, STRONG_THEME_AUDIT_MS: 30000,
    TokenUsageReader: class {}, watchUsageOverlay() { return { close() {} }; },
    console: { error() {}, log() {} },
    setTimeout(callback, ms) {
      if (ms === 250) return setImmediate(callback);
      if (++polls === 1) paused = true;
      else if (polls === 2) paused = false;
      else if (polls === 3) fingerprint = 'changed';
      else if (polls === 4) {
        loads.forEach(listener => { listener(); listener(); });
      } else return setImmediate(() => { events.emit('SIGTERM'); callback(); });
      return setImmediate(callback);
    },
    async connectBrowserIdentityAnchor() { return { closed: false, close() {} }; },
    async loadPayload() { return { fingerprint, sourceStamp: fingerprint, payload: '', theme: { id: fingerprint }, videoSource: {} }; },
    async loadTheme() { return { fingerprint, sourceStamp: fingerprint }; },
    async fileExists() { return paused; },
    async readThemeSourceStamp() { return fingerprint; },
    async listAppTargets() { return [{ id: 'fixture' }]; },
    async connectTarget() { return session; },
    async registerEarlyPayload() {
      if (fingerprint === 'changed') throw new Error('early registration unavailable');
      return 'early';
    },
    earlyPayloadFor() { return ''; }, async removeEarlyPayload() {},
    async probeSession() { return { codex: true }; },
    async waitForCodexProbe() { return { codex: true }; },
    async attachVideoToSession() {}, async removeFromSession() {},
    async applyToSession(_session, loaded) { applied.push(loaded.fingerprint); },
    CdpIdentityMismatchError: class extends Error {},
  };
  await vm.runInNewContext(watchSource + '\nrunWatch({port:9335})', context);
  assert.equal(loads.length, 1, 'Pause/resume and a fallback refresh must retain one load listener per live connection.');
  assert.equal(applied.filter(value => value === 'changed').length, 2, 'Apply once for the theme change and once for its reload.');
}
console.log('PASS: pause/resume retains one load fallback per connection.');

for (const media of ["image-fallback", "video-early"]) for (const action of ["reload", "pause", "refresh", "shutdown"]) {
  const events = new EventEmitter();
  const writes = [];
  let onLoad, appliedFingerprint = null;
  let polls = 0;
  let paused = false;
  let fingerprint = "old";
  const session = {
    target: { id: "fixture" }, closed: false,
    async evaluate(expression) {
      if (expression.includes("EARLY_APPLIED__ ===")) return appliedFingerprint === fingerprint;
      return true;
    },
    on(method, listener) { if (method === "Page.loadEventFired") onLoad = listener; },
    close() { this.closed = true; },
  };
  const context = {
    process: events, Date, STRONG_THEME_AUDIT_MS: 30000,
    TokenUsageReader: class {}, watchUsageOverlay() { return { close() {} }; },
    console: { error() {}, log() {} },
    setTimeout(callback) {
      if (++polls === 1) {
        // A new document has run the persistent script only when registration succeeded.
        appliedFingerprint = media === "video-early" ? "old" : null;
        onLoad(); onLoad();
        if (action === "pause") paused = true;
        if (action === "refresh") fingerprint = "new";
        if (action === "shutdown") events.emit("SIGTERM");
      } else events.emit("SIGTERM");
      return setImmediate(callback);
    },
    async connectBrowserIdentityAnchor() { return { closed: false, close() {} }; },
    async loadPayload() {
      return { fingerprint, sourceStamp: fingerprint, payload: "", theme: { id: fingerprint },
        videoSource: media === "video-early" ? { key: fingerprint } : null };
    },
    async loadTheme() { return { fingerprint, sourceStamp: fingerprint }; },
    async fileExists() { return paused; },
    async readThemeSourceStamp() { return fingerprint; },
    async listAppTargets() { return [{ id: "fixture" }]; },
    async connectTarget() { return session; },
    async registerEarlyPayload() {
      if (media === "image-fallback") throw new Error("Fixture registration failure");
      return "early";
    },
    earlyPayloadFor() { return ""; },
    async removeEarlyPayload(_session, identifier) { if (identifier) writes.push("unregister"); },
    async probeSession() { return { codex: true }; },
    async attachVideoToSession(_session, video) { if (video) writes.push(`video:${video.key}`); },
    async removeFromSession() { writes.push("pause"); },
    async applyToSession(_session, loaded) { writes.push(`apply:${loaded.fingerprint}`); },
    CdpIdentityMismatchError: class extends Error {},
  };
  await vm.runInNewContext(watchSource + '\nrunWatch({port:9335})', context);
  const writesAfterStartup = writes.slice(1).filter(write => write !== "unregister");
  const label = `${media}/${action}`;
  if (action === "shutdown") assert.deepEqual(writesAfterStartup, [], label);
  if (action === "pause") {
    assert.deepEqual(writesAfterStartup, ["pause"], label);
    if (media === "video-early") assert.ok(writes.indexOf("unregister") < writes.indexOf("pause"));
  }
  if (action === "refresh") {
    assert.ok(writesAfterStartup.length >= 1 && writesAfterStartup.every(write => write.endsWith(":new")), label);
  }
  if (action === "reload") {
    assert.deepEqual(writesAfterStartup, [media === "video-early" ? "video:old" : "apply:old"], label);
  }
}
console.log("PASS: eight image/video, reload, pause, refresh and shutdown combinations.");
