import test from 'node:test';
import assert from 'node:assert/strict';
import { readVisibleConversation } from '../simple/dom.js';
import { createSimpleContentRuntime } from '../simple/content-runtime.js';

function node(index, text, attributes = {}, parentElement = null) {
  return {
    order:index, innerText:text, textContent:text, parentElement, hidden:false,
    getAttribute(name) { return attributes[name] ?? null; },
    compareDocumentPosition(other) { return this.order < other.order ? 4 : 2; }
  };
}
function fakeDocument(map) {
  return { querySelectorAll(selector) { return map[selector] || []; } };
}
function fakePort() {
  const listeners = [];
  const messages = [];
  return {
    messages,
    onMessage:{ addListener(listener) { listeners.push(listener); } },
    postMessage(message) { messages.push(message); },
    emit(message) { for (const listener of listeners) listener(message); }
  };
}

test('explicit conversation DOM read preserves order, identical questions and line breaks without a 20-turn cap', () => {
  const users = [];
  const assistants = [];
  for (let index = 0; index < 30; index += 1) {
    users.push(node(index * 2, index === 0 || index === 1 ? 'Repeat?' : `Question ${index}`,
      { 'data-turn-id':`user-${index}` }));
    assistants.push(node(index * 2 + 1, index === 0 ? 'First line\\nSecond line' : `Answer ${index}`));
  }
  const doc = fakeDocument({ user:users, assistant:assistants });
  const turns = readVisibleConversation(doc, { userSelectors:['user'], assistantSelectors:['assistant'] });
  assert.equal(turns.length, 60);
  assert.deepEqual(turns.slice(0, 4).map(value => value.role), ['user','assistant','user','assistant']);
  assert.equal(turns[0].text, 'Repeat?');
  assert.equal(turns[2].text, 'Repeat?');
  assert.notEqual(turns[0].id, turns[2].id);
  assert.equal(turns[1].text, 'First line\\nSecond line');
  assert.equal(turns.at(-1).text, 'Answer 29');
});

test('provider wrapper and nested matching message are not exported twice', () => {
  const wrapper = node(1, 'Answer');
  const nested = node(2, 'Answer', {}, wrapper);
  const hidden = node(3, 'Secret', { 'aria-hidden':'true' });
  const doc = fakeDocument({ outer:[wrapper], inner:[nested,hidden] });
  const turns = readVisibleConversation(doc, { assistantSelectors:['outer','inner'] });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].text, 'Answer');
});

test('content runtime does not scrape conversations during start or review; export is uncapped', () => {
  const port = fakePort();
  let exports = 0;
  const turns = Array.from({ length:45 }, (_, index) => ({ id:`u${index}`, role:'user', text:`Question ${index}` }));
  const adapter = {
    readUserTurns:() => turns,
    readConversationTurns() { exports += 1; return turns; }
  };
  const runtime = createSimpleContentRuntime({
    config:{ sessionId:'s-export', role:'sender', provider:'chatgpt' },
    adapter, port
  });
  runtime.start();
  assert.equal(exports, 0);
  port.emit({ type:'inspect_request', requestId:'review', scope:'review' });
  assert.equal(exports, 0);
  assert.equal(port.messages.find(message => message.requestId === 'review')?.result?.recentQuestions.length, 20);
  port.emit({ type:'inspect_request', requestId:'export', scope:'export' });
  assert.equal(exports, 1);
  const result = port.messages.find(message => message.requestId === 'export');
  assert.equal(result.result.available, true);
  assert.equal(result.result.turns.length, 45);
});

test('export reports unsupported adapter without raw document fallback', () => {
  const port = fakePort();
  createSimpleContentRuntime({
    config:{ sessionId:'s-export', role:'receiver', provider:'claude' }, adapter:{}, port
  }).start();
  port.emit({ type:'inspect_request', requestId:'missing', scope:'export' });
  assert.deepEqual(port.messages.find(message => message.requestId === 'missing').result, {
    available:false, role:'receiver', provider:'claude', reason:'export_not_supported', turns:[]
  });
});

