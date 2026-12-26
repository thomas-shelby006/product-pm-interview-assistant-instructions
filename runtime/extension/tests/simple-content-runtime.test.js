import test from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../simple/content-runtime.js').catch(() => null);

function fakePort() {
  const listeners = [];
  const sent = [];
  return {
    sent,
    postMessage(value) {
      sent.push(value);
      if (value.type === 'turn') queueMicrotask(() => this.emit({ type:'turn_accepted', turnId:value.turn.turnId, accepted:true }));
    },
    onMessage:{ addListener(fn) { listeners.push(fn); } },
    emit(value) { for (const fn of listeners) fn(value); }
  };
}

test('simple content runtime module exists', () => assert.ok(mod));

test('sender posts a new rendered turn directly to its long-lived port', async () => {
  const port = fakePort();
  let turns = [{ id:'old', text:'Old' }];
  const adapter = { readUserTurns:() => turns };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port
  });
  runtime.start();
  turns = [{ id:'old', text:'Old' }, { id:'new', text:'New?' }];
  await runtime.scanSender();
  assert.equal(port.sent[0].type, 'register');
  assert.equal(port.sent.find(item => item.type === 'stage')?.stage, 'captured');
  assert.equal(port.sent.find(item => item.type === 'turn')?.turn.turnId, 'new');
});

test('answer runtime returns terminal result only after delivery contract completes', async () => {
  const port = fakePort();
  const calls = [];
  const adapter = {
    async write(text) { calls.push(['write',text]); return true; },
    verifyComposer() { return !calls.some(value => value[0] === 'submit'); },
    submit() { calls.push(['submit']); return true; },
    async verifyRenderedTurn() { calls.push(['rendered']); return true; }
  };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'receiver', provider:'claude' }, adapter, port
  });
  runtime.start();
  port.emit({ type:'deliver', requestId:'r1', turn:{ sessionId:'s1', turnId:'t1', text:'Q?', kind:'question' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  const result = port.sent.find(value => value.type === 'delivery_result');
  assert.ok(result);
  assert.equal(result.requestId, 'r1');
  assert.equal(result.result.stage, 'rendered');
  assert.deepEqual(calls.map(value => value[0]), ['write','submit','rendered']);
});

test('sender inspection returns recent questions only when explicitly requested', () => {
  const port = fakePort();
  const adapter = { readUserTurns:() => Array.from({ length:22 }, (_, i) => ({ id:`q${i}`, text:`Q${i}` })) };
  const runtime = mod.createSimpleContentRuntime({ config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port });
  runtime.start();
  port.emit({ type:'inspect_request', requestId:'i1', scope:'review' });
  const result = port.sent.find(value => value.type === 'inspect_result');
  assert.equal(result.requestId, 'i1');
  assert.equal(result.result.recentQuestions.length, 20);
  assert.equal(result.result.recentQuestions[0].id, 'q2');
});

test('answer inspection returns metrics without raw answer text', () => {
  const port = fakePort();
  const adapter = { readLatestAssistantText:() => 'one two three four' };
  const runtime = mod.createSimpleContentRuntime({ config:{ sessionId:'s1', role:'receiver', provider:'claude' }, adapter, port });
  runtime.start();
  port.emit({ type:'inspect_request', requestId:'i2', scope:'review' });
  const result = port.sent.find(value => value.type === 'inspect_result');
  assert.equal(result.result.available, true);
  assert.equal(result.result.metrics.wordCount, 4);
  assert.equal('text' in result.result, false);
});

test('sender boot delivery writes only when the last rendered messages do not already contain boot text', async () => {
  const port = fakePort();
  const calls = [];
  let turns = [];
  const adapter = {
    isReady:() => true,
    readUserTurns:() => turns,
    async write(text) { calls.push(['write',text]); turns = [{ id:'boot-1', text }]; return true; },
    verifyComposer() { return !calls.some(value => value[0] === 'submit'); },
    submit() { calls.push(['submit']); return true; },
    async verifyRenderedTurn() { calls.push(['rendered']); return true; }
  };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port
  });
  runtime.start();
  port.emit({ type:'deliver_boot', requestId:'b1', turn:{ sessionId:'s1', turnId:'boot:1', text:'You are a Product Manager interview assistant.', kind:'boot' } });
  await new Promise(resolve => setTimeout(resolve, 30));
  const first = port.sent.find(value => value.type === 'delivery_result' && value.requestId === 'b1');
  assert.equal(first?.result.stage, 'rendered');
  assert.deepEqual(calls.map(value => value[0]), ['write','submit','rendered']);
  assert.equal(port.sent.find(value => value.type === 'turn')?.turn.text, 'You are a Product Manager interview assistant.');

  port.emit({ type:'deliver_boot', requestId:'b2', turn:{ sessionId:'s1', turnId:'boot:2', text:'You are a Product Manager interview assistant.', kind:'boot' } });
  await new Promise(resolve => setTimeout(resolve, 30));
  const second = port.sent.find(value => value.type === 'delivery_result' && value.requestId === 'b2');
  assert.equal(second?.result.reason, 'already_present');
  assert.equal(calls.filter(value => value[0] === 'write').length, 1);
});

