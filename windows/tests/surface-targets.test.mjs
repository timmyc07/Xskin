import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {detectSurface, earlyPayloadFor, isValidCdpTarget, waitForVerifiedSession, updateUsageOverlay, watchUsageOverlay} from '../scripts/injector.mjs';

const usageCalls = [];
let usageRequest = {visible:false, threadId:'current-thread'};
const usageSession = {async evaluate(expression) {
  usageCalls.push(expression);
  return usageCalls.length === 1 ? usageRequest : undefined;
}};
const usageReader = {
  async read(threadId) { usageCalls.push(threadId); return {threadId,totalTokens:42}; },
};
await updateUsageOverlay(usageSession, usageReader);
assert.equal(usageCalls.length, 1, 'Hidden surfaces must not read conversation logs.');
usageCalls.length = 0;
usageRequest = {visible:true, threadId:'current-thread'};
await updateUsageOverlay(usageSession, usageReader);
assert.equal(usageCalls[1], 'current-thread');
assert.match(usageCalls[2], /"threadId":"current-thread","totalTokens":42/);
assert.doesNotMatch(usageCalls[2], /updateMemory/);
usageCalls.length = 0;
usageRequest = {visible:true, threadId:null};
await updateUsageOverlay(usageSession, usageReader);
assert.equal(usageCalls.length, 2, 'Unknown threads must clear the overlay without reading a different session.');
assert.match(usageCalls[1], /update\(null\)/);

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const until = async predicate => {
  const deadline = Date.now() + 1500;
  while (!predicate() && Date.now() < deadline) await delay(5);
  assert.ok(predicate(), 'The route probe must switch the live subscription promptly.');
};
let currentUsage = {visible:true, threadId:'thread-a', installation:'one'};
const subscriptions = [];
const delivered = [];
const liveSession = {closed:false, async evaluate(expression) {
  if (expression === 'window.__CODEX_DREAM_SKIN_STATE__?.usageOverlay?.request()') return JSON.parse(JSON.stringify(currentUsage));
  return vm.runInNewContext(expression, {window:{__CODEX_DREAM_SKIN_STATE__:{usageOverlay:{
    request:() => currentUsage, update:value => delivered.push(value),
  }}}});
}};
const liveReader = {watch(threadId, onSnapshot) {
  const subscription = {threadId, closed:false, onSnapshot,
    async refresh() {await onSnapshot({threadId,totalTokens:42});}, close() {this.closed = true;}};
  subscriptions.push(subscription);
  return subscription;
}};
const liveOverlay = watchUsageOverlay(liveSession, liveReader);
try {
  await until(() => delivered.length === 1);
  await delay(550);
  assert.equal(subscriptions.length, 1, 'Repeated CDP-serialized requests must retain the active file subscription.');
  currentUsage = {...currentUsage, threadId:'thread-b'};
  await until(() => subscriptions.length === 2 && delivered.at(-1)?.threadId === 'thread-b');
  assert.equal(subscriptions[0].closed, true, 'Switching threads closes the old exact-file watcher.');
  const afterSwitch = delivered.length;
  // Replace the composer before the bridge's next poll. The same thread ID is insufficient.
  currentUsage = {...currentUsage, installation:'replacement'};
  await subscriptions[1].onSnapshot({threadId:'thread-b',totalTokens:999});
  assert.equal(delivered.length, afterSwitch, 'A delayed snapshot cannot update a replacement composer for the same thread.');
  await subscriptions[0].onSnapshot({threadId:'thread-a',totalTokens:999});
  assert.equal(delivered.length, afterSwitch, 'A late callback cannot publish another thread’s usage.');
  currentUsage = {...currentUsage, visible:false};
  await subscriptions[1].onSnapshot({threadId:'thread-b',totalTokens:100});
  assert.equal(delivered.length, afterSwitch, 'Hidden renderers must reject in-flight pushes.');
  await until(() => subscriptions[1].closed);
  currentUsage = {...currentUsage, visible:true};
  await until(() => subscriptions.length === 3);
  currentUsage = {...currentUsage, installation:'two'};
  await until(() => subscriptions.length === 4);
  assert.equal(subscriptions[2].closed, true, 'Reinjection must refresh even when the thread is unchanged.');
} finally { liveOverlay.close(); }
assert.equal(subscriptions.at(-1).closed, true, 'Disposing the host bridge closes its file watcher.');