test('both provider adapters export their ordered user and assistant turns', async () => {
  const { createSimpleChatGptAdapter } = await import('../simple/adapters/chatgpt.js');
  const { createSimpleClaudeAdapter } = await import('../simple/adapters/claude.js');
  const chatUser = node(0, 'You said: Roadmap?', { 'data-turn-id':'cg-1' });
  const chatAnswer = node(1, 'Prioritize impact.', { 'data-message-id':'cg-2' });
  const cgDoc = fakeDocument({
    'section[data-turn="user"][data-turn-id]':[chatUser],
    'section[data-turn="assistant"]':[chatAnswer]
  });
  const claudeUser = node(0, 'Execution tradeoffs?', { 'data-message-id':'cl-1' });
  const claudeAnswer = node(1, 'Balance scope and speed.', { 'data-message-id':'cl-2' });
  const clDoc = fakeDocument({
    '[data-testid="user-message"]':[claudeUser],
    '[data-testid="assistant-message"]':[claudeAnswer]
  });
  assert.deepEqual(createSimpleChatGptAdapter({doc:cgDoc}).readConversationTurns(),
    [{id:'cg-1',role:'user',text:'Roadmap?'},{id:'cg-2',role:'assistant',text:'Prioritize impact.'}]);
  assert.deepEqual(createSimpleClaudeAdapter({doc:clDoc,writeInMain:async()=>({ok:true})}).readConversationTurns(),
    [{id:'cl-1',role:'user',text:'Execution tradeoffs?'},{id:'cl-2',role:'assistant',text:'Balance scope and speed.'}]);
});

test('worker export uses existing role ports, handles partial results and stores no raw transcript', async () => {
  const store = new Map();
  let onConnect;
  const storage = {
    async get(key) { return store.has(key) ? {[key]:store.get(key)} : {}; },
    async set(values) { for (const [key, value] of Object.entries(values)) store.set(key,value); }
  };
  globalThis.chrome = {
    runtime:{
      onConnect:{ addListener(callback) { onConnect=callback; } },
      getManifest:() => ({version:'0.12.1'}),
      getURL: value => `chrome-extension://fixture/${value}`
    },
    storage:{session:storage},
    action:{onClicked:{addListener() {}}},
    windows:{}
  };
  await import('../simple/service-worker.js?export-integration-test');
  const makePort = (name, inspect = null) => {
    const listeners = [];
    const disconnect = [];
    const messages = [];
    const port = {
      name:'pmia-simple',
      messages,
      onMessage:{addListener(callback) {listeners.push(callback);}},
      onDisconnect:{addListener(callback) {disconnect.push(callback);}},
      postMessage(message) {
        messages.push(message);
        if (message.type === 'inspect_request' && inspect) queueMicrotask(() => port.emit({
          type:'inspect_result', requestId:message.requestId, result:inspect
        }));
      },
      emit(message) { for (const listener of listeners) listener(message); }
    };
    onConnect(port);
    return port;
  };
  async function requestExport(sessionId, configured, roleResponses) {
    store.set(`pmia_simple_meta_v1_${sessionId}`,{
      sessionId, roles:configured, windows:{}, layout:null
    });
    for (const [role, response] of Object.entries(roleResponses)) {
      const port = makePort(role,response);
      port.emit({type:'register',sessionId,role,provider:configured[role]});
    }
    const ui = makePort('ui');
    ui.emit({type:'ui_register',sessionId,client:'cockpit'});
    ui.emit({type:'ui_command',sessionId,command:'export_conversations',requestId:`export-${sessionId}`});
    for (let tries=0; tries<30; tries++) {
      const reply = ui.messages.find(message => message.type === 'ui_result' && message.requestId === `export-${sessionId}`);
      if (reply) return reply.result;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('worker did not answer export request');
  }
  const rendered = {available:true,turns:[{id:'q1',role:'user',text:'Measure retention?'},{id:'a1',role:'assistant',text:'Cohorts.'}]};
  const full = await requestExport('three',{sender:'chatgpt',receiver:'chatgpt',comparison:'claude'},
    {sender:rendered,receiver:rendered,comparison:rendered});
  assert.equal(full.ok,true);
  assert.equal(full.data.capture.complete,true);
  assert.equal(full.data.windows.comparison.provider,'claude');
  assert.equal(full.data.windows.receiver.turns[1].text,'Cohorts.');

  const partial = await requestExport('partial',{sender:'chatgpt',receiver:'claude'},
    {sender:rendered,receiver:{available:false,role:'receiver',reason:'extraction_failed',turns:[]}});
  assert.equal(partial.data.capture.complete,false);
  assert.deepEqual(partial.data.capture.incompleteRoles,['receiver']);
  assert.equal(partial.data.windows.comparison,undefined);
  const storedJson = JSON.stringify([...store.values()]);
  assert.doesNotMatch(storedJson,/Measure retention\\?|Cohorts\\./);
});