test('sender still forwards boot to the answer windows when Window 1 render proof fails after submit', async () => {
  const port = fakePort();
  let sent = false;
  const adapter = {
    isReady:() => true,
    readUserTurns:() => [],
    async write() { return true; },
    verifyComposer() { return !sent; },
    submit() { sent = true; return true; },
    async verifyRenderedTurn() { return false; }
  };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port
  });
  runtime.start();
  port.emit({ type:'deliver_boot', requestId:'b3', turn:{ sessionId:'s1', turnId:'boot:3', text:'You are a Product Manager interview assistant.', kind:'boot' } });
  await new Promise(resolve => setTimeout(resolve, 40));
  const result = port.sent.find(value => value.type === 'delivery_result' && value.requestId === 'b3');
  assert.equal(result?.result.stage, 'rendered');
  assert.equal(port.sent.find(value => value.type === 'turn')?.turn.text, 'You are a Product Manager interview assistant.');
});

test('sender forwards the answered question when an earlier Window 1 user turn never received a reply', async () => {
  const port = fakePort();
  let users = [];
  let convo = [];
  const adapter = { readUserTurns:() => users, readConversationTurns:() => convo };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port
  });
  runtime.start();
  users = [{ id:'failed', text:'Canceled first attempt?' }, { id:'ok', text:'What is a north star metric?' }];
  convo = [
    { role:'user', text:'Canceled first attempt?' },
    { role:'user', text:'What is a north star metric?' },
    { role:'assistant', text:'A north star metric is the one measure of delivered value.' }
  ];
  await runtime.scanSender();
  const sent = port.sent.filter(value => value.type === 'turn');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].turn.text, 'What is a north star metric?');
});

test('sender forwards an answered Claude question when timestamp chrome sits before the reply', async () => {
  const { createSimpleClaudeAdapter } = await import('../simple/adapters/claude.js');
  const port = fakePort();
  const nodes = [];
  const doc = {
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      if (selector === '[data-testid="user-message"]') return nodes.filter(node => node.attrs['data-testid'] === 'user-message');
      if (selector === '[data-testid*="user-message"]') return nodes.filter(node => String(node.attrs['data-testid'] || '').includes('user-message'));
      if (selector === '[data-testid="assistant-message"]' || selector === '[data-testid*="assistant-message"]') return nodes.filter(node => node.attrs['data-testid'] === 'assistant-message');
      return [];
    }
  };
  const adapter = createSimpleClaudeAdapter({ doc, writeInMain:async () => ({ ok:true }) });
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'claude' }, adapter, port
  });
  runtime.start();
  const add = (text, attrs) => {
    const node = {
      textContent:text, innerText:text, attrs, parentElement:null, hidden:false,
      getAttribute(name) { return this.attrs[name] ?? null; },
      compareDocumentPosition(other) { return nodes.indexOf(this) < nodes.indexOf(other) ? 4 : 2; }
    };
    nodes.push(node);
  };
  add('Tradeoff?', { 'data-testid':'user-message', 'data-message-id':'q1' });
  add('1 minute ago\n2:15 PM', { 'data-testid':'user-message-timestamp' });
  add('A tradeoff is a choice between two goods.', { 'data-testid':'assistant-message' });
  await runtime.scanSender();
  const sent = port.sent.filter(value => value.type === 'turn');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].turn.text, 'Tradeoff?');
});