function bridgeFixture() {
  let elapsed = 0;
  let wall = 1000000;
  let timer = null;
  const state = { probeError: false, pushError: false, readError: false, visible: true, pushes: 0, refreshes: 0, closes: 0 };
  const subscriptions = [];
  const session = {
    closed: false,
    async evaluate() {
      if (state.probeError) throw new Error('Fixture renderer timeout');
      return { visible: state.visible, threadId: 'thread-a', installation: 'stable' };
    },
    close() { this.closed = true; state.closes += 1; },
  };
  const reader = { watch(threadId, onSnapshot) {
    const active = { closed: false,
      async refresh(force) {
        assert.equal(force, true);
        state.refreshes += 1;
        if (state.readError) throw new Error('Fixture file unavailable');
        await onSnapshot({ threadId, totalTokens: 42 });
      },
      close() { this.closed = true; },
    };
    subscriptions.push(active);
    return active;
  } };
  const start = vm.runInNewContext(`(${watchUsageOverlay.toString()})`, {
    Date: { now: () => wall }, performance: { now: () => elapsed },
    setTimeout(callback, delay) { assert.equal(delay, 250); timer = callback; return 1; },
    clearTimeout() { timer = null; },
    async sendUsageSnapshot() {
      if (state.pushError) throw new Error('Fixture delivery timeout');
      state.pushes += 1;
    },
  });
  const bridge = start(session, reader);
  return { state, session, subscriptions, bridge,
    async settle() { await new Promise(setImmediate); },
    async advance(milliseconds, wallChange = milliseconds) {
      elapsed += milliseconds;
      wall += wallChange;
      assert.ok(timer, 'The bridge must retain one scheduled probe while connected.');
      const tick = timer;
      timer = null;
      await tick();
    },
  };
}

const rollback = bridgeFixture();
await rollback.settle();
assert.equal(rollback.state.pushes, 1);
await rollback.advance(5000, -3600000);
assert.equal(rollback.state.pushes, 2, 'A backwards system-clock change must not suppress the five-second heartbeat.');
assert.equal(rollback.subscriptions.length, 1, 'A clock change must reuse the active exact-file subscription.');
rollback.bridge.close();

const pausedPage = bridgeFixture();
await pausedPage.settle();
pausedPage.state.visible = false;
await pausedPage.advance(250);
assert.equal(pausedPage.subscriptions[0].closed, true);
await pausedPage.advance(16000);
assert.equal(pausedPage.subscriptions.length, 1, 'Intentional hidden time does not recreate a subscription');
assert.equal(pausedPage.state.pushes, 1, 'Hidden time does not fabricate heartbeat acknowledgments');
pausedPage.state.visible = true;
await pausedPage.advance(250);
assert.equal(pausedPage.subscriptions.length, 2, 'Returning immediately resubscribes the exact thread');
assert.equal(pausedPage.state.pushes, 2, 'The new subscription immediately delivers a genuine snapshot');
pausedPage.bridge.close();

const transient = bridgeFixture();
await transient.settle();
transient.state.probeError = true;
await transient.advance(250);
transient.state.probeError = false;
await transient.advance(250);
transient.state.probeError = true;
await transient.advance(250);
await transient.advance(250);
assert.equal(transient.session.closed, false, 'Successful probes reset the consecutive failure count.');
transient.state.probeError = false;
transient.state.pushError = true;
await transient.advance(5000);
transient.state.pushError = false;
await transient.advance(5000);
assert.equal(transient.state.pushes, 2, 'A failed delivery must retry the unchanged snapshot at the next heartbeat.');
assert.equal(transient.subscriptions.length, 1, 'A transient delivery failure retains the active subscription.');
transient.state.readError = true;
for (let i = 0; i < 3; i += 1) await transient.advance(5000);
assert.equal(transient.session.closed, false, 'A file-read failure must not restart the CDP connection.');
transient.bridge.close();

