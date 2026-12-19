/**
 * Runnable check for the client bundle: it must register one factory under the
 * package id, expose the pure quote and naming seams, register the side-chat
 * page type (one page per side chat, plus its guide entry and tab chip), and
 * render the pending panel for both a menu-opened and a guide-opened page.
 * Run: node check.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8');
const loads = [];

const storage = new Map();
/** `storage` listeners: what another tab's localStorage write would reach. */
const storageListeners = [];
globalThis.window = {
  addEventListener: (type, fn) => { if (type === 'storage') storageListeners.push(fn); },
  removeEventListener() {},
  __ModuleLoader__: { load: (spec) => loads.push(spec) },
  localStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: (key) => { storage.delete(key); },
    key: (index) => Array.from(storage.keys())[index] ?? null,
    get length() { return storage.size; },
  },
};
globalThis.document = {
  querySelector: () => null,
  // A template keeps its markup as is here; the real parse runs in a browser.
  createElement: (tag) => (tag === 'template'
    ? { innerHTML: '', content: { querySelectorAll: () => [] } }
    : { dataset: {}, remove() {}, setAttribute() {}, append() {}, textContent: '' }),
  head: { append() {} },
  body: { append() {} },
  addEventListener() {},
  removeEventListener() {},
};

// The session-list order runs in the browser; here it only has to install and stop.
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

new Function(source)();

assert.equal(loads.length, 1, 'exactly one module registration');
assert.equal(loads[0].id, 'dsh-annotate-sidechat', 'factory id is the package name');

const subscribed = new Set();
const React = {
  Fragment: 'fragment',
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: () => ({ current: null }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  // Every source a render subscribes to, so a check can see what redraws a page.
  useSyncExternalStore: (subscribe, getSnapshot) => { subscribed.add(subscribe); return getSnapshot(); },
};

const plugin = loads[0].factory((name) => {
  if (name !== 'react') throw new Error(`unexpected runtime import: ${name}`);
  return React;
});

/** Depth-first search of a rendered tree. */
function find(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, predicate);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (typeof node.type === 'string' && predicate(node)) return node;
  return find(node.children, predicate);
}

// ── the quote the two menu entries carry ────────────────────────────────────
const { locationLine, quoteText, draftQuote, appendDraft, nextDraft, sideChatTitle, nextSideChatIndex } = plugin.__test;

assert.equal(
  locationLine({ part: 'response', turn: 3, block: 'list item 16', anchor: 'list item "Node 18 or later"' }),
  "Quoted from the assistant's reply (turn 3, in list item \"Node 18 or later\"):",
  'a text anchor names the spot; the menu\'s block count stays out',
);
assert.equal(locationLine({ part: 'reasoning', turn: 4 }), "Quoted from the assistant's reasoning (turn 4):");
assert.equal(locationLine({}), "Quoted from the assistant's reply:");

const quote = quoteText({ text: 'alpha\nbeta', turn: 1, block: 'paragraph 1' });
assert.equal(quote, "Quoted from the assistant's reply (turn 1):\n> alpha\n> beta");
for (const banned of ['针对这段回复', '我的注解']) assert.ok(!quote.includes(banned), `quote still carries "${banned}"`);
assert.ok(quoteText({ text: 'x', turn: 2 }).startsWith('Quoted from '), 'an untitled selection still names its reply');
const long = quoteText({ text: 'a'.repeat(400), turn: 1 });
assert.ok(long.endsWith('> ' + 'a'.repeat(400)), 'a long selection is quoted whole');
assert.ok(!long.includes('…'), 'a long selection is never elided');

assert.equal(appendDraft('', 'q'), 'q', 'an empty draft takes the quote alone');
assert.equal(appendDraft('   ', 'q'), 'q', 'a blank draft takes the quote alone');
assert.equal(appendDraft('typed', 'q'), 'typed\n\nq', 'existing text keeps one blank line before the quote');

// DSH 0.2.0's composer is a plain string; from 0.2.1 it holds reference chips
// in a semantic document, which the quote must extend rather than flatten.
const plainInput = { state: { getSnapshot: () => ({ draft: 'typed' }) } };
assert.equal(nextDraft(plainInput, 'q'), 'typed\n\nq', 'a 0.2.0 composer gets the appended string');
const fileRef = { source: 'file', ref: 'notes.md', offset: 8, length: 9 };
const chipInput = {
  draftSnapshot: { text: 'Look at @notes.md', references: [fileRef] },
  state: { getSnapshot: () => ({ draft: 'Look at @notes.md' }) },
};
assert.deepEqual(
  nextDraft(chipInput, 'q'),
  { text: 'Look at @notes.md\n\nq', references: [fileRef] },
  'a 0.2.1 composer keeps its reference chips under the appended quote',
);

// What lands in either composer: both menu entries share it, and it ends on a
// fresh line so the caret waits for the user's own words.
assert.equal(draftQuote({ text: 'x', turn: 2 }), quoteText({ text: 'x', turn: 2 }) + '\n\n');
assert.ok(draftQuote({ text: 'x' }).endsWith('> x\n\n'), 'the composer draft ends with a blank line');

// ── naming: <tab label>·<main chat title>, e.g. ↳S1·… ──────────────────────
assert.equal(sideChatTitle('↳S1', 'Fix the login timeout', '/tmp/repo'), '↳S1·Fix the login timeout');
assert.equal(sideChatTitle('↳侧2', '   ', '/tmp/my-repo'), '↳侧2·my-repo', 'no title falls back to the directory');
assert.equal(sideChatTitle('↳S3', '', ''), '↳S3', 'no title and no directory leaves the label');

// ── the fold boundary finds this side chat's own first message ─────────────
// Every quote opens with the same location line, so an inherited message that
// quoted the same spot looks alike for ~60 characters.
const { ownMessageIndex } = plugin.__test;
const row = (kind, turn, text) => ({
  getAttribute: (name) => ({ 'data-chat-flow-kind': kind, 'data-chat-turn': String(turn) })[name] ?? null,
  textContent: text,
});
const sent = draftQuote({ text: 'The first point is the cache', turn: 3, block: 'paragraph 2' }) + 'why?';
const earlier = draftQuote({ text: 'The first point is the cache', turn: 3, block: 'paragraph 2' }) + 'explain more';
const rows = [row('user', 3, earlier), row('assistant-step', 3, 'answer'), row('user', 5, sent)];
assert.equal(ownMessageIndex(rows, sent, 4), 2, 'an inherited quote of the same spot is never the cut');
assert.equal(ownMessageIndex(rows, sent, null), 2, 'without a turn boundary the longer needle still tells them apart');
assert.equal(ownMessageIndex(rows, 'not on the page', 4), -1, 'a message not on the page is not found');

// The fork point is the last event the child copied verbatim. Both sessions keep
// numbering after it, so when the main chat was mid-turn at the fork its turn-3
// events share seqs with the side chat's own turn 3; those are not inherited.
const { inheritedTurnBoundary } = plugin.__test;
const ev = (seq, type, time, data) => ({ type: 'event', event: { seq, type, time, data } });
const shared = [ev(4, 'turn/start', 10, { turn: 1 }), ev(42, 'turn/start', 20, { turn: 2 }), ev(49, 'turn/end', 30, { turn: 2 })];
const windows = {
  main: [...shared, ev(50, 'agent/inbox/spliced', 40, {}), ev(51, 'turn/start', 41, { turn: 3 }), ev(53, 'step/start', 42, { turn: 3 })],
  side: [...shared, ev(50, 'session/end-seed', 30, { inherited: true }), ev(51, 'session/title', 90, {}), ev(53, 'turn/start', 91, { turn: 3 })],
};
const windowCtx = { sessions: { binding: (id) => ({ eventSource: { getSnapshot: () => ({ entries: windows[id] }) } }) } };
assert.equal(inheritedTurnBoundary(windowCtx, 'main', 'side'), 2, 'seqs the main chat wrote after the fork are not inherited');

// A page that stored the old, wrong boundary is corrected when it opens its chat,
// holding the main chat only for that read; one that cannot be told is left alone.
const { recheckBoundary } = plugin.__test;
let parentHeld = 0;
const recheckCtx = {
  ...windowCtx,
  sessions: { ...windowCtx.sessions, retain: () => { parentHeld += 1; return { ready: Promise.resolve(), release: () => { parentHeld -= 1; } }; } },
  get: () => undefined,
};
const page = { id: 'p', parentId: 'main', childId: 'side', boundaryTurn: 3 };
const pageStore = { get: () => page, patch: (_id, next) => Object.assign(page, next), tabOfId: () => undefined };
await recheckBoundary(recheckCtx, pageStore, 'p', { ready: Promise.resolve() });
assert.equal(page.boundaryTurn, 2, 'a stored boundary past the fork is corrected');
assert.equal(parentHeld, 0, 'the main chat is let go after the read');
page.childId = 'unknown';
page.boundaryTurn = 3;
await recheckBoundary({ ...recheckCtx, sessions: { ...recheckCtx.sessions, binding: () => undefined } }, pageStore, 'p', { ready: Promise.resolve() });
assert.equal(page.boundaryTurn, 3, 'a boundary that cannot be told keeps the stored one');

// ── where a selected reply can be quoted to ────────────────────────────────
// A fake element answers `closest` for any selector naming one of its marks.
class FakeElement {
  constructor(attrs = {}) { this.attrs = attrs; this.marks = {}; }
  closest(selector) {
    const mark = Object.keys(this.marks).find((name) => selector.includes(name));
    return mark === undefined ? null : this.marks[mark];
  }
  hasAttribute(name) { return name in this.attrs; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  querySelector() { return null; }
}
globalThis.Element = FakeElement;
const { stepOf, Overlay } = plugin.__test;
const stepIn = ({ side, ours = false, sidebar = false, streaming = false } = {}) => {
  const step = new FakeElement(streaming ? { 'data-streaming': '' } : {});
  step.marks['assistant-step'] = step;
  if (side !== undefined) step.marks['data-dsh-sidechat-child'] = new FakeElement({ 'data-dsh-sidechat-child': side });
  if (ours) step.marks['data-dsh-annotate-sidechat'] = new FakeElement();
  if (sidebar) step.marks['data-sidebar-right'] = new FakeElement();
  return step;
};
assert.equal(stepOf(stepIn()).side, '', 'a main chat reply quotes to the main chat or a side chat');
assert.equal(stepOf(stepIn({ side: 'child-9', ours: true, sidebar: true })).side, 'child-9',
  'a reply inside a sent side chat quotes into that side chat');
assert.equal(stepOf(stepIn({ ours: true, sidebar: true })), null, 'a pending page\'s copied rows are not quotable');
assert.equal(stepOf(stepIn({ sidebar: true })), null, 'any other sidebar chat is not quotable');
assert.equal(stepOf(stepIn({ side: '', ours: true, sidebar: true })), null, 'a body with no child is not quotable');
assert.equal(stepOf(stepIn({ side: 'child-9', ours: true, sidebar: true, streaming: true })), null,
  'a reply still being written is not quotable');

const menuOf = (pending, sent) => Overlay({
  t: (key) => key,
  store: { subscribe: () => () => {}, getSnapshot: () => ({ pending, error: '' }) },
  toMain: (selection) => sent.push(['main', selection]),
  toSide: (selection) => sent.push(['side', selection]),
  toChat: (selection) => sent.push(['chat', selection]),
  sideIndex: (childId) => (childId === 'child-9' ? 3 : 0),
});
const buttonsOf = (tree) => find(tree, (node) => String(node.props.className).split(' ').includes('dsh-note-menu')).children
  .filter((node) => node !== null && node !== undefined && node.type === 'button');
const rect = { left: 0, bottom: 0 };
const sentTo = [];
const inSide = buttonsOf(menuOf({ text: 'x', rect, side: 'child-9' }, sentTo));
assert.deepEqual(inSide.map((button) => button.children[1]), ['action.toChat'], 'a side chat offers Send to chat alone');
assert.deepEqual(inSide.map((button) => button.children[0].children[0]), ['S'], 'led by the key that sends it');
inSide[0].props.onClick();
assert.equal(sentTo[0][0], 'chat', 'Send to chat sends the quote to that chat');
assert.equal(sentTo[0][1].side, 'child-9', 'with the side chat it was selected in');
{
  const destOf = (side) => find(menuOf({ text: 'x', rect, side }, []), (node) => node.props.className === 'dsh-note-dest');
  assert.equal(destOf('child-9').children[0], 'sideChat.chip', 'a side chat\'s menu names the side chat it reaches');
  assert.equal(destOf('child-0'), undefined, 'unless no page holds it');
  assert.match(source, /\.dsh-note-menu \{[^}]*\}\n\.dsh-note-menu-spread \{[^}]*gap: 16px/, 'its gap rule comes after the base one');
}
const mainMenu = menuOf({ text: 'x', rect, side: '', turn: 3, block: 'paragraph 2' }, []);
assert.deepEqual(buttonsOf(mainMenu).map((button) => button.children[1]),
  ['action.toMain', 'action.toSide'], 'the main chat keeps its two items');