test('sender keeps the answered question when conversation chrome is absent from user turns', async () => {
  const port = fakePort();
  let users = [];
  let convo = [];
  const adapter = { readUserTurns:() => users, readConversationTurns:() => convo };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'claude' }, adapter, port
  });
  runtime.start();
  users = [{ id:'q1', text:'Tradeoff?' }];
  convo = [
    { role:'user', text:'Tradeoff?' },
    { role:'user', text:'1 minute ago\n2:15 PM' },
    { role:'assistant', text:'A tradeoff is a choice between two goods.' }
  ];
  await runtime.scanSender();
  const sent = port.sent.filter(value => value.type === 'turn');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].turn.text, 'Tradeoff?');
});

test('sender waits for the Window 1 assistant reply before forwarding a growing question', async () => {
  const port = fakePort();
  let users = [];
  let convo = [];
  const adapter = { readUserTurns:() => users, readConversationTurns:() => convo };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port
  });
  runtime.start();
  users = [{ id:'q1', text:'Introduce' }];
  convo = [{ role:'user', text:'Introduce' }];
  await runtime.scanSender();
  users = [{ id:'q1', text:'Introduce yourself.' }];
  convo = [{ role:'user', text:'Introduce yourself.' }];
  await runtime.scanSender();
  assert.equal(port.sent.filter(value => value.type === 'turn').length, 0);
  convo = [{ role:'user', text:'Introduce yourself.' }, { role:'assistant', text:'Hi, I am a product manager.' }];
  await runtime.scanSender();
  const sent = port.sent.filter(value => value.type === 'turn');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].turn.text, 'Introduce yourself.');
});

test('sender does not forward the boot prompt again after Window 1 renders it', async () => {
  const port = fakePort();
  const boot = 'You are a Product Manager interview assistant.';
  let turns = [];
  let sent = false;
  const adapter = {
    isReady:() => true,
    readUserTurns:() => turns,
    async write(text) { turns = [{ id:'chatgpt-user-1', text }]; return true; },
    verifyComposer() { return !sent; },
    submit() { sent = true; return true; },
    async verifyRenderedTurn() { return true; }
  };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s1', role:'sender', provider:'chatgpt' }, adapter, port
  });
  runtime.start();
  port.emit({ type:'deliver_boot', requestId:'b4', turn:{ sessionId:'s1', turnId:'boot:4', text:boot, kind:'boot' } });
  await new Promise(resolve => setTimeout(resolve, 30));
  turns = [{ id:'prompt-boot', text:boot }];
  await runtime.scanSender();
  assert.equal(port.sent.filter(value => value.type === 'turn').length, 1);
});

test('resumed sender scans current DOM instead of baselining first live turn', async () => {
  const port = fakePort();
  const adapter = { readUserTurns:() => [{ id:'first-live', text:'Activation metric?' }] };
  const runtime = mod.createSimpleContentRuntime({
    config:{ sessionId:'s-nav', role:'sender', provider:'chatgpt' },
    adapter,
    port,
    senderState:{ resumed:true, initialSeen:[] }
  });
  runtime.start();
  await new Promise(resolve => setImmediate(resolve));
  const captured = port.sent.find(value => value.type === 'stage' && value.stage === 'captured');
  const turn = port.sent.find(value => value.type === 'turn');
  assert.equal(captured?.turnId, 'first-live');
  assert.equal(turn?.turn?.turnId, 'first-live');
});
