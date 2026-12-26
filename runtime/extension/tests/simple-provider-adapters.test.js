import test from 'node:test';
import assert from 'node:assert/strict';

const chatgpt = await import('../simple/adapters/chatgpt.js').catch(() => null);
const claude = await import('../simple/adapters/claude.js').catch(() => null);
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Execute the actual manifest-loaded MAIN-world scripts, not test-only copies.
function runMainWriter(provider, document, text) {
  const source = readFileSync(new URL(`../simple/${provider}-main.js`, import.meta.url), 'utf8');
  const listeners = new Map();
  const responses = [];
  class TestEvent {
    constructor(type, details = {}) { this.type = type; Object.assign(this, details); }
  }
  class TestCustomEvent extends TestEvent {
    constructor(type, options = {}) { super(type); this.detail = options.detail; }
  }
  const window = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatchEvent(event) { responses.push(event.detail); },
    getSelection:() => document.defaultView?.getSelection?.()
  };
  vm.runInNewContext(source, { window, document, Event:TestEvent, InputEvent:TestEvent,
    CustomEvent:TestCustomEvent, HTMLTextAreaElement:class {} });
  const handler = listeners.get(`pmia-simple:${provider}-write`);
  assert.equal(typeof handler, 'function');
  handler({ detail:{ requestId:'writer-test', text } });
  return responses.at(-1);
}

function element({ text = '', attrs = {}, disabled = false } = {}) {
  return {
    textContent: text,
    innerText: text,
    value: text,
    disabled,
    attrs,
    clicked: 0,
    getAttribute(name) { return this.attrs[name] ?? null; },
    getClientRects() { return [{}]; },
    click() { this.clicked += 1; }
  };
}

function docWith(map = {}) {
  return {
    querySelector(selector) { return (map[selector] || [])[0] || null; },
    querySelectorAll(selector) { return map[selector] || []; }
  };
}

test('simple provider modules exist', () => {
  assert.ok(chatgpt);
  assert.ok(claude);
});

test('ChatGPT verifies current semantic rendered user turn before success', async () => {
  const composer = element();
  const send = element();
  const user = element({ text:'You said: Activation metric?', attrs:{'data-turn':'user','data-turn-id':'t1'} });
  const doc = docWith({
    '#prompt-textarea':[composer],
    'button[aria-label="Send prompt"]':[send],
    'section[data-turn="user"][data-turn-id]':[user]
  });
  const adapter = chatgpt.createSimpleChatGptAdapter({ doc, writeInMain:async text => {
    composer.textContent = text; composer.innerText = text; composer.value = text;
    return { ok:true, matches:true };
  } });
  assert.equal(adapter.isReady(), true);
  assert.equal(await adapter.write('Activation metric?'), true);
  composer.innerText = 'Activation  metric?'; composer.textContent = 'Activation  metric?'; composer.value = 'Activation  metric?';
  assert.equal(adapter.verifyComposer('Activation metric?'), true);
  assert.equal(adapter.submit(), true);
  assert.equal(await adapter.verifyRenderedTurn('Activation metric?', { timeoutMs:0 }), true);
  assert.deepEqual(adapter.readUserTurns(), [{ id:'t1', text:'Activation metric?' }]);
});