assert.deepEqual(buttonsOf(mainMenu).map((button) => button.children[0].children[0]), ['M', 'S'],
  'each led by its own key chip');
const band = find(mainMenu, (node) => node.props.className === 'dsh-note-where');
assert.equal(band.children[1].children[0], 'where.turn · where.paragraph · where.chars',
  'the card names where the selection sits');
assert.equal(band.props.title, band.children[1].children[0], 'and hovering it shows that line in full');
assert.match(source, /\.dsh-note-where \{[^}]*width: 0; min-width: 100%;/, 'the band never widens the card');
assert.match(source, /\.dsh-note-whereText \{[^}]*text-overflow: ellipsis;/, 'it ends in an ellipsis instead');

// ── the menu's location line and its keys ──────────────────────────────────
const { whereLabel, menuKey } = plugin.__test;
const tWhere = (key, extra) => (extra === undefined ? key : `${key}${JSON.stringify(extra)}`);
assert.equal(whereLabel({ text: '缓存命中', turn: 3, block: 'paragraph 2' }, tWhere),
  'where.turn{"turn":3} · where.paragraph{"n":2} · where.chars{"chars":4}', 'turn, block and length, in that order');
assert.equal(whereLabel({ text: 'ab', part: 'reasoning', turn: 4, block: 'code block 1' }, tWhere),
  'where.turn{"turn":4} · where.reasoning · where.code block{"n":1} · where.chars{"chars":2}',
  'the thinking block and a multi-word block kind are named');
assert.equal(whereLabel({ text: 'x' }, tWhere), 'where.chars{"chars":1}', 'an unplaced selection still gives its length');

// ── the quote's anchor: only for a passage its reply repeats ──────────────
{
  const { anchorOf } = plugin.__test;
  /** A tiny element tree: tag, own text, children. */
  class Tag {
    constructor(tag, text = '', children = []) {
      Object.assign(this, { tagName: tag.toUpperCase(), text, children, parentElement: null });
      for (const child of children) child.parentElement = this;
    }
    get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
    *walk() { yield this; for (const child of this.children) yield* child.walk(); }
    matches(selector) { return selector.split(',').some((part) => part.trim() === this.tagName.toLowerCase()); }
    querySelectorAll(selector) { return [...this.walk()].slice(1).filter((each) => each.matches(selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    closest(selector) {
      for (let at = this; at !== null; at = at.parentElement) if (at.matches(selector)) return at;
      return null;
    }
    cloneNode() { return new Tag(this.tagName, this.text, this.children.map((child) => child.cloneNode())); }
    remove() { this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); }
  }
  const node = new Tag('li', 'Node 18 or later, on macOS or Linux');
  const browser = new Tag('li', 'A browser');
  const pre = new Tag('pre', '', [new Tag('button', 'Copy'), new Tag('code', 'npm install dsh-annotate-sidechat')]);
  const td = new Tag('td', '18');
  const step = new Tag('div', '', [
    new Tag('ul', '', [node, new Tag('li', 'Python 3.11 or later, then install the tools'), browser, new Tag('li', 'A browser')]),
    pre,
    new Tag('table', '', [
      new Tag('thead', '', [new Tag('tr', '', [new Tag('th', 'Tool'), new Tag('th', 'Minimum')])]),
      new Tag('tbody', '', [new Tag('tr', '', [new Tag('td', 'Node'), td])]),
    ]),
  ]);
  assert.equal(anchorOf(step, node, 'macOS'), undefined, 'a passage the reply holds once is its own anchor');
  assert.equal(anchorOf(step, node, 'or later'), 'list item "Node 18 or later, on mac…"',
    'a repeated passage names its block by the opening words');
  assert.equal(anchorOf(step, pre, 'install'), 'code block "npm install dsh-annotate…"', 'code chrome stays out of the anchor');
  assert.equal(anchorOf(step, td, '18'), 'table row "Node", column "Minimum"', 'a repeated cell names its row and column');
  assert.equal(anchorOf(step, browser, 'A browser'), undefined, 'a block that repeats whole has no words to tell it apart');
  assert.equal(anchorOf(step, null, 'Node'), undefined, 'a selection outside every block has no anchor');
}
const mainState = { pending: { side: '' } };
assert.equal(menuKey(mainState, 'm'), 'main', 'M sends to the main chat');
assert.equal(menuKey(mainState, 'S'), 'side', 'S sends to a side chat, either case');
assert.equal(menuKey(mainState, 'Enter'), undefined, 'Enter picks nothing when two entries compete');
assert.equal(menuKey(mainState, 'Escape'), 'cancel', 'Escape dismisses');
assert.equal(menuKey({ pending: { side: 'child-9' } }, 's'), 'chat', 'S sends inside a side chat');
assert.equal(menuKey({ pending: { side: 'child-9' } }, 'Enter'), undefined, 'and Enter is not offered there');
assert.equal(menuKey({ pending: { side: 'child-9' } }, 'm'), undefined, 'nor is M');
assert.equal(menuKey({ pending: { side: '' }, notice: {} }, 'Enter'), 'new', 'Enter answers the notice yes');
assert.equal(menuKey({ pending: { side: '' }, notice: {} }, 's'), undefined, 'the notice ignores the menu keys');
assert.equal(menuKey({ pending: null }, 'm'), undefined, 'no card, no keys');
assert.equal(menuKey(mainState, 'ь', 'KeyM'), 'main', 'a Russian layout\'s M key still sends to the main chat');
assert.equal(menuKey(mainState, 'ы', 'KeyS'), 'side', 'and its S key to a side chat');
assert.equal(menuKey(mainState, ',', 'KeyM'), undefined, 'AZERTY\'s comma on the QWERTY M position picks nothing');
assert.equal(menuKey(mainState, 'm', 'Semicolon'), 'main', 'while AZERTY\'s own M key works by its letter');
assert.match(source, /event\.key === 'Enter' && target instanceof Element\s*&& target\.closest\('button, a\[href\], \[role="button"\], summary'\) !== null\) return;/,
  'Enter on a focused button stays that button\'s');
assert.match(source, /if \(event\.ctrlKey \|\| event\.metaKey \|\| event\.altKey \|\| event\.shiftKey\) return;/,
  'a chord such as Cmd+C stays the host\'s');
assert.match(source, /target\.closest\('input, textarea, select'\) !== null \|\| target\.isContentEditable === true\)\) return;/,
  'typing in a field is never taken');
assert.match(source, /event\.key === 'Enter' && !event\.shiftKey && !event\.nativeEvent\.isComposing && event\.keyCode !== 229\)/,
  'Enter that confirms an IME word does not send the draft');

// ── a quote from a turn the open side chat was forked before ───────────────
const { staleQuote } = plugin.__test;
const forkedAt2 = { childId: 'child-9', boundaryTurn: 2, index: 1 };
assert.deepEqual(staleQuote({ turn: 4 }, forkedAt2), { turn: 4, fork: 2, index: 1 },
  'a quote from turn 4 is news to a side chat forked at turn 2');
assert.equal(staleQuote({ turn: 2 }, forkedAt2), null, 'a quote from a turn it inherited goes straight in');
assert.equal(staleQuote({}, forkedAt2), null, 'a quote with no turn number is not second-guessed');
assert.equal(staleQuote({ turn: 4 }, { ...forkedAt2, childId: null }), null, 'a pending page has no fork point yet');
assert.equal(staleQuote({ turn: 4 }, { ...forkedAt2, boundaryTurn: null }), null,
  'with no fork point on record or on screen, the quote is not second-guessed');

const noticeOf = (pending, notice, sent) => Overlay({
  t: (key) => key,
  store: { subscribe: () => () => {}, getSnapshot: () => ({ pending, error: '', notice }) },
  toMain: () => {}, toSide: () => {}, toChat: () => {},
  toNewSide: (selection) => sent.push(['new', selection]),
  cancel: () => sent.push(['cancel']),
});
const answered = [];
const noticeCard = noticeOf({ text: 'x', rect, side: '', turn: 4 }, { turn: 4, fork: 2, index: 1 }, answered);
assert.equal(noticeCard.props.role, 'alertdialog', 'the notice is announced as a question');
assert.ok(find(noticeCard, (node) => node.props.className === 'dsh-note-notice') !== undefined, 'it explains the situation');
const answers = buttonsOf(noticeCard);
assert.deepEqual(answers.map((button) => button.children[1]), ['action.cancel', 'action.toNewSide'],
  'it offers Cancel and a new side chat');