for (const failure of ['probeError', 'pushError']) {
  const failed = bridgeFixture();
  await failed.settle();
  failed.state[failure] = true;
  for (let i = 0; i < 3; i += 1) await failed.advance(failure === 'probeError' ? 250 : 5000);
  assert.equal(failed.session.closed, true, 'Repeated renderer failures must release the stale CDP socket for reconnection.');
  assert.equal(failed.state.closes, 1, 'Recovery closes only the bridge socket once.');
  assert.equal(failed.subscriptions[0].closed, true, 'Reconnect recovery must dispose the old file watcher.');
  const recovered = bridgeFixture();
  await recovered.settle();
  assert.equal(recovered.state.pushes, 1, 'A rebuilt bridge must hydrate the existing conversation without another token event.');
  recovered.bridge.close();
}
console.log('PASS: Usage heartbeats survive clock changes and transient failures; repeated renderer failures reconnect the CDP socket.');

const selectors = {
  codex: ['main[data-app-shell-main-surface]:not([data-app-shell-active-page="false"] *)', 'aside.app-shell-left-panel'],
  work: ['main#main #thread', '#prompt-textarea'],
  dot: ['.codex-avatar-root', '[data-avatar-overlay-native-surface-id="composer"]'],
};
const fixture = (url, markers) => ({
  location: new URL(url), URLSearchParams, window: {},
  document: {documentElement:{}, body:{}, querySelector: selector => markers.includes(selector) ? {} : null},
  setTimeout() {throw new Error('A recognized surface must install immediately');}, clearTimeout() {},
});
for (const [kind, url] of [
  ['codex', 'app://-/index.html'],
  ['work', 'https://chatgpt.com/?source=codex_app_embedded'],
  ['dot', 'app://-/index.html?initialRoute=%2Favatar-overlay'],
]) {
  const context = fixture(url, selectors[kind]);
  assert.equal(vm.runInNewContext(`(${detectSurface.toString()})()`, context), kind);
  context.window.top = context.window;
  vm.runInNewContext(earlyPayloadFor('window.installed = true', 'fixture'), context);
  assert.equal(context.window.installed, true);
}
for (const [url, markers] of [
  ['https://example.com/', selectors.codex],
  ['https://chatgpt.com.evil.example/', selectors.work],
  ['app://-/detached-window.html', []],
  ['app://-/index.html', [selectors.codex[0]]],
  ['app://-/index.html?initialRoute=%2Favatar-overlay', [selectors.dot[0]]],
]) assert.equal(vm.runInNewContext(`(${detectSurface.toString()})()`, fixture(url, markers)), null);

const target = {id:'fixture', type:'webview', url:'https://chatgpt.com/?source=codex_app_embedded',
  webSocketDebuggerUrl:'ws://127.0.0.1:9335/devtools/page/fixture'};
assert.equal(isValidCdpTarget(target, 9335), true);
for (const invalid of [
  {...target, url:'https://chatgpt.com.evil.example/'},
  {...target, url:'http://chatgpt.com/'},
  {...target, url:'https://user@chatgpt.com/'},
  {...target, type:'iframe'},
  {...target, type:'page'},
  {...target, webSocketDebuggerUrl:'ws://example.com:9335/devtools/page/fixture'},
  {...target, webSocketDebuggerUrl:'ws://127.0.0.1:9336/devtools/page/fixture'},
  {...target, webSocketDebuggerUrl:'ws://127.0.0.1:9335/devtools/page/different'},
]) assert.equal(isValidCdpTarget(invalid, 9335), false);
const theme = {id:'fixture', video:'original.mp4', videoKey:'original-key', maskOpacity:0.62};
for (const [opacity,decoded,clipped] of [[0.62,true,true],[0.3,true,true],[0.62,false,true],[0.62,true,false]]) {
  let calls = 0;
  const session = {async evaluate(expression) {
    assert.doesNotThrow(() => new vm.Script(expression), 'The browser verification expression must parse.');
    return {pass:true, surface:'dot', themeId:theme.id, videoKey:theme.videoKey,
      video:{decoded,currentTime:++calls/10,suspended:false}, dotClipVerified:clipped,
      wallpaperLayout:false, dotCards:[{video:true,poster:false,opacity}]};
  }};
  const result = await waitForVerifiedSession(session, 600, theme, true);
  assert.equal(result.pass, opacity === 0.62 && decoded && clipped,
    'Dot video requires real decoded progress, the selected mask and clipping to every visible card.');
}
console.log('PASS: Codex, embedded Work and Dot are detected; auxiliary and foreign surfaces stay untouched.');