test('ChatGPT reads the current user bubble and assistant response markers', async () => {
  const composer = element();
  const send = element();
  const user = element({ text:'You are a Product Manager interview assistant. Answer the interviewer', attrs:{'data-user-message-bubble':'true'} });
  user.closest = selector => selector === '[data-accepted-prompt-id]' ? { getAttribute:() => 'prompt-1' } : null;
  const assistant = element({ text:'Absolutely. Please share the interviewer question.', attrs:{'data-chatgpt-assistant-response':''} });
  const doc = docWith({
    'div[contenteditable="true"][role="textbox"]':[composer],
    'button[aria-label="Send prompt"]':[send],
    '[data-user-message-bubble="true"]':[user],
    '[data-chatgpt-assistant-response]':[assistant]
  });
  const adapter = chatgpt.createSimpleChatGptAdapter({ doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(adapter.isReady(), true);
  assert.deepEqual(adapter.readUserTurns(), [{ id:'prompt-1', text:'You are a Product Manager interview assistant. Answer the interviewer' }]);
  assert.equal(await adapter.verifyRenderedTurn('You are a Product Manager interview assistant.', { timeoutMs:0 }), true);
  assert.equal(adapter.readLatestAssistantText(), 'Absolutely. Please share the interviewer question.');
});

test('Claude MAIN writer updates Tiptap editor and emits bubbled input', () => {
  let setContentArg = null;
  let inputEvents = 0;
  const composer = element();
  composer.editor = {
    commands: { setContent(value) { setContentArg = value; return true; } },
    getText() { return 'Tradeoff?'; }
  };
  composer.dispatchEvent = event => { if (event.type === 'input') inputEvents += 1; return true; };
  const doc = docWith({ 'div[contenteditable="true"].ProseMirror':[composer] });
  const result = runMainWriter('claude', doc, 'Tradeoff?');
  assert.equal(result.ok, true);
  assert.equal(inputEvents, 1);
  assert.ok(setContentArg);
});

test('Claude ignores timestamp chrome when reading user turns', () => {
  const user = element({ text:'Tradeoff?', attrs:{'data-testid':'user-message'} });
  const chrome = element({ text:'1 minute ago\n2:15 PM', attrs:{'data-testid':'user-message-timestamp'} });
  const doc = docWith({
    '[data-testid="user-message"]':[user],
    '[data-testid*="user-message"]':[user, chrome]
  });
  const adapter = claude.createSimpleClaudeAdapter({ doc, writeInMain:async () => ({ ok:true }) });
  assert.deepEqual(adapter.readUserTurns(), [{ id:'claude-user-1', text:'Tradeoff?' }]);
});

test('Claude keeps a real question that begins with a relative time', () => {
  const question = 'Yesterday, our activation rate fell by 20%. How would you investigate?';
  const user = element({ text:question, attrs:{'data-testid':'user-message','data-message-id':'y1'} });
  const chrome = element({ text:'Yesterday', attrs:{'data-testid':'user-message-timestamp'} });
  const doc = docWith({
    '[data-testid="user-message"]':[user],
    '[data-testid*="user-message"]':[user, chrome]
  });
  const adapter = claude.createSimpleClaudeAdapter({ doc, writeInMain:async () => ({ ok:true }) });
  assert.deepEqual(adapter.readUserTurns(), [{ id:'y1', text:question }]);
});

test('Claude conversation read skips timestamp chrome between a question and its reply', () => {
  const question = 'Yesterday, our activation rate fell by 20%. How would you investigate?';
  const user = element({ text:question, attrs:{'data-testid':'user-message','data-message-id':'y1'} });
  const chrome = element({ text:'1 minute ago\n2:15 PM', attrs:{'data-testid':'user-message-timestamp'} });
  const answer = element({ text:'Start with the funnel.', attrs:{'data-testid':'assistant-message','data-message-id':'a1'} });
  const doc = docWith({
    '[data-testid="user-message"]':[user],
    '[data-testid*="user-message"]':[user, chrome],
    '[data-testid="assistant-message"]':[answer]
  });
  const adapter = claude.createSimpleClaudeAdapter({ doc, writeInMain:async () => ({ ok:true }) });
  assert.deepEqual(adapter.readUserTurns(), [{ id:'y1', text:question }]);
  assert.deepEqual(adapter.readConversationTurns(), [
    { id:'y1', role:'user', text:question },
    { id:'a1', role:'assistant', text:'Start with the funnel.' }
  ]);
});

test('Claude adapter never reports write success without MAIN bridge acknowledgement', async () => {
  const composer = element({ text:'Tradeoff?' });
  const send = element();
  const user = element({ text:'Tradeoff?', attrs:{'data-testid':'user-message'} });
  const doc = docWith({
    'div[contenteditable="true"].ProseMirror':[composer],
    'button[aria-label="Send message"]':[send],
    '[data-testid="user-message"]':[user]
  });
  const failed = claude.createSimpleClaudeAdapter({ doc, writeInMain: async () => ({ ok:false }) });
  assert.equal(await failed.write('Tradeoff?'), false);
  const adapter = claude.createSimpleClaudeAdapter({ doc, writeInMain: async () => ({ ok:true, matches:true }) });
  assert.equal(adapter.isReady(), true);
  assert.equal(await adapter.write('Tradeoff?'), true);
  composer.innerText = 'Tradeoff?\n'; composer.textContent = 'Tradeoff?\n';
  assert.equal(adapter.verifyComposer('Tradeoff?'), true);
  assert.equal(adapter.submit(), true);
  assert.equal(await adapter.verifyRenderedTurn('Tradeoff?', { timeoutMs:0 }), true);
  assert.deepEqual(adapter.readUserTurns(), [{ id:'claude-user-1', text:'Tradeoff?' }]);
});

test('ChatGPT MAIN writer uses framework editor state when available', () => {
  let setContentArg = null;
  let inputEvents = 0;
  const composer = element();
  composer.editor = {
    commands:{ setContent(value) { setContentArg = value; composer.textContent = 'Activation metric?'; return true; } },
    getText() { return composer.textContent; }
  };
  composer.dispatchEvent = event => { if (event.type === 'input') inputEvents += 1; return true; };
  const doc = docWith({ '#prompt-textarea':[composer] });
  const result = runMainWriter('chatgpt', doc, 'Activation metric?');
  assert.equal(result.ok, true);
  assert.equal(inputEvents, 1);
  assert.ok(setContentArg);
});

test('ChatGPT exposes latest assistant text for one-shot review only', () => {
  const assistant = element({ text:'A concise product answer.' });
  const doc = docWith({ 'section[data-turn="assistant"]':[assistant] });
  const adapter = chatgpt.createSimpleChatGptAdapter({ doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(adapter.readLatestAssistantText(), 'A concise product answer.');
});

test('Claude exposes latest assistant text for one-shot review only', () => {
  const assistant = element({ text:'A concise Claude answer.' });
  const doc = docWith({ '[data-testid="assistant-message"]':[assistant] });
  const adapter = claude.createSimpleClaudeAdapter({ doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(adapter.readLatestAssistantText(), 'A concise Claude answer.');
});

test('ChatGPT MAIN writer synchronizes ProseMirror state without node.editor', () => {
  const events = [];
  let inserted = null;
  let selected = false;
  const composer = element();
  composer.tagName = 'DIV';
  composer.value = undefined;
  composer.focus = () => {};
  composer.dispatchEvent = event => { events.push(event.type); return true; };
  const selection = { removeAllRanges() {}, addRange() { selected = true; } };
  const range = { selectNodeContents(node) { assert.equal(node, composer); } };
  const doc = docWith({ '#prompt-textarea':[composer] });
  doc.defaultView = { getSelection:() => selection };
  doc.createRange = () => range;
  doc.execCommand = (name, _showUi, value) => {
    assert.equal(name, 'insertText');
    inserted = value;
    composer.textContent = value;
    composer.innerText = value;
    return true;
  };
  const result = runMainWriter('chatgpt', doc, 'Activation metric?');
  assert.equal(result.ok, true);
  assert.equal(inserted, 'Activation metric?');
  assert.equal(selected, true);
  assert.deepEqual(events, ['beforeinput', 'input']);
});

test('ChatGPT MAIN writer uses React before-input fallback when Send state is absent', () => {
  let beforeInputCalls = 0;
  const composer = element();
  composer.tagName = 'DIV';
  composer.value = undefined;
  composer.focus = () => {};
  composer.dispatchEvent = () => true;
  const form = { __reactPropsTest:{ onBeforeInputCapture(event) {
    beforeInputCalls += 1;
    assert.equal(event.data, 'Activation metric?');
    assert.equal(event.target, composer);
  } } };
  composer.closest = selector => selector === 'form' ? form : null;
  const doc = docWith({ '#prompt-textarea':[composer] });
  doc.defaultView = { getSelection:() => ({ removeAllRanges(){}, addRange(){} }) };
  doc.createRange = () => ({ selectNodeContents(){} });
  doc.execCommand = (_name, _ui, value) => { composer.innerText = value; composer.textContent = value; return true; };
  const result = runMainWriter('chatgpt', doc, 'Activation metric?');
  assert.equal(result.ok, true);
  assert.equal(beforeInputCalls, 1);
});

test('ChatGPT submits through the composer form when current UI has no Send button', () => {
  let submitted = 0;
  const composer = element({ text:'Activation metric?' });
  composer.closest = selector => selector === 'form' ? {
    requestSubmit() { submitted += 1; }
  } : null;
  const doc = docWith({ '#prompt-textarea':[composer] });
  const adapter = chatgpt.createSimpleChatGptAdapter({ doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(adapter.submit(), true);
  assert.equal(submitted, 1);
});

test('Claude submits with Enter when current UI has no Send button', () => {
  const events = [];
  const composer = element({ text:'Tradeoff?' });
  composer.dispatchEvent = event => { events.push({ type:event.type, key:event.key, code:event.code }); return false; };
  const doc = docWith({ 'div[contenteditable="true"].ProseMirror':[composer] });
  doc.defaultView = { KeyboardEvent:class {
    constructor(type, init = {}) { this.type = type; Object.assign(this, init); }
  } };
  const adapter = claude.createSimpleClaudeAdapter({ doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(adapter.submit(), true);
  assert.deepEqual(events, [{ type:'keydown', key:'Enter', code:'Enter' }]);
});

test('Claude Enter fallback focuses the exact composer and fails closed if focus cannot move', () => {
  const makeDoc = ({ allowFocus }) => {
    const events = [];
    const other = element({ text:'other' });
    const composer = element({ text:'Tradeoff?' });
    const doc = docWith({ 'div[contenteditable="true"].ProseMirror':[composer] });
    doc.activeElement = other;
    composer.focus = () => { if (allowFocus) doc.activeElement = composer; };
    composer.dispatchEvent = event => { events.push(event.type); return false; };
    doc.defaultView = { KeyboardEvent:class { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } } };
    return { doc, composer, events };
  };

  const focused = makeDoc({ allowFocus:true });
  const ok = claude.createSimpleClaudeAdapter({ doc:focused.doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(ok.submit(), true);
  assert.equal(focused.doc.activeElement, focused.composer);
  assert.deepEqual(focused.events, ['keydown']);

  const blocked = makeDoc({ allowFocus:false });
  const fail = claude.createSimpleClaudeAdapter({ doc:blocked.doc, writeInMain:async () => ({ ok:true, matches:true }) });
  assert.equal(fail.submit(), false);
  assert.deepEqual(blocked.events, []);
});