answers[1].props.onClick();
answers[0].props.onClick();
assert.deepEqual(answered.map((entry) => entry[0]), ['new', 'cancel'], 'each answer reaches its own action');
assert.equal(answered[0][1].turn, 4, 'the new side chat gets the quote that raised the notice');
assert.match(source, /const recompute = \(\) => \{\s*\/\/[^\n]*\n[^\n]*\n\s*if \(store\.getSnapshot\(\)\.notice !== undefined\) return;/,
  'a selection event never replaces a notice that waits for its answer');

// ── registration ────────────────────────────────────────────────────────────
const disposers = [];
const registered = [];
const slots = [];
const dictionaries = {};
const tabs = {
  register: (definition) => {
    registered.push(definition);
    return () => {};
  },
};
// `ctx.modelDirectories`: a session the test gave no directory has no scope.
const directories = new Map();
let modelService;
const bindings = {};
const retentions = {};
const models = {
  directoryFor: (sessionId) => {
    if (!directories.has(sessionId)) throw new Error(`session "${sessionId}" resolved no scope`);
    return directories.get(sessionId);
  },
};
const ctx = {
  effect: (fn) => {
    const dispose = fn();
    if (typeof dispose === 'function') disposers.push(dispose);
    return () => {};
  },
  inject: (deps, callback) => {
    const scope = { get: (name) => (name === 'sidebarRightTabs' ? tabs : (name === 'modelDirectories' ? models : undefined)) };
    const dispose = callback(scope);
    if (deps.includes('modelDirectories')) modelService = { withdraw: dispose, provide: () => callback(scope) };
    return () => {};
  },
  slots: {
    register: (options, component) => {
      slots.push({ options, component });
      return () => {};
    },
    inject: (_name, callback) => {
      const dispose = callback();
      return () => { if (typeof dispose === 'function') dispose(); };
    },
  },
  locale: {
    register: (namespace, dict) => { dictionaries[namespace] = dict; },
    bind: () => (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`),
  },
  sessions: {
    list: { getSnapshot: () => ({
      current: 'parent-1',
      ids: ['parent-1', 'child-1', 'child-2', 'child-3'],
      byId: {
        'parent-1': { id: 'parent-1', cwd: '/tmp/repo', title: 'Main chat title' },
        'child-1': { id: 'child-1', parentId: 'parent-1', title: 'sidechat-1-Main chat title' },
        'child-2': { id: 'child-2', parentId: 'parent-1', title: '↳侧2·Main chat title' },
        'child-3': { id: 'child-3', parentId: 'parent-1', title: '↳S3·Main chat title' },
      },
    }) },
    scope: () => undefined,
    // A session the test gave a model directory is retained: it has a binding.
    binding: (id) => (directories.has(id) ? (bindings[id] ??= { id }) : undefined),
    retainInfo: (id) => (retentions[id] ??= { subscribe: () => () => {}, getSnapshot: () => null }),
    retain: () => ({
      ready: Promise.resolve(),
      binding: { session: {} },
      release: () => {},
    }),
  },
  get: () => undefined,
};

plugin.apply(ctx);

assert.equal(registered.length, 1, 'one page type registered');
assert.equal(registered[0].kind, 'annotate-sidechat-note');
assert.equal(registered[0].multiple, true, 'each side chat is its own page');
assert.equal(registered[0].guide.length, 1, 'the guide offers the page, so it opens without a quote');
assert.equal(registered[0].guide[0].id, 'dsh-annotate-sidechat:note');
assert.equal(typeof registered[0].guide[0].title(), 'string');
assert.equal(typeof registered[0].guide[0].description(), 'string');

const zhKeys = Object.keys(dictionaries.annotateSidechat.zh).sort();
const enKeys = Object.keys(dictionaries.annotateSidechat.en).sort();
assert.deepEqual(zhKeys, enKeys, 'zh/en dictionaries cover the same keys');
assert.deepEqual([dictionaries.annotateSidechat.en['sideChat.chip'], dictionaries.annotateSidechat.zh['sideChat.chip']],
  ['↳S{index}', '↳侧{index}'], 'the tab label is what the side chat\'s title starts with');
for (const key of ['action.toMain', 'action.toSide', 'guide.description', 'sideChat.new', 'sideChat.reset', 'sideChat.chip']) {
  assert.ok(zhKeys.includes(key), `dictionary carries ${key}`);
}

// ── against the host's real slot registry ──────────────────────────────────
// The stubs accept anything; the host's SlotCore refuses a second declaration
// of a child slot and a second occupant of a single one. ui-subagent ships in
// every Web profile and owns `sidebar.chat.conversation`, so this plugin's
// registrations must fit beside its own, in either load order. 0.2.0-rc.2 and
// 0.3.0 ship dsh-client-ui-slots beside the `dsh` bin; 0.2.1-rc.2 only bundles
// SlotCore into the web app, so point DSH_SLOTS_MODULE at a separately
// installed dsh-client-ui-slots/lib/index.js. Without either the replay is
// skipped, and says so.
function hostSlotsModule() {
  if (process.env.DSH_SLOTS_MODULE) return process.env.DSH_SLOTS_MODULE;
  try {
    const bin = realpathSync(execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim());
    const file = join(dirname(bin), '..', 'node_modules', '@deepseek-ai', 'dsh-client-ui-slots', 'lib', 'index.js');
    return existsSync(file) ? file : undefined;
  } catch (error) { return undefined; }
}
const slotsModule = hostSlotsModule();
if (slotsModule === undefined) {
  console.log('skip — no dsh-client-ui-slots beside the local dsh (0.2.1-rc.2 does not ship it): the real slot registry replay did not run; set DSH_SLOTS_MODULE to a dsh-client-ui-slots/lib/index.js to run it');
} else {
  let { SlotCore } = await import(pathToFileURL(slotsModule).href);
  // From 0.3.0 index.js is an empty host half, and SlotCore is in the client bundle beside it.
  if (SlotCore === undefined) {
    new Function(readFileSync(join(dirname(slotsModule), 'client.js'), 'utf8'))();
    ({ SlotCore } = loads.at(-1).factory());
  }
  const subagent = [
    [{ name: 'sidebar.right.pane.tab', key: 'subagentchat', children: { 'sidebar.chat.conversation': { kind: 'single', scope: 'session' } } }, () => null],
    [{ name: 'sidebar.chat.conversation' }, () => null],
  ];
  const ours = slots.map((entry) => [entry.options, entry.component]);
  for (const order of [[...subagent, ...ours], [...ours, ...subagent]]) {
    const core = new SlotCore();
    core.register({ name: 'root', children: {
      'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
      'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
    } }, () => null);
    for (const [options, component] of order) {
      assert.doesNotThrow(() => core.register(options, component), `registering ${options.name} beside ui-subagent`);
    }
  }
}

const body = slots.find((entry) => entry.options.name === 'sidebar.right.pane.tab');
const chip = slots.find((entry) => entry.options.name === 'sidebar.right.pane.tab.title');
assert.ok(body !== undefined, 'the pane tab body is registered');
assert.ok(chip !== undefined, 'the tab chip is registered');
assert.equal(body.options.key, 'dsh-annotate-sidechat:note');

const injected = body.options.inject('parent-1');
assert.equal(typeof injected.sendSideChat, 'function', 'the body can send the pending panel');
assert.equal(typeof injected.newSideChat, 'function', 'the body can open another side chat');
assert.equal(typeof injected.resetSideChat, 'function', 'the body can reset its side chat');
assert.equal(injected.sessionId, 'parent-1', 'the injector receives the pane session');

// ── the header's New side chat: go to an unused page, else open one ────────
{
  assert.ok(slots.find((entry) => entry.options.name === 'conversation.session.header.utilities').options.order < -10,
    'the header button sits left of the shipped utilities');
  const chats = injected.chats;
  const opened = [];
  const focused = [];
  let open = [];
  const sidebar = {
    openTab: (_kind, options) => { opened.push(options.params); },
    openTabs: { getSnapshot: () => open },
    isExpanded: () => true,
    focus: (tabId) => { focused.push(tabId); },
  };
  const go = (parentId) => plugin.__test.openUnusedSideChat({ ...ctx, get: () => sidebar }, chats, parentId);
  const page = (tabId, sessionId, patch) => {
    const entry = chats.create(sessionId);
    chats.bindTab(sessionId, tabId, entry.id);
    chats.patch(entry.id, patch);
    open.push({ sessionId, tabId, kind: 'annotate-sidechat-note' });
    return entry.id;
  };
  page('tab-sent', 'parent-h', { childId: 'child-h' });
  page('tab-typed', 'parent-h', { draft: 'typed' });
  page('tab-other', 'parent-other', {});
  go('parent-h');
  assert.deepEqual([opened.length, focused.length], [1, 0], 'no unused page of this chat: a new one opens');
  const fresh = page('tab-fresh', 'parent-h', { model: { provider: 'other', model: 'plain' } });
  // The main chat has two turns now, none when that page was created.
  const rows = [1, 2].flatMap((turn) => ['user', 'assistant-step'].map((kind) => Object.assign(
    new FakeElement({ 'data-chat-flow-key': `${kind}-${turn}`, 'data-chat-flow-kind': kind, 'data-chat-turn': String(turn) }),
    { parentElement: {}, outerHTML: '<div></div>' })));
  const mainChat = Object.assign(new FakeElement(), { dataset: {}, querySelector: () => rows[0], querySelectorAll: () => rows });
  document.querySelectorAll = (selector) => (selector === '[data-conversation-session]' ? [mainChat] : []);
  mainChat.dataset.conversationSession = 'parent-h';
  go('parent-h');
  assert.deepEqual([opened.length, focused], [1, ['tab-fresh']], 'an unused page is brought into view instead');
  assert.equal(chats.get(fresh).focusToken, 1, 'its composer asked for the keyboard');
  assert.equal(chats.get(fresh).inherited.turns, 2, 'and it previews the main chat as it is now');
  assert.equal(chats.get(fresh).model, null, 'and drops an earlier model pick, so it follows the main chat as Reset does');
  open = [{ sessionId: 'parent-r', tabId: 'tab-reloaded', kind: 'annotate-sidechat-note' }];
  storage.set('dsh-annotate-sidechat:tab:parent-r/tab-reloaded', JSON.stringify({ id: 'note-r', parentId: 'parent-r', index: 1, model: { provider: 'other', model: 'plain' } }));
  mainChat.dataset.conversationSession = 'parent-r';
  go('parent-r');
  delete document.querySelectorAll;
  assert.equal(focused.at(-1), 'tab-reloaded', 'a page not rendered since a reload is found by its record');
  assert.equal(JSON.parse(storage.get('dsh-annotate-sidechat:tab:parent-r/tab-reloaded')).inherited.turns, 2,
    'which takes the fresh preview for when it renders');
  assert.equal(JSON.parse(storage.get('dsh-annotate-sidechat:tab:parent-r/tab-reloaded')).model, undefined, 'and drops its model pick too');
}

// ── Delete and Delete all: archive what was sent, close the pages ──────────
// The column folds once nothing but the guide is left in the chat on screen.
{
  const chats = injected.chats;
  const kind = 'annotate-sidechat-note';
  const archived = [];
  const closed = [];
  let failArchive = false;
  let expanded = true;
  let onScreen = 'parent-d';
  const open = [{ sessionId: 'parent-d', tabId: 'tab-d-guide', kind: 'guide' }];
  const sidebar = {
    openTab() {},
    openTabs: { getSnapshot: () => open.filter((tab) => !closed.includes(tab.tabId)), subscribe: () => () => {} },
    mounted: { getSnapshot: () => onScreen },
    close: (tabId) => { closed.push(tabId); },
    isExpanded: () => expanded,
    toggleExpanded: () => { expanded = !expanded; },
  };
  const workspace = { archiveSession: async (id) => { if (failArchive) throw new Error('refused'); archived.push(id); } };
  const originalGet = ctx.get;
  ctx.get = (name) => ({ sidebarRight: sidebar, uiWorkspace: workspace })[name];
  const page = (tabId, sessionId, childId) => {
    const entry = chats.create(sessionId);
    chats.bindTab(sessionId, tabId, entry.id);
    if (childId !== undefined) chats.patch(entry.id, { childId });
    open.push({ sessionId, tabId, kind });
    return entry.id;
  };
  const del = (tabIds, sessionId = 'parent-d') => plugin.__test.deleteSideChats(ctx, chats, sessionId, tabIds, (key) => key);
  const sentPage = page('tab-d-sent', 'parent-d', 'child-d');
  page('tab-d-draft', 'parent-d');
  page('tab-d-other', 'parent-elsewhere', 'child-e');

  const sending = page('tab-d-busy', 'parent-busy');
  chats.patch(sending, { busy: true });
  onScreen = 'parent-busy';
  await del(['tab-d-busy'], 'parent-busy');
  onScreen = 'parent-d';
  assert.deepEqual(closed, [], 'a page still sending stays, or its fork would outlive the delete');
  await del(['tab-d-sent'], 'parent-elsewhere');
  assert.deepEqual([archived, closed], [[], []], 'a chat not on screen deletes nothing: close acts on the one that is');

  failArchive = true;
  await del(['tab-d-sent']);
  assert.deepEqual(closed, [], 'a page whose archive fails stays open');
  assert.equal(chats.get(sentPage).error, 'sideChat.deleteFailed', 'and says why');
  failArchive = false;
  await del(['tab-d-sent']);
  assert.deepEqual([archived, closed], [['child-d'], ['tab-d-sent']], 'Delete archives the sent side chat and closes its page');
  assert.equal(expanded, true, 'the column stays while another side chat is open');
  await del(['tab-d-draft']);
  assert.deepEqual([archived.length, closed.at(-1)], [1, 'tab-d-draft'], 'a page never sent is only closed');
  assert.equal(expanded, false, 'with only the guide left the column folds');

  // The header offers Delete all only while this chat has pages.
  const header = slots.find((entry) => entry.options.name === 'conversation.session.header.utilities');
  const headerButtons = (sessionId) => header.component({ ...header.options.inject(sessionId), t: (key) => key })
    .children.filter(Boolean).map((button) => button.children[1]);
  assert.deepEqual(headerButtons('parent-d'), ['header.newSideChat'], 'no side-chat page, no Delete all');
  page('tab-d-a', 'parent-d', 'child-a');
  page('tab-d-b', 'parent-d');
  expanded = true;
  assert.deepEqual(headerButtons('parent-d'), ['header.deleteAll', 'header.newSideChat'], 'Delete all sits left of New side chat');
  header.options.inject('parent-d').deleteAll();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(closed.slice(-2), ['tab-d-a', 'tab-d-b'], 'Delete all closes every page of this chat at once');
  assert.deepEqual(archived, ['child-d', 'child-a'], 'archiving the sent ones');
  assert.equal(closed.includes('tab-d-other'), false, 'and leaves another chat\'s side chats alone');
  assert.equal(expanded, false, 'then folds the column');
  ctx.get = originalGet;
}

// ── Reset takes the main chat's history again ──────────────────────────────
// The next send forks from the main chat's latest completed turn, so a reset
// page must not keep showing the history it captured when it was created.
{
  const chats = injected.chats;
  const column = { className: 'column' };
  const row = (kind, turn) => Object.assign(
    new FakeElement({ 'data-chat-flow-key': `${kind}-${turn}`, 'data-chat-flow-kind': kind, 'data-chat-turn': String(turn) }),
    { parentElement: column, outerHTML: `<div>${kind} ${turn}</div>` },
  );
  const rows = [1, 2, 3].flatMap((turn) => [row('user', turn), row('assistant-step', turn)]);
  const mainChat = Object.assign(new FakeElement(), {
    dataset: { conversationSession: 'parent-reset' },
    querySelector: () => rows[0],
    querySelectorAll: () => rows,
  });
  const twoTurns = { columnClass: 'column', html: '<div>old</div>', messages: 4, turns: 2, hidden: 0 };
  const page = chats.create('parent-reset');
  chats.patch(page.id, { inherited: twoTurns, draft: 'typed' });
  document.querySelectorAll = (selector) => (selector === '[data-conversation-session]' ? [mainChat] : []);
  await injected.resetSideChat(page.id);
  assert.equal(chats.get(page.id).inherited.turns, 3, 'a reset page shows the turn the main chat added since');
  assert.ok(chats.get(page.id).inherited.html.includes('user 3'), 'with that turn in its history');
  assert.equal(chats.get(page.id).draft, '', 'and an empty composer');
  chats.patch(page.id, { inherited: twoTurns });
  document.querySelectorAll = () => [];
  await injected.resetSideChat(page.id);
  assert.equal(chats.get(page.id).inherited, twoTurns, 'with the main chat off screen the old history stays');

  // A long main chat pages its history in: only turns 4–8 are on screen.
  const paged = [4, 5, 6, 7, 8].flatMap((turn) => [row('user', turn), row('assistant-step', turn)]);
  mainChat.querySelector = () => paged[0];
  mainChat.querySelectorAll = () => paged;
  document.querySelectorAll = (selector) => (selector === '[data-conversation-session]' ? [mainChat] : []);
  const pagedPage = chats.create('parent-reset');
  assert.equal(pagedPage.inherited.turns, 8, 'the count is the last completed turn, not the turns on screen');
  assert.equal(pagedPage.inherited.earliest, 4, 'and the preview knows its oldest turns were not loaded');
  delete document.querySelectorAll;
}
assert.match(source, /setInherited\(typeof boundaryTurn === 'number' && boundaryTurn > 0 \? boundaryTurn/,
  'a sent page counts its inherited turns by the fork boundary, loaded or not');

// ── a page holds its side chat until it closes, not while it is mounted ────
// A body unmounts on every session switch. If the side chat's last reference
// went with it while the user had that chat open in the main column, coming
// back tore the generation down and reopened it under the panel, which stayed
// blank until a reload — so the page holds it until the page itself goes.
{
  const chats = injected.chats;
  const counts = { retained: 0, released: 0 };
  let retainOptions;
  const originalRetain = ctx.sessions.retain;
  ctx.sessions.retain = (id, options) => {
    counts.retained += 1;
    retainOptions = options;
    return { ready: Promise.resolve(), binding: { session: {} }, release: () => { counts.released += 1; } };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  chats.ensure('note-held', { parentId: 'held-parent', index: 1, childId: 'child-held' });
  chats.bindTab('held-parent', 'tab-held', 'note-held');
  assert.equal(chats.hold('child-held'), chats.hold('child-held'), 'every mount of the page shares one reference');
  // Without the facet a 0.3.0 host assembles no messages, so a panel not also open in the main column stays empty.
  assert.equal(retainOptions?.facets?.conversation, true, 'the page keeps its side chat\'s messages assembled');
  assert.equal(counts.retained, 1, 'retained once however often the body remounts');
  chats.drop('child-held');
  await tick();
  assert.equal(counts.released, 0, 'a page that still shows the side chat keeps holding it');
  chats.unbindTab('held-parent', 'tab-held');
  chats.drop('child-held');
  await tick();
  assert.equal(counts.released, 1, 'a closed page lets its side chat go');
  chats.hold('child-held');
  assert.equal(counts.retained, 2, 'a page that shows it again holds it again');
  chats.dropAll();
  assert.equal(counts.released, 2, 'unloading the plugin lets every side chat go');
  ctx.sessions.retain = originalRetain;
}

// ── side chats archived or deleted elsewhere are cleaned up ────────────────
{
  const { childGone, closeGoneSideChats } = plugin.__test;
  const listsCtx = ({ archived = [], ids = [], workspaces = 'ready', sessions = 'ready', sidebar } = {}) => ({
    get: (name) => (name === 'workspaces'
      ? { list: { getSnapshot: () => ({ phase: workspaces, archivedSessionIds: archived }) } }
      : (name === 'sidebarRight' ? sidebar : undefined)),
    sessions: { list: { getSnapshot: () => ({ phase: sessions, ids }) } },
  });
  assert.equal(childGone(listsCtx({ archived: ['c'], ids: ['c'] }), 'c'), true, 'an archived child is gone');
  assert.equal(childGone(listsCtx({ ids: [] }), 'c'), true, 'a child missing from the ready session list is gone');
  assert.equal(childGone(listsCtx({ ids: ['c'] }), 'c'), false, 'a listed, unarchived child is not');
  assert.equal(childGone(listsCtx({ archived: ['c'], ids: ['c'], workspaces: 'pending' }), 'c'), false,
    'an archive set still arriving says nothing');
  assert.equal(childGone(listsCtx({ ids: [], sessions: 'pending' }), 'c'), false, 'a session list still arriving says nothing');
  assert.equal(childGone(listsCtx(), null), false, 'a page with no child is never gone');

  const chats = injected.chats;
  const counts = { released: 0 };
  const originalRetain = ctx.sessions.retain;
  ctx.sessions.retain = () => ({ ready: Promise.resolve(), binding: { session: {} }, release: () => { counts.released += 1; } });
  const page = (id, sessionId, tabId, childId) => {
    chats.ensure(id, { parentId: 'gone-parent', index: 1, childId });
    chats.bindTab(sessionId, tabId, id);
  };
  page('note-arch', 'on-screen', 'tab-arch', 'child-arch');
  page('note-del', 'elsewhere', 'tab-del', 'child-del');
  page('note-live', 'on-screen', 'tab-live', 'child-live');
  page('note-reset', 'on-screen', 'tab-reset', 'child-reset');
  // Every chat's sidebar counts its tab ids from the same start: a side chat's
  // page here and its own side chat's page in that side chat share an id.
  page('note-shared-live', 'on-screen', 'tab-shared', 'child-live');
  page('note-shared-gone', 'elsewhere', 'tab-shared', 'child-arch');
  storage.set('dsh-annotate-sidechat:tab:on-screen/tab-kept-gone', JSON.stringify({ id: 'note-kept-gone', parentId: 'gone-parent', index: 2, childId: 'child-arch' }));
  chats.hold('child-del');
  chats.setResetting('child-reset', true);
  const closed = [];
  const kind = 'annotate-sidechat-note';
  const sidebar = {
    openTab() {},
    close: (tabId) => closed.push(tabId),
    mounted: { getSnapshot: () => 'on-screen' },
    openTabs: { getSnapshot: () => [
      { sessionId: 'on-screen', tabId: 'tab-arch', kind },
      { sessionId: 'elsewhere', tabId: 'tab-del', kind },
      { sessionId: 'on-screen', tabId: 'tab-live', kind },
      { sessionId: 'on-screen', tabId: 'tab-reset', kind },
      { sessionId: 'on-screen', tabId: 'tab-kept-gone', kind },
      { sessionId: 'on-screen', tabId: 'tab-shared', kind },
      { sessionId: 'elsewhere', tabId: 'tab-shared', kind },
      { sessionId: 'on-screen', tabId: 'tab-other-type', kind: 'terminal' },
    ] },
  };
  closeGoneSideChats(listsCtx({
    archived: ['child-arch', 'child-reset'],
    ids: ['child-arch', 'child-live', 'child-reset'],
    sidebar,
  }), chats);
  assert.deepEqual(closed, ['tab-arch', 'tab-kept-gone'],
    'the on-screen chat\'s pages of archived or deleted side chats close, from memory or from their record, '
    + 'and not one whose tab id another chat\'s archived side chat also has');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(counts.released, 1, 'a page of a chat not on screen lets its deleted side chat go at once');
  chats.setResetting('child-reset', false);
  ctx.sessions.retain = originalRetain;

  const goneTree = body.component({
    ...body.options.inject('gone-parent'),
    childGone: () => true,
    t: (key) => key,
    useTabInfo: () => ({ tab: { id: 'tab-gone', navigation: { params: { id: 'note-gone', parentId: 'gone-parent', index: 3, childId: 'child-gone' } } } }),
    renderSlot: () => { throw new Error('a gone side chat must not render its conversation'); },
    SessionProvider: () => null,
  });
  assert.ok(JSON.stringify(goneTree).includes('sideChat.gone'), 'a gone side chat\'s page says so');
  assert.ok(!JSON.stringify(goneTree).includes('sideChat.reset'), 'and offers nothing to act on');
}

// ── numbering counts the parent's side chats, sessions and pages alike ──────
assert.equal(nextSideChatIndex(ctx, injected.chats, 'parent-1'), 4, 'three children in the list ⇒ next is 4');
{
  const titled = (title) => ({ sessions: { list: { getSnapshot: () => ({ ids: ['c'], byId: { c: { parentId: 'p', title } } }) } } });
  for (const title of ['sidechat-7-Main chat title', '↳S7·Main chat title', '↳侧7·Main chat title']) {
    assert.equal(nextSideChatIndex(titled(title), injected.chats, 'p'), 8, `${title} keeps its number taken`);
  }
  assert.equal(nextSideChatIndex(titled('renamed by hand'), injected.chats, 'p'), 1, 'a title in no known form takes none');
}
injected.chats.create('parent-1');
assert.equal(nextSideChatIndex(ctx, injected.chats, 'parent-1'), 5, 'a live page pushes the number up too');
assert.equal(nextSideChatIndex(ctx, injected.chats, 'other'), 1, 'another parent starts at 1');

// ── the session list shows side chats right under their main chat ──────────
{
  const { sideChatOrder } = plugin.__test;
  // header, S2 of A (newer), A, B, S1 of A, S1 of B, S1 of S1-of-A, "show more"
  const sides = new Map([['a2', { main: 'A', path: [2] }], ['a1', { main: 'A', path: [1] }],
    ['b1', { main: 'B', path: [1] }], ['a11', { main: 'a1', path: [1] }]]);
  assert.deepEqual(sideChatOrder(['head', 'a2', 'A', 'B', 'a1', 'b1', 'a11', 'more'], sides),
    ['head', 'A', 'a1', 'a11', 'a2', 'B', 'b1', 'more'], 'each main chat leads its side chats, by number; the rest keep the host order');
  assert.deepEqual(sideChatOrder(['A', 'a1', 'B'], new Map([['a1', { main: 'A', path: [1] }]])), ['A', 'a1', 'B'],
    'rows already in place stay as they are');
  assert.deepEqual(sideChatOrder(['x', 'y'], new Map([['x', { main: 'y', path: [1] }], ['y', { main: 'x', path: [1] }]])), ['x', 'y'],
    'no row is lost, even to a cycle');
  // S1 of A archived: its own S1 and S2 move up into its place, ahead of A's S2.
  assert.deepEqual(sideChatOrder(['a2', 'a12', 'A', 'a11'], new Map([['a2', { main: 'A', path: [2] }],
    ['a12', { main: 'A', path: [1, 2] }], ['a11', { main: 'A', path: [1, 1] }]])),
  ['A', 'a11', 'a12', 'a2'], 'side chats moved up a level take their parent\'s place');
}

// ── the pending panel: a menu-opened page restores its draft ───────────────
const panelOf = (params, sessionId, tabId = 'tab-1') => body.component({
  ...body.options.inject(sessionId),
  t: (key, extra) => (extra === undefined ? key : `${key}${JSON.stringify(extra)}`),
  useTabInfo: () => ({ tab: { id: tabId, navigation: { params } } }),
  renderSlot: () => null,
  SessionProvider: () => null,
});

const tree = panelOf({ id: 'note-a', parentId: 'parent-1', index: 1, draft: 'Quoted from the assistant' }, 'parent-1');
assert.equal(tree.props.className, 'dsh-note-panel', 'an uncreated side chat renders the pending panel');
const textarea = find(tree, (node) => node.type === 'textarea');
assert.equal(textarea.props.value, 'Quoted from the assistant', 'the panel restores the quoted draft');
assert.equal(textarea.props.disabled, false, 'the empty composer is typable');
assert.equal(typeof textarea.props.ref, 'object', 'the pending composer is ref-wired for focus');
const toolButtons = find(tree, (node) => node.type === 'div' && node.props.className === 'dsh-note-tools')
  .children.filter(Boolean);
assert.deepEqual(toolButtons.map((button) => button.children[1]), ['sideChat.reset', 'sideChat.delete', 'sideChat.new'],
  'reset, then delete, then new');
assert.deepEqual(toolButtons.map((button) => button.children[0].props['data-icon']), ['refresh', 'trash', 'plus'],
  'each button carries its own icon');
assert.ok(toolButtons[0].props.className.includes('dsh-note-tool-warn'), 'reset carries the caution tone');
assert.ok(toolButtons[1].props.className.includes('dsh-note-tool-danger'), 'delete carries the error tone');
assert.ok(toolButtons[2].props.className.includes('dsh-note-tool-primary'), 'new carries its own class');
assert.equal(new Set(toolButtons.map((button) => button.props.title)).size, 3, 'the buttons explain themselves differently');

// ── a page opened from the guide mints its own side chat ───────────────────
const bareTree = panelOf({}, 'pane-session', 'tab-2');
assert.equal(bareTree.props.className, 'dsh-note-panel', 'a guide-opened page shows the composer');
const bareTextarea = find(bareTree, (node) => node.type === 'textarea');
assert.equal(bareTextarea.props.value, '', 'the guide-opened composer starts empty');
assert.equal(bareTextarea.props.disabled, false, 'its composer is typable without any quote');
// Above it, the panel already looks like a sent side chat: the main chat's own
// rows in a scrolling transcript, and the composer card below.
const transcript = find(bareTree, (node) => node.type === 'div'
  && String(node.props.className).startsWith('dsh-note-transcript'));
assert.ok(transcript !== undefined, 'the new-chat panel shows the inherited history');
const emptyNote = find(transcript, (node) => node.type === 'div' && node.props.className === 'dsh-note-empty');
assert.equal(emptyNote.children[0], 'sideChat.inheritEmpty', 'with no main transcript it says so');
assert.ok(find(bareTree, (node) => node.type === 'div' && node.props.className === 'dsh-note-composer') !== undefined,
  'the composer sits in a card of its own');

// ── a reloaded page finds itself again ─────────────────────────────────────
// The sidebar persists layouts but not navigation params, so a restored page
// gets its identity from the record this plugin kept for the tab: not a new
// mint, and with its draft, child and inherited snapshot intact.
storage.set('dsh-annotate-sidechat:tab:parent-1/tab-kept', JSON.stringify({
  at: Date.now(),
  id: 'note-kept',
  parentId: 'parent-1',
  index: 7,
  first: 'typed earlier',
  draft: 'a draft kept across the reload',
  inherited: { columnClass: '', html: '<div data-chat-flow-key="k"><p>kept row</p></div>', messages: 1, turns: 1, hidden: 0 },
}));
const reloaded = panelOf(undefined, 'parent-1', 'tab-kept');
assert.equal(injected.chats.idOfTab('parent-1', 'tab-kept'), 'note-kept', 'the page keeps its side chat instead of minting one');
assert.equal(injected.chats.get('note-kept').draft, 'a draft kept across the reload', 'with its draft');
assert.equal(injected.chats.get('note-kept').index, 7, 'and its number');
assert.ok(JSON.stringify(reloaded).includes('kept row'), 'the restored page renders the history it snapshotted');

// Long messages are left out wherever they sit, so the note on them closes the
// preview — after the last previewed message, not above the first.
const skippedTree = panelOf({
  id: 'note-skipped', parentId: 'parent-skipped', index: 1,
  inherited: { columnClass: '', html: '<div>short row</div>', messages: 3, turns: 2, hidden: 2 },
}, 'parent-skipped', 'tab-skipped');
const previewRows = find(skippedTree, (node) => node.props.className === 'dsh-note-transcriptRows').children.flat().filter(Boolean);
assert.equal(previewRows[previewRows.length - 1].props.className, 'dsh-note-skipped',
  'the left-out note follows the last previewed message');
assert.equal(previewRows[previewRows.length - 1].children[0], 'sideChat.inheritMore', 'and says long messages were left out');
assert.match(source, /\.dsh-note-skipped::before, \.dsh-note-skipped::after \{[^}]*dashed/, 'as a centred, dashed rule');
assert.equal(previewRows.find((node) => String(node.props.className).includes('dsh-note-earlier')), undefined,
  'a preview that starts at turn 1 has no note on earlier turns');

// Turns the main chat had not paged in really are the earliest: their note heads the preview.
const earlierTree = panelOf({
  id: 'note-earlier', parentId: 'parent-earlier', index: 1,
  inherited: { columnClass: '', html: '<div>turn 4 row</div>', messages: 10, turns: 8, earliest: 4, hidden: 0 },
}, 'parent-earlier', 'tab-earlier');
const earlierRows = find(earlierTree, (node) => node.props.className === 'dsh-note-transcriptRows').children.flat().filter(Boolean);
assert.ok(earlierRows[0].props.className.includes('dsh-note-earlier'), 'the earlier-turns note heads the preview');
assert.equal(earlierRows[0].children[0], 'sideChat.inheritEarlier', 'and says the earlier turns are not loaded');
assert.equal(find(earlierTree, (node) => node.props.className === 'dsh-note-toolNote').children[0],
  'sideChat.inherited{"turns":8}', 'while the toolbar counts all 8 turns');

// Every loaded message too long to preview is not "nothing completed yet".
const allLongTree = panelOf({
  id: 'note-all-long', parentId: 'parent-all-long', index: 1,
  inherited: { columnClass: '', html: '', messages: 2, turns: 1, earliest: 1, hidden: 2 },
}, 'parent-all-long', 'tab-all-long');
const allLongRows = find(allLongTree, (node) => node.props.className === 'dsh-note-transcriptRows').children.flat().filter(Boolean);
assert.equal(allLongRows.find((node) => node.props.className === 'dsh-note-empty'), undefined,
  'a preview whose messages were all too long does not claim the main chat has nothing');
assert.equal(allLongRows[allLongRows.length - 1].props.className, 'dsh-note-skipped', 'it says they were too long instead');

storage.set('dsh-annotate-sidechat:tab:parent-1/tab-child', JSON.stringify({
  at: Date.now(),
  id: 'note-child',
  parentId: 'parent-1',
  index: 2,
  childId: 'child-7',
}));
const restoredChat = panelOf(undefined, 'parent-1', 'tab-child');
assert.equal(injected.chats.idOfTab('parent-1', 'tab-child'), 'note-child', 'a page with a chat keeps it too');
assert.equal(injected.chats.get('note-child').childId, 'child-7', 'and restores that conversation');
assert.equal(find(restoredChat, (node) => node.type === 'textarea'), undefined,
  'and shows its conversation instead of a new-chat composer');

// Each chat's sidebar counts its tab ids from the same start, so a side chat's
// page in the main chat and that side chat's own side-chat page share a tab id.
// Each keeps its own record, and closing one forgets only its own.
storage.set('dsh-annotate-sidechat:tab:main-x/tab-same', JSON.stringify({ id: 'note-s1', parentId: 'main-x', index: 1, childId: 'child-s1' }));
storage.set('dsh-annotate-sidechat:tab:child-s1/tab-same', JSON.stringify({ id: 'note-s1s1', parentId: 'child-s1', index: 1, childId: 'child-s1s1' }));
panelOf(undefined, 'main-x', 'tab-same');
panelOf(undefined, 'child-s1', 'tab-same');
assert.deepEqual([injected.chats.idOfTab('main-x', 'tab-same'), injected.chats.idOfTab('child-s1', 'tab-same')],
  ['note-s1', 'note-s1s1'], 'two chats\' pages under one tab id each restore their own side chat');
assert.equal(injected.chats.tabOfId('note-s1').sessionId, 'main-x', 'and each side chat knows the chat its page is in');
await new Promise((resolve) => setTimeout(resolve, 350));
assert.equal(JSON.parse(storage.get('dsh-annotate-sidechat:tab:main-x/tab-same')).childId, 'child-s1',
  'the second page\'s record never overwrites the first');

// A fork's session row names no parent, so the session list learns a side
// chat's main chat from what the plugin remembered, else from a unique title.
{
  const { mainChatOf } = plugin.__test;
  const match = (title) => /^(?:↳S|↳侧|sidechat-)(\d+)/.exec(title);
  const list = (byId) => ({ ids: Object.keys(byId), byId });
  assert.equal(mainChatOf(list({}), 'child-s1s1', '↳S1·x', match('↳S1·x')), 'child-s1',
    'a side chat whose page was read is remembered under its main chat');
  assert.deepEqual(JSON.parse(storage.get('dsh-annotate-sidechat:parents'))['child-s1'], { parentId: 'main-x', index: 1 },
    'and kept across reloads, with its number');
  // Another tab sent a side chat meanwhile: this tab's next write keeps it.
  const stored = JSON.parse(storage.get('dsh-annotate-sidechat:parents'));
  storage.set('dsh-annotate-sidechat:parents', JSON.stringify({ ...stored, 'other-tab-child': { parentId: 'other-main', index: 3 } }));
  storage.set('dsh-annotate-sidechat:tab:main-y/tab-y', JSON.stringify({ id: 'note-y', parentId: 'main-y', index: 2, childId: 'child-y' }));
  panelOf(undefined, 'main-y', 'tab-y');
  const merged = JSON.parse(storage.get('dsh-annotate-sidechat:parents'));
  assert.deepEqual([merged['other-tab-child'], merged['child-y']], [{ parentId: 'other-main', index: 3 }, { parentId: 'main-y', index: 2 }],
    'a write merges into what another tab wrote');
  storage.set('dsh-annotate-sidechat:parents', JSON.stringify({ ...merged, 'late-child': { parentId: 'late-main', index: 1 } }));
  assert.equal(storageListeners.length, 1, 'the session-list order listens for other tabs\' writes');
  for (const fn of storageListeners) fn({ key: 'dsh-annotate-sidechat:parents' });
  assert.equal(mainChatOf(list({}), 'late-child', '↳S1·x', match('↳S1·x')), 'late-main', 'and reads them as they land');
  const titled = list({ m: { title: 'Plan' }, s: { title: '↳S2·Plan' }, o: { title: 'Other' } });
  assert.equal(mainChatOf(titled, 's', '↳S2·Plan', match('↳S2·Plan')), 'm', 'one never remembered goes under the one chat titled so');
  assert.equal(mainChatOf(titled, 's', 'sidechat-2-Plan', match('sidechat-2-Plan')), 'm', 'older titles too');
  const twice = list({ m: { title: 'Plan' }, n: { title: 'Plan' }, s: { title: '↳S2·Plan' } });
  assert.equal(mainChatOf(twice, 's', '↳S2·Plan', match('↳S2·Plan')), undefined, 'two chats by that title: it stays where it is');
  const dirs = list({ m: { title: 'Plan', cwd: '/a' }, n: { title: 'Plan', cwd: '/b' }, s: { title: '↳S2·Plan', cwd: '/a' } });
  assert.equal(mainChatOf(dirs, 's', '↳S2·Plan', match('↳S2·Plan')), 'm',
    'only a chat in its own directory counts: one elsewhere by that title neither blocks nor takes it');

  // M ← A ← B ← C ← D, each the S1 of the one before; A and C archived.
  const { sideChatPlace } = plugin.__test;
  const chain = { M: { title: 'Plan' }, A: { title: '↳S1·Plan' }, B: { title: '↳S2·↳S1·Plan' },
    C: { title: '↳S1·↳S2·↳S1·Plan' }, D: { title: '↳S3·↳S1·↳S2·↳S1·Plan' } };
  const lineage = (byId, archived) => ({
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', ids: Object.keys(byId), byId }) } },
    get: (name) => (name === 'workspaces' ? { list: { getSnapshot: () => ({ phase: 'ready', archivedSessionIds: archived }) } } : undefined),
  });
  const placeOf = (lctx, id) => sideChatPlace(lctx, lctx.sessions.list.getSnapshot(), id);
  const archivedAC = lineage(chain, ['A', 'C']);
  assert.deepEqual(placeOf(archivedAC, 'B'), { main: 'M', path: [1, 2] }, 'S1 archived: its side chat moves up under the main chat, in its place');
  assert.deepEqual(placeOf(archivedAC, 'D'), { main: 'B', path: [1, 3] }, 'each archived level hands its side chats up one');
  assert.deepEqual(placeOf(lineage(chain, ['A', 'B', 'C']), 'D'), { main: 'M', path: [1, 2, 1, 3] }, 'up as many levels as are archived');
  assert.deepEqual(placeOf(lineage(chain, []), 'D'), { main: 'C', path: [3] }, 'nothing archived: under its own main chat');
  assert.equal(placeOf(lineage(chain, ['M', 'A']), 'B').main, undefined, 'an archived main chat leaves its side chats where they are');
  // child-s1 (remembered as S1 of main-x) is gone from the list; its side chat goes up through what was remembered.
  const deleted = lineage({ 'main-x': { title: 'x' }, 'child-s1s1': { title: '↳S1·↳S1·x' } }, []);
  assert.deepEqual(placeOf(deleted, 'child-s1s1'), { main: 'main-x', path: [1, 1] },
    'a deleted side chat hands its side chats up too, into its own place by its remembered number');

  // Branches rank after the side chats of the same chat. H is a branch whose
  // rename failed, so the host's `Plan (1)` stays; N is a plain chat named so.
  const before = JSON.parse(storage.get('dsh-annotate-sidechat:parents'));
  storage.set('dsh-annotate-sidechat:parents', JSON.stringify({ ...before, H: { parentId: 'M', index: 2, branch: true } }));
  for (const fn of storageListeners) fn({ key: 'dsh-annotate-sidechat:parents' });
  const mixed = lineage({ M: { title: 'Plan' }, S: { title: '↳S2·Plan' }, B: { title: '↳B1·Plan' },
    H: { title: 'Plan (1)' }, N: { title: 'Plan (2)' } }, []);
  const places = Object.fromEntries(['S', 'B', 'H', 'N'].map((id) => [id, placeOf(mixed, id)]));
  assert.deepEqual([places.S.main, places.B.main, places.H.main], ['M', 'M', 'M'], 'side chats and branches go under their main chat');
  assert.equal(places.N, undefined, 'a chat whose title only looks like a host branch is left alone');
  const { sideChatOrder } = plugin.__test;
  assert.deepEqual(sideChatOrder(['B', 'H', 'M', 'S'], new Map(['S', 'B', 'H'].map((id) => [id, { main: 'M', path: places[id].path }]))),
    ['M', 'S', 'B', 'H'], 'side chats first, then branches, each by number');
}

// ── the host's own branches are named and remembered like side chats ───────
{
  const { installBranchNaming, nextBranchIndex } = plugin.__test;
  let made = 0;
  let failRename = false;
  let hostRenameFails = false;
  const renamed = [];
  class Sessions {
    constructor() {
      this.list = { getSnapshot: () => ({ phase: 'ready', ids: ['P'], byId: { P: { id: 'P', title: 'Plan', cwd: '/r' } } }) };
    }
    // As the host does: the child exists and `onCreated` hears of it before the host's own `(1)` rename.
    async fork(opts) {
      made += 1;
      const childId = `branch-${made}`;
      opts.onCreated?.(childId);
      if (hostRenameFails) throw new Error('fork child rename failed: refused');
      return childId;
    }
    async using(id, _options, operation) {
      if (failRename) throw new Error('rename refused');
      return operation({ binding: { session: { rename: async (title) => { renamed.push([id, title]); return { ok: true }; } } } });
    }
  }
  const service = new Sessions();
  // Cordis hands a plugin a view whose writes land on a shadow of its own, so
  // the wrapper has to go on the service behind it to reach every caller.
  const view = new Proxy(service, {
    get: (target, prop) => (prop === Symbol.for('cordis.original') ? target : Reflect.get(target, prop)),
    set: () => true,
  });
  const dispose = installBranchNaming({ sessions: view }, (key, params) => (key === 'branch.chip' ? `↳B${params.index}` : key));
  assert.ok(Object.hasOwn(service, 'fork'), 'the wrapper sits on the service itself');
  const heard = [];
  const first = await view.fork({ sessionId: 'P', increaseTitle: true, onCreated: (id) => heard.push(id) });
  assert.deepEqual(heard, [first], 'the caller\'s own onCreated still hears of the branch');
  const second = await view.fork({ sessionId: 'P', increaseTitle: true });
  const sideChat = await view.fork({ sessionId: 'P' });
  assert.deepEqual(renamed, [[first, '↳B1·Plan'], [second, '↳B2·Plan']],
    'each branch the host makes is numbered and named after its main chat; a side chat\'s own fork is left alone');
  const branches = JSON.parse(storage.get('dsh-annotate-sidechat:parents'));
  assert.deepEqual([branches[first], branches[sideChat]], [{ parentId: 'P', index: 1, branch: true }, undefined], 'and remembered under it');
  failRename = true;
  const warn = console.warn;
  console.warn = () => {};
  const third = await view.fork({ sessionId: 'P', increaseTitle: true });
  console.warn = warn;
  assert.deepEqual([third, JSON.parse(storage.get('dsh-annotate-sidechat:parents'))[third]], ['branch-4', { parentId: 'P', index: 3, branch: true }],
    'a rename that fails still hands the branch over, remembered');
  failRename = false;
  hostRenameFails = true;
  await assert.rejects(view.fork({ sessionId: 'P', increaseTitle: true }), /fork child rename failed/,
    'when the host\'s own rename fails, its error still reaches the caller');
  hostRenameFails = false;
  assert.deepEqual([renamed.at(-1), JSON.parse(storage.get('dsh-annotate-sidechat:parents'))['branch-5']],
    [['branch-5', '↳B4·Plan'], { parentId: 'P', index: 4, branch: true }], 'yet the branch it made is remembered and named');
  dispose();
  assert.equal(Object.hasOwn(service, 'fork'), false, 'the host\'s own fork is put back');

  // Another wrapper put over this one keeps calling it after this plugin unloads: it must just fork.
  const again = installBranchNaming({ sessions: view }, (key, params) => `↳B${params.index}`);
  const ours = service.fork;
  service.fork = async function (...args) { return ours.apply(this, args); };
  again();
  const count = renamed.length;
  const late = await view.fork({ sessionId: 'P', increaseTitle: true });
  assert.deepEqual([renamed.length, JSON.parse(storage.get('dsh-annotate-sidechat:parents'))[late]], [count, undefined],
    'once unloaded, a wrapper left under another one neither names nor remembers');
  delete service.fork;

  // Branches and side chats made in another browser are numbered from their titles.
  const elsewhere = { sessions: { list: { getSnapshot: () => ({ ids: ['Q', 'X', 'Y'], byId: {
    Q: { title: 'Quiz', cwd: '/r' }, X: { title: '↳B4·Quiz', cwd: '/r' }, Y: { title: '↳S3·Quiz', cwd: '/r' } } }) } } };
  assert.equal(nextBranchIndex(elsewhere, 'Q'), 5, 'a branch this browser never saw made still takes its number');
  assert.equal(nextSideChatIndex(elsewhere, { of: () => [] }, 'Q'), 4, 'and so does a side chat');
}

// Records 1.8.0 kept under the tab id alone move to their own chat's tab, the
// chat each names as its main chat, when that tab is still open.
{
  const kind = 'annotate-sidechat-note';
  storage.set('dsh-annotate-sidechat:page:tab-old', JSON.stringify({ id: 'note-old', parentId: 'chat-a', index: 2, childId: 'child-old' }));
  storage.set('dsh-annotate-sidechat:page:tab-orphan', JSON.stringify({ id: 'note-orphan', parentId: 'chat-gone', index: 1 }));
  storage.set('dsh-annotate-sidechat:tab:chat-a/tab-stale', JSON.stringify({ id: 'note-stale', parentId: 'chat-a', index: 3 }));
  plugin.__test.sweepPages([
    { sessionId: 'chat-a', tabId: 'tab-old', kind },
    { sessionId: 'chat-b', tabId: 'tab-old', kind },
    { sessionId: 'chat-b', tabId: 'tab-orphan', kind },
  ]);
  assert.equal(JSON.parse(storage.get('dsh-annotate-sidechat:tab:chat-a/tab-old')).childId, 'child-old',
    'an old record moves to its main chat\'s tab');
  assert.equal(storage.has('dsh-annotate-sidechat:tab:chat-b/tab-old'), false, 'not to another chat\'s tab of the same id');
  assert.equal(storage.has('dsh-annotate-sidechat:tab:chat-b/tab-orphan'), false, 'one whose main chat has no such tab is dropped');
  assert.equal(Array.from(storage.keys()).some((key) => key.startsWith('dsh-annotate-sidechat:page:')), false,
    'no old record is left behind');
  assert.equal(storage.has('dsh-annotate-sidechat:tab:chat-a/tab-stale'), false, 'a record no open tab holds is dropped');
}

// ── the chip names the page's side chat ────────────────────────────────────
const chipTree = chip.component({
  ...chip.options.inject('parent-1'),
  t: (key, extra) => `${key}${JSON.stringify(extra)}`,
  useTabInfo: () => ({ tab: { id: 'tab-1', navigation: { params: { id: 'note-a', index: 1 } } } }),
});
assert.equal(chipTree.children[0], 'sideChat.chip{"index":1}', 'the chip shows the side chat number');

for (const dispose of disposers.reverse()) dispose();

// The bug this version fixes: the panel body is no longer our own DOM, and the
// sidebar exclusion uses the host's real markers.
assert.ok(source.includes('[data-sidebar-right-session]'), 'sidebar exclusion uses the host marker');
assert.ok(!source.includes('[data-sidebar-right],'), 'the bogus un-suffixed sidebar selector is gone');

// The entry the card leans toward shows its key in the composer's send blue.
assert.match(
  source,
  /\.dsh-note-btn-primary \.dsh-note-key\s*\{[^}]*color:\s*var\(--dsw-alias-state-business-primary\)/,
  'the primary key chip carries the accent',
);
assert.match(
  source,
  /\.dsh-note-tool-warn\s*\{[^}]*color:\s*var\(--dsw-alias-state-warn-label\)/,
  'the reset button is coloured with the warning tone',
);
assert.ok(!source.includes('filter: brightness'), 'the primary hover no longer washes toward white');

// A history taller than its box opens at its end, so the newest inherited turns
// sit right above the composer instead of the page showing the oldest ones.
assert.ok(source.includes("className: 'dsh-note-transcriptRows', ref: rowsRef"), 'the rows are ref-wired');
assert.ok(source.includes('}, [hasChild, originHtml]);'), 'and scroll to their end when the panel opens');

// The transcript snapshot is read from the session on screen, not from whichever
// conversation happens to be first in the document (a chat switch leaves the
// previous one mounted for a moment).
assert.match(source, /function mainTranscript\(sessionId\)/, 'the transcript reader is session-addressed');
assert.match(source, /root\.dataset\.conversationSession === 'string'/, 'and reads the root\'s own session id');
assert.match(source, /owner === sessionId\) return root/, 'and returns only that session\'s transcript');
assert.match(source, /captureInherited\(props\.sessions, paneSessionId\)/,
  'a pending page re-reads its history when its pane moves to another chat');

// The transcript takes the room and scrolls inside itself; the composer hugs its
// own content under it, so the history is never covered.
assert.match(source, /\.dsh-note-transcript\s*\{[^}]*flex:\s*1 1 auto/, 'the transcript takes the room');
assert.match(source, /\.dsh-note-transcript\s*\{[^}]*overflow:\s*hidden/, 'and clips its own box');
assert.match(source, /\.dsh-note-transcriptRows\s*\{[^}]*overflow:\s*auto/, 'with the rows scrolling inside it');
assert.match(source, /\.dsh-note-composer\s*\{[^}]*flex:\s*0 0 auto/, 'the composer hugs its content');
assert.match(source, /\.dsh-note-composer\s*\{[^}]*max-height:\s*50%/, 'and never takes over half the panel');
assert.match(source, /\.dsh-note-input\s*\{[^}]*field-sizing:\s*content/, 'the textarea grows with its lines');
assert.match(source, /\.dsh-note-composerRow\s*\{[^}]*justify-content:\s*flex-end/,
  'the send button sits at the right');
assert.match(source, /\.dsh-note-sendBtn\s*\{[^}]*border-radius:\s*var\(--dsw-radius-md/,
  'and is a rectangle, not a circle');
assert.match(source, /\.dsh-note-toolNote\s*\{/, 'the toolbar can carry the inherited count');
// The OS menu scrolls a list that opens at the window's foot; the in-page
// picker opens toward the room and shows the whole list.
assert.match(source, /\.dsh-note-model, \.dsh-note-model::picker\(select\) \{ appearance: base-select; \}/,
  'the model and effort menus open in the page');
assert.match(source, /\.dsh-note-model::picker\(select\)\s*\{[^}]*position-try-order:\s*most-block-size;\s*max-block-size:\s*stretch/,
  'on the side with the most room, as tall as that side');
assert.match(source, /\.dsh-note-model \{[^}]*overflow: hidden/, 'a long name is clipped to its menu, not painted over Send');

// The composer copies the host composer's card and its send button.
assert.match(source, /\.dsh-note-composer\s*\{[^}]*font-size:\s*var\(--dsh-content-font-size, 14px\)/,
  'the composer uses the conversation font size');
assert.match(source, /\.dsh-note-composer\s*\{[^}]*background:\s*var\(--dsw-specific-input-major/,
  'and the composer card fill');
assert.match(source, /\.dsh-note-composer\s*\{[^}]*border-radius:\s*var\(--dsw-radius-panel/,
  'and the composer card radius');
assert.match(source, /\.dsh-note-sendBtn\s*\{[^}]*background:\s*var\(--dsw-alias-button-info-fill\)/,
  'the send button uses the composer primary fill');
assert.match(source, /\.dsh-note-sendBtn\s*\{[^}]*height:\s*32px/, 'and a composer-sized button');
// The new-chat composer card stands twice its old height (the textarea inside it
// stretches), while a created side chat keeps the host composer as the host
// draws it. A long quote scrolls either composer to its end.
assert.match(source, /\.dsh-note-composer\s*\{[^}]*min-height:\s*172px/, 'the new-chat card is twice as tall');
assert.match(source, /\.dsh-note-input\s*\{[^}]*min-height:\s*72px/, 'with a textarea that fills it');
assert.ok(!source.includes('[data-sidebar-right-session] [data-composer-input]'),
  'the created side chat keeps the host composer untouched');
assert.ok(source.includes('function scrollComposerToEnd'), 'a composer keeps the end of a long quote in view');
assert.ok(source.includes('node.scrollTop = node.scrollHeight'), 'the panel composer scrolls to its end');
assert.ok(source.includes('M8.3125 0.980183C8.66767 1.0531'), 'with the composer arrow glyph');
assert.ok(find(bareTree, (node) => node.type === 'svg') !== undefined, 'the panel renders the send icon');

// The body the marking reads only renders once the child's retain lands, so the
// marking effect must run again then, or the toggle never appears.
assert.ok(source.includes('}, [boundaryTurn, childId, first, reference]);'),
  'the inherited marking re-runs once the conversation body mounts');

// The inherited prefix is folded by CSS alone, so it stays folded through
// re-renders and copied/moved nodes.
assert.match(
  source,
  /\.dsh-note-sideBody\[data-dsh-sidechat-collapsed\]\s*\[data-dsh-sidechat-inherited\]\s*\{\s*display:\s*none;\s*\}/,
  'the inherited prefix has a collapse rule',
);

// ── the pending composer's model, put on the fork before its first message ─
{
  const { ModelPick, pendingModel, sideChatParams } = plugin.__test;
  const groups = [
    { id: 'ds', name: 'DeepSeek', models: [
      { id: 'chat', name: 'Chat', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } },
      { id: 'reasoner', name: 'Reasoner', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' } },
      { id: 'odd', name: 'Odd', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'medium' } },
    ] },
    { id: 'other', name: 'Other', models: [{ id: 'plain', name: 'Plain' }] },
    { id: 'open', name: 'Open', models: [{ id: 'free', name: 'Free', reasoning: { efforts: [{ id: 'max', name: 'Max' }] } }] },
  ];
  const main = { provider: 'ds', model: 'chat', reasoningEffort: 'high' };
  const plain = { provider: 'other', model: 'plain' };
  const gone = { provider: 'gone', model: 'x' };
  const state = (current, list = groups) => ({ current, groups: list, failures: [], status: 'ready', pending: null, error: null, routable: true });
  const directory = (snapshot, select) => ({
    store: { subscribe: () => () => {}, getSnapshot: () => snapshot },
    load: () => Promise.resolve(snapshot),
    select: select ?? (() => Promise.resolve({ ok: true })),
  });

  assert.deepEqual(pendingModel({ model: null }, state(main)), main, 'nothing picked ⇒ the main chat\'s model');
  assert.deepEqual(pendingModel({ model: plain }, state(main)), plain, 'a pick wins');
  assert.deepEqual(pendingModel({ model: gone }, state(main)), gone,
    'a pick the catalog lost stays as picked, never swapped for the main chat\'s model');
  assert.deepEqual(pendingModel({ model: gone }, state(main, [])), gone, 'nor dropped while the catalog is empty');
  assert.equal(pendingModel({ model: null }, state(null)), null, 'no model anywhere ⇒ the fork stays as forked');
  assert.equal(pendingModel({ model: null }, state(gone)), null, 'nor is a main-chat model the catalog lost sent');
  assert.deepEqual(pendingModel({ model: { ...main, reasoningEffort: 'ultra' } }, state(main)), { provider: 'ds', model: 'chat' },
    'an effort the model no longer lists is dropped for its default');

  // A fragment: the model menu, then the effort menu when the model has levels.
  const picked = [];
  const pick = (current, entry = { model: null, busy: false }, list = groups) => ModelPick({
    directory: directory(state(current, list)), entry, t: (key) => key, onPick: (model) => picked.push(model),
  });
  const valuesOf = (menu) => menu.children[0].filter((option) => option !== null).map((option) => option.props.value);
  const [models, efforts] = pick(main).children;
  assert.equal(models.type, 'select', 'the pending composer offers a model menu');
  assert.equal(models.props.value, JSON.stringify(['ds', 'chat']), 'showing the main chat\'s model until something is picked');
  assert.deepEqual(models.children[0].slice(1).map((group) => group.props.label), ['DeepSeek', 'Other', 'Open'], 'grouped by provider');
  assert.equal(models.children[0][0], null, 'with no placeholder while a model shows');
  assert.equal(efforts.type, 'select', 'and an effort menu beside it');
  assert.equal(efforts.props.value, 'high', 'showing the main chat\'s effort');
  assert.deepEqual(valuesOf(efforts), ['low', 'high'], 'offering that model\'s levels');
  assert.equal(pick({ provider: 'ds', model: 'chat' }).children[1].props.value, 'low',
    'a main chat that names no effort shows its model\'s default, the one it runs at');

  models.props.onChange({ target: { value: JSON.stringify(['ds', 'reasoner']) } });
  pick({ ...main, reasoningEffort: 'low' }).children[0].props.onChange({ target: { value: JSON.stringify(['ds', 'reasoner']) } });
  models.props.onChange({ target: { value: JSON.stringify(['other', 'plain']) } });
  efforts.props.onChange({ target: { value: 'low' } });
  assert.deepEqual(picked, [
    { provider: 'ds', model: 'reasoner' },
    { provider: 'ds', model: 'reasoner' },
    plain,
    { provider: 'ds', model: 'chat', reasoningEffort: 'low' },
  ], 'a model switch starts on the new model\'s default effort, as in the main chat, whatever was shown; an effort pick keeps the model');
  assert.equal(pick(main, { model: { provider: 'ds', model: 'reasoner' }, busy: false }).children[1].props.value, 'high',
    'and the effort menu shows that default');

  assert.equal(pick(main, { model: plain, busy: false }).children[1], null, 'a model without levels shows no effort menu');
  const open = pick(main, { model: { provider: 'open', model: 'free' }, busy: false }).children[1];
  assert.equal(open.props.value, '', 'a model that names no default effort leaves it to the provider');
  assert.deepEqual(valuesOf(open), ['', 'max'], 'which the menu offers as a choice of its own');
  open.props.onChange({ target: { value: '' } });
  assert.deepEqual(picked.at(-1), { provider: 'open', model: 'free' }, 'and picking it names no effort');
  const odd = pick({ provider: 'ds', model: 'odd' }).children[1];
  assert.equal(odd.props.value, '', 'a default effort the model does not list is not shown as one it does');
  assert.deepEqual(valuesOf(odd), ['', 'low', 'high'], 'so every listed level stays pickable');

  const [unset, noEffort] = pick(null).children;
  assert.equal(unset.props.value, '', 'with no model anywhere the menu says so');
  assert.equal(unset.children[0][0].props.disabled, true, 'through a placeholder that cannot be picked back');
  assert.equal(unset.children[0][0].children[0], 'sideChat.modelDefault', 'naming the main chat\'s');
  assert.equal(noEffort, null, 'and offers no effort');
  const [lost, lostEffort] = pick(main, { model: gone, busy: false }).children;
  assert.equal(lost.props.value, '', 'a pick the catalog lost is not shown as another model');
  assert.equal(lost.children[0][0].children[0], 'sideChat.modelGone', 'it says the pick is unavailable');
  assert.equal(lostEffort, null, 'with no effort to pick');
  assert.ok(pick(main, { model: null, busy: true }).children.every((menu) => menu.props.disabled), 'both lock while the page sends');
  assert.equal(pick(main, undefined, []), null, 'an empty catalog shows no menu');

  // What a fork inherited is its own history's `modelSelection` projection.
  const { inheritedModel } = plugin.__test;
  const face = (next) => {
    const listeners = new Set();
    let view = next === undefined ? undefined : { lastUsed: next, next };
    return {
      listeners,
      fold: (selection) => { view = { lastUsed: selection, next: selection }; for (const fn of Array.from(listeners)) fn(); },
      getSnapshot: () => view,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    };
  };
  const projected = (projection) => ({ projections: { faceOf: (key) => (key === 'modelSelection' ? projection : undefined) } });
  {
    assert.deepEqual(await inheritedModel(projected(face(main)), 0), main, 'a folded fork reads its inherited model at once');
    assert.equal(await inheritedModel(projected(face()), 0), null, 'one not folded yet is unknown when there is no time to wait');
    assert.equal(await inheritedModel(projected(face(null)), 0), null, 'and an empty fold is not taken for the host default');
    assert.equal(await inheritedModel({}, 50), null, 'a session without projections is unknown, without waiting');
    assert.equal(await inheritedModel(projected(undefined), 50), null, 'as is one without this projection');
    const later = face();
    setTimeout(() => later.fold(plain), 5);
    assert.deepEqual(await inheritedModel(projected(later), 1000), plain, 'a wait sees the history fold a moment later');
    assert.equal(later.listeners.size, 0, 'and lets go of it');
    const never = face();
    const begun = Date.now();
    assert.equal(await inheritedModel(projected(never), 30), null, 'a history that never folds ends the wait when it runs out');
    assert.ok(Date.now() - begun >= 25, 'not before');
    assert.equal(never.listeners.size, 0, 'and lets go of it too');
  }

  const originalRetain = ctx.sessions.retain;
  const originalGet = ctx.get;
  const realSetTimeout = globalThis.setTimeout;
  const calls = [];
  try {
    // The hand-over holds the child for 30 s; that timer must not keep the check alive.
    globalThis.setTimeout = (fn, ms, ...rest) => {
      const timer = realSetTimeout(fn, ms, ...rest);
      if (ms > 1000) timer.unref();
      return timer;
    };
    let forkFace = face(main);
    ctx.get = (name) => (name === 'uiWorkspace' ? { archiveSession: async (sessionId) => { calls.push(['archive', sessionId]); } } : undefined);
    ctx.sessions.fork = async ({ sessionId }) => { calls.push(['fork', sessionId]); return 'model-child'; };
    ctx.sessions.retain = () => ({
      ready: Promise.resolve(),
      binding: { session: {
        ...projected(forkFace),
        rename: async () => { calls.push(['rename']); return { ok: true }; },
        beginSubmission: () => ({ requestId: 'request-1', abandon() {} }),
        prompt: async (content) => { calls.push(['prompt', content[0].text]); return { ok: true }; },
      } },
      release: () => {},
    });
    // The fork's directory: the shared catalog, and the select that puts a model on it.
    const childDirectory = (result) => directory(state(null), async (selection) => { calls.push(['select', selection]); return result; });
    // `inherits: null` is a fork whose session has no modelSelection projection.
    const send = async (id, seed, { inherits = face(main), result = { ok: true }, child = childDirectory(result) } = {}) => {
      calls.length = 0;
      forkFace = inherits;
      if (child === null) directories.delete('model-child');
      else directories.set('model-child', child);
      injected.chats.ensure(id, { index: 1, draft: 'hello', ...seed });
      injected.sendSideChat(id);
      // Settled once the page is no longer busy, sent or not.
      for (let tries = 0; injected.chats.get(id).busy && tries < 200; tries += 1) await new Promise((resolve) => realSetTimeout(resolve, 1));
      assert.equal(injected.chats.get(id).busy, false, `${id} settled`);
      return injected.chats.get(id);
    };
    const steps = () => calls.map((call) => call[0]);
    directories.set('model-parent', directory(state(main)));
    await send('note-picked', { parentId: 'model-parent', model: plain });
    assert.deepEqual(calls, [['fork', 'model-parent'], ['rename'], ['select', plain], ['prompt', 'hello']],
      'a pick that differs is on the fork before its first message goes out');
    await send('note-default', { parentId: 'model-parent', model: null });
    assert.deepEqual(steps(), ['fork', 'rename', 'prompt'],
      'nothing picked and the fork already on the main chat\'s model: nothing is written, so the host default stays');
    await send('note-same', { parentId: 'model-parent', model: { provider: 'ds', model: 'chat', reasoningEffort: 'low' } },
      { inherits: face({ provider: 'ds', model: 'chat' }) });
    assert.deepEqual(steps(), ['fork', 'rename', 'prompt'], 'naming the effort the fork already runs at by default writes nothing either');

    // A pick waits for the fork's history to fold, rather than read an empty
    // one and write anyway; with nothing picked, an unfolded fork is left be.
    {
      const folding = face();
      realSetTimeout(() => folding.fold(plain), 5);
      await send('note-folding', { parentId: 'model-parent', model: plain }, { inherits: folding });
      assert.deepEqual(steps(), ['fork', 'rename', 'prompt'], 'a pick the fork turns out to have inherited is not written');
      await send('note-unfolded', { parentId: 'model-parent', model: null }, { inherits: face() });
      assert.deepEqual(steps(), ['fork', 'rename', 'prompt'], 'nothing picked and the history not folded yet: the send is not held up');
      await send('note-unprojected', { parentId: 'model-parent', model: plain }, { inherits: null });
      assert.deepEqual(steps(), ['fork', 'rename', 'select', 'prompt'], 'a pick with no history to compare against is set regardless');
    }

    directories.set('model-parent', directory(state({ provider: 'ds', model: 'reasoner' })));
    await send('note-moved', { parentId: 'model-parent', model: null });
    assert.deepEqual(calls[2], ['select', { provider: 'ds', model: 'reasoner' }],
      'a main chat switched since its last turn: the fork takes the main chat\'s model as the menu showed it');
    const moveRefused = await send('note-moved-refused', { parentId: 'model-parent', model: null }, { result: { ok: false, error: { message: 'busy' } } });
    assert.deepEqual(steps(), ['fork', 'rename', 'select', 'prompt'],
      'with nothing picked a refused switch does not stop the send: the fork carries on with what it inherited');
    assert.equal(moveRefused.error, '', 'and nothing is reported as failed');
    await send('note-moved-unreachable', { parentId: 'model-parent', model: null }, { child: null });
    assert.deepEqual(steps(), ['fork', 'rename', 'prompt'], 'nor does a fork whose directory cannot be had');
    directories.set('model-parent', directory(state(main)));
    await send('note-offscreen', { parentId: 'no-directory', model: null });
    assert.deepEqual(steps(), ['fork', 'rename', 'prompt'], 'without the main chat\'s directory and no pick, the fork stays as forked');
    await send('note-offscreen-pick', { parentId: 'no-directory', model: { ...plain, reasoningEffort: 'ultra' } });
    assert.deepEqual(calls[2], ['select', plain],
      'a pick sent without the main chat\'s directory is still checked against the catalog the fork shares');
    const lostPick = await send('note-lost', { parentId: 'model-parent', model: gone }, { result: { ok: false, error: { message: 'model unavailable' } } });
    assert.deepEqual(calls[2], ['select', gone], 'a pick the catalog lost goes to the host as picked, not as another model');
    assert.deepEqual(steps().slice(3), ['archive'], 'which refuses it: nothing is sent, and the fork is archived again');
    assert.equal(lostPick.error, 'sideChat.modelFailed:{"message":"model unavailable"}', 'the page says it was the model, and why');
    assert.equal(lostPick.childId, null, 'and stays a pending page');
    assert.equal(lostPick.draft, 'hello', 'with its draft');
    const unreachable = await send('note-unreachable', { parentId: 'model-parent', model: plain }, { child: null });
    assert.deepEqual(steps(), ['fork', 'rename', 'archive'],
      'a fork whose model cannot be set sends nothing rather than run on another model');
    assert.match(unreachable.error, /^sideChat\.modelFailed:.*resolved no scope/, 'and the page says why');
    modelService.withdraw();
    try {
      const serviceless = await send('note-serviceless', { parentId: 'no-directory', model: plain });
      assert.deepEqual(steps(), ['fork', 'rename', 'archive'],
        'a pick with the model service gone is not dropped for the main chat\'s model: nothing is sent');
      assert.equal(serviceless.error, 'sideChat.modelFailed:{"message":"sideChat.modelService"}',
        'and the page says so in its own words');
      await send('note-serviceless-default', { parentId: 'no-directory', model: null });
      assert.deepEqual(steps(), ['fork', 'rename', 'prompt'], 'with nothing picked the fork simply stays on the main chat\'s model');
    } finally {
      modelService.provide();
    }
  } finally {
    ctx.sessions.retain = originalRetain;
    ctx.get = originalGet;
    delete ctx.sessions.fork;
    globalThis.setTimeout = realSetTimeout;
  }

  // The page carries the menu only while the main chat's directory is there,
  // and redraws as the model service and the main chat's binding come and go.
  const rowOf = (tree) => find(tree, (node) => node.props.className === 'dsh-note-composerRow');
  const menuOf = (parentId, tabId) => rowOf(panelOf({ id: `note-${tabId}`, parentId, index: 1 }, parentId, tabId)).children[0];
  subscribed.clear();
  const withMenu = menuOf('model-parent', 'tab-menu');
  assert.equal(withMenu.type, ModelPick, 'the pending composer shows the model menu left of Send');
  assert.equal(withMenu.props.directory, directories.get('model-parent'), 'over the main chat\'s directory');
  assert.ok(subscribed.has(injected.subscribeModels), 'the page redraws when the model service comes or goes');
  assert.ok(subscribed.has(ctx.sessions.retainInfo('model-parent').subscribe),
    'and when the main chat is retained or its scope replaced');
  let told = 0;
  const stop = injected.subscribeModels(() => { told += 1; });
  modelService.withdraw();
  assert.equal(menuOf('model-parent', 'tab-menu'), null, 'none while the model service is gone');
  modelService.provide();
  stop();
  assert.equal(told, 2, 'each change reaches the page\'s subscription');
  assert.equal(menuOf('model-parent', 'tab-menu').type, ModelPick, 'and back once it is provided again');
  assert.equal(menuOf('no-directory', 'tab-nomenu'), null, 'none for a main chat with no binding yet');
  directories.set('late-parent', directory(state(main)));
  assert.equal(menuOf('late-parent', 'tab-late').type, ModelPick, 'and the menu once its binding arrives');

  // Reset starts the page over from the main chat as it is now, its model included.
  injected.chats.ensure('note-reset-model', { parentId: 'model-parent', index: 1, model: plain });
  await injected.resetSideChat('note-reset-model');
  assert.equal(injected.chats.get('note-reset-model').model, null, 'Reset drops the pick, so the page follows the main chat again');

  // The pick travels with the page: in its record and in its navigation params.
  assert.deepEqual(sideChatParams({ id: 'n', parentId: 'p', index: 1, childId: null, boundaryTurn: null, first: '', inherited: null, draft: '', model: plain }).model,
    plain, 'a page\'s params carry its pick');
  panelOf({ id: 'note-param-model', parentId: 'parent-1', index: 2, model: plain }, 'parent-1', 'tab-param-model');
  assert.deepEqual(injected.chats.get('note-param-model').model, plain, 'a page opened from its params keeps the pick');
  storage.set('dsh-annotate-sidechat:tab:parent-1/tab-model', JSON.stringify({ id: 'note-model-kept', parentId: 'parent-1', index: 9, model: plain }));
  panelOf(undefined, 'parent-1', 'tab-model');
  assert.deepEqual(injected.chats.get('note-model-kept').model, plain, 'a reloaded page keeps the model it was given');
}

console.log('ok — dsh-annotate-sidechat client bundle');