for (const [hidden, opacity, expected] of [[true, 0.62, true], [false, 0.62, false], [true, 0.3, false]]) {
  const session = {async evaluate() {
    return {pass:true, surface:'codex', themeId:theme.id, videoKey:theme.videoKey,
      startupFrames:{documentHidden:hidden}, video:{suspended:true, decoded:false},
      wallpaperLayout:true, wallpaperMask:{opacity}};
  }};
  const result = await waitForVerifiedSession(session, 250, theme, true);
  assert.equal(result.pass, expected, 'Hidden Codex may defer the first frame, but visible frames and saved masks are required.');
}

for (const hostHidden of [true, false]) {
  const session = {async evaluate(expression) {
    assert.doesNotThrow(() => new vm.Script(expression));
    return {pass:true, surface:'work', themeId:theme.id, videoKey:theme.videoKey,
      video:{hostHidden, suspended:true, decoded:false}, wallpaperLayout:false};
  }};
  const result = await waitForVerifiedSession(session, 250, theme, true);
  assert.equal(result.pass, hostHidden, 'Only an explicitly hidden embedder may defer its first video frame.');
}

const version = (await fs.readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
for (const hidden of [true, false]) for (const cardVisible of [true, false]) for (const prepare of [true, false]) {
  const bounds = {x:10,y:10,left:10,top:10,right:90,bottom:40,width:80,height:30};
  const card = {checkVisibility:() => true, getBoundingClientRect:() => bounds};
  const video = {getBoundingClientRect:() => ({...bounds,width:0,height:0})};
  let opacity = 0.62;
  const session = {async evaluate(expression) {
    return vm.runInNewContext(expression, {
      window:{__CODEX_DREAM_SKIN_STATE__:{surface:'dot',version,themeId:theme.id,videoKey:theme.videoKey,
        videoStatus:() => ({suspended:true,decoded:false,ready:false,currentTime:0,cardsVisible:cardVisible})}},
      document:{hidden,body:{},
        documentElement:{classList:{contains:() => true},scrollWidth:100,clientWidth:100,scrollHeight:100,clientHeight:100,
          getAttribute:() => null},
        querySelector:() => null, querySelectorAll:selector => cardVisible && selector.includes('data-avatar-overlay-native-surface-id') ? [card] : [],
        getElementById:id => id === 'codex-dream-skin-video' ? video : id === 'codex-dream-skin-style' ? {} : null},
      getComputedStyle:(node,pseudo) => ({content:'none',display:'block',visibility:'visible',pointerEvents:'none',
        backgroundColor:'rgba(0, 0, 0, 0)',clipPath:'none',
        backgroundImage:node === card && !pseudo ? `linear-gradient(rgba(0, 0, 0, ${opacity}), black), url(blob:poster)` : 'none'}),
      innerWidth:100,innerHeight:100,
    });
  }};
  const result = await waitForVerifiedSession(session, 250, theme, prepare);
  assert.equal(result.pass, hidden,
    'A hidden suspended Dot may retain its poster or empty card layout without blocking main-window Apply or startup.');
  if (hidden && cardVisible && !prepare) {
    opacity = 0.3;
    assert.equal((await waitForVerifiedSession(session, 250, theme)).pass, false,
      'Hidden Dot still verifies the selected mask depth.');
  }
}
console.log('PASS: hidden suspended Dot defers video decoding and clipping; visible Dot and saved masks remain verified.');

const messagingSelector = selectors.codex[0] + ' .messaging-root.messaging-embedded, ' +
  selectors.codex[0] + ' .messaging-root.messaging-embedded .thread-pane';
for (const blockedLayer of [-1, 0, 1, 2, 3, 'image']) {
  const clearStyle = {backgroundColor:'rgba(0, 0, 0, 0)', backgroundImage:'none', pointerEvents:'none'};
  const node = {getBoundingClientRect: () => ({x:0, y:0, width:100, height:100}), querySelector:() => null, style:clearStyle};
  const layers = Array.from({length:4}, (_, index) => ({style:{...clearStyle,
    ...(index === blockedLayer ? {backgroundColor:'rgb(24, 24, 24)'} : {}),
    ...(blockedLayer === 'image' && index === 3 ? {backgroundImage:'linear-gradient(black, black)'} : {}),
  }}));
  const session = {async evaluate(expression) {
    return vm.runInNewContext(expression, {
      innerWidth:100, innerHeight:100,
      window:{__CODEX_DREAM_SKIN_STATE__:{surface:'codex', version, themeId:'messaging', wallpaper:true}},
      getComputedStyle:(element, pseudo) => pseudo ? {backgroundColor:'rgba(0, 0, 0, 0.62)',
        backgroundImage:'none', position:'fixed', top:'0px', right:'0px', bottom:'0px', left:'0px', pointerEvents:'none'} : element.style,
      document:{body:node, documentElement:{classList:{contains:() => true},
        scrollWidth:100, clientWidth:100, scrollHeight:100, clientHeight:100},
        querySelector:selector => selectors.codex.includes(selector) ? node : null,
        querySelectorAll:selector => {
          if (selector.includes("data-app-shell-header-layout")) return [];
          assert.equal(selector, messagingSelector); return layers;
        },
        getElementById:id => ['codex-dream-skin-style', 'codex-dream-skin-chrome'].includes(id) ? node : null},
    });
  }};
  const result = await waitForVerifiedSession(session, 250, {id:'messaging', maskOpacity:0.62});
  assert.equal(result.wallpaperMask.messagingClear, blockedLayer === -1);
  assert.equal(result.pass, blockedLayer === -1,
    'Native Your dot verification must reject every opaque inner messaging surface, including background images.');
}

// Missing headers are a coverage gap; painted header layers must fail verification.
for (const blocked of ['none', 'background', 'before', 'after', 'blur', 'unused-pseudo', 'hidden', 'missing']) {
  const clearStyle = {backgroundColor:'rgba(0, 0, 0, 0)', backgroundImage:'none', backdropFilter:'none', pointerEvents:'none'};
  const header = {getBoundingClientRect:() => ({x:0,y:0,width:blocked === 'hidden' ? 0 : 100,height:40})};
  const node = {querySelector:() => null, style:clearStyle,
    getBoundingClientRect:() => ({x:0,y:0,width:100,height:100})};
  const session = {async evaluate(expression) {
    return vm.runInNewContext(expression, {
      innerWidth:100, innerHeight:100,
      window:{__CODEX_DREAM_SKIN_STATE__:{surface:'codex',version,themeId:'headers',wallpaper:true}},
      getComputedStyle:(element, pseudo) => {
        if (element === header) return {...clearStyle, content:pseudo ? '""' : 'normal',
          ...((blocked === 'background' && !pseudo) || (blocked === 'before' && pseudo === '::before')
            ? {backgroundColor:'rgb(24, 24, 24)'} : {}),
          ...(blocked === 'after' && pseudo === '::after' ? {backgroundImage:'linear-gradient(black, transparent)'} : {}),
          ...(blocked === 'blur' && !pseudo ? {backdropFilter:'blur(12px)'} : {}),
          ...(blocked === 'unused-pseudo' && pseudo ? {content:'none',backgroundColor:'rgb(24, 24, 24)'} : {}),
        };
        return pseudo ? {...clearStyle, backgroundColor:'rgba(0, 0, 0, 0.62)',
          position:'fixed',top:'0px',right:'0px',bottom:'0px',left:'0px'} : element.style;
      },
      document:{body:node,documentElement:{classList:{contains:() => true},
        scrollWidth:100,clientWidth:100,scrollHeight:100,clientHeight:100},
        querySelector:selector => selectors.codex.includes(selector) ? node : null,
        querySelectorAll:selector => selector.includes('data-app-shell-header-layout') && blocked !== 'missing' ? [header] : [],
        getElementById:id => ['codex-dream-skin-style','codex-dream-skin-chrome'].includes(id) ? node : null},
    });
  }};
  const result = await waitForVerifiedSession(session, 250, {id:'headers',maskOpacity:0.62});
  assert.equal(result.pass, ['none','unused-pseudo','hidden','missing'].includes(blocked),
    `Utility header verification must reject a painted ${blocked} layer.`);
  assert.equal(result.softNotes.utilityHeaderNotPresent, ['hidden','missing'].includes(blocked),
    'A missing/hidden header must be reported as untested, not as a verified transparent header.');
}
console.log('PASS: native utility header backgrounds, gradients, pseudo layers and blur are verified without reading page content.');

for (const catchesUp of [true, false]) {
  let probes = 0;
  const session = {async evaluate() {
    return {pass:true,surface:'codex',themeId:'style-update',videoKey:null,
      styleRevision:++probes > 1 && catchesUp ? 'current' : 'previous'};
  }};
  const result = await waitForVerifiedSession(session, catchesUp ? 1200 : 250,
    {id:'style-update'}, false, 'current');
  assert.equal(result.pass, catchesUp, 'Verification waits for the current CSS and fails when stale CSS never updates.');
  assert.equal(result.styleMatches, catchesUp);
  if (catchesUp) assert.equal(probes, 2, 'A healthy previous stylesheet cannot end verification before the new CSS arrives.');
}

const injectorSource = (await fs.readFile(new URL('../scripts/injector.mjs', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const oneShotStart = injectorSource.indexOf('async function runOneShot(');
const oneShotFunction = injectorSource.slice(oneShotStart, injectorSource.indexOf('\n}\n', oneShotStart) + 2);
for (const mode of ['verify', 'once']) for (const reload of [false, true]) {
  let publications = 0;
  let writes = 0;
  let reloads = 0;
  const waits = [];
  const oneShot = vm.runInNewContext(`(${oneShotFunction})`, {
    TokenUsageReader: class {}, SKIN_VERSION:'fixture',
    connectCodexTargets:async () => [{target:{id:'fixture'},session:{close() {}, async send(method) {
      assert.equal(method, 'Page.reload');
      reloads += 1;
    }},probe:{surface:'codex'}}],
    loadVerificationExpectation:async () => {assert.equal(mode, 'verify'); return {theme:{}};},
    loadPayload:async () => {assert.equal(mode, 'once'); return {theme:{}};},
    applyToSession:async () => {writes += 1;},
    updateUsageOverlay:async () => {publications += 1;},
    waitForVerifiedSession:async () => ({pass:true}),
    setTimeout:(callback, delay) => {waits.push(delay); callback();}, console:{log() {}}, process:{},
  });
  await oneShot({mode, reload});
  assert.equal(reloads, Number(reload));
  assert.deepEqual(waits, reload ? [1600] : [], 'Apply can verify readiness immediately after the theme handoff.');
  assert.equal(writes, mode === 'once' ? 1 + Number(reload) : 0,
    'Verify, including reload, must not overwrite an in-flight change with a saved theme snapshot.');
  assert.equal(publications, mode === 'once' ? 1 : 0,
    'Verify must observe host heartbeats without masking a failed daemon by publishing usage itself.');
}
for (const hidden of [true, false]) for (const availability of ['waiting', 'ready', 'reconnecting']) for (const received of [null, 123]) {
  const session = {async evaluate() {
    return {pass:true,themeId:'usage-check',videoKey:null,startupFrames:{documentHidden:hidden},
      usageOverlay:{mounted:true,availability,lastReceivedAt:received}};
  }};
  const result = await waitForVerifiedSession(session, 250, {id:'usage-check'});
  assert.equal(result.usageDeferred, hidden);
  assert.equal(result.pass, hidden || (received !== null && availability !== 'reconnecting'), 'Only an intentionally hidden page may defer independent usage delivery.');
}
console.log('PASS: verification observes independent usage delivery and rejects a reconnecting row.');
