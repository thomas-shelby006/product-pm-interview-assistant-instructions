import test from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../simple/deliver-turn.js').catch(() => null);
import { textsMatchRendered } from '../simple/protocol.js';
const turn = { sessionId:'s1', turnId:'t1', text:'Metric?', kind:'question' };

test('simple delivery module exists', () => assert.ok(mod));

test('delivery succeeds only after write submit and rendered proof', async () => {
  const calls = [];
  const stages = [];
  let sent = false;
  const adapter = {
    async write(text) { calls.push(['write',text]); return true; },
    verifyComposer(text) { calls.push(['verifyComposer',text]); return !sent; },
    submit() { calls.push(['submit']); sent = true; return true; },
    async verifyRenderedTurn(text) { calls.push(['rendered',text]); return true; }
  };
  const result = await mod.deliverTurn({ adapter, turn, onStage:value => stages.push(value.stage) });
  assert.equal(result.stage, 'rendered');
  assert.deepEqual(calls.map(value => value[0]), ['write','verifyComposer','submit','verifyComposer','rendered']);
  assert.deepEqual(stages, ['composer_written','submitted','rendered']);
});

test('composer fill without submit is failure', async () => {
  const adapter = {
    async write() { return true; },
    verifyComposer() { return true; },
    submit() { return false; },
    async verifyRenderedTurn() { throw new Error('must not verify'); }
  };
  const result = await mod.deliverTurn({ adapter, turn, submitTimeoutMs:0 });
  assert.equal(result.stage, 'failed');
  assert.equal(result.reason, 'submit_unavailable');
});

test('already rendered boot text is complete without rewriting the composer', async () => {
  const calls = [];
  const adapter = {
    readUserTurns() { return [{ id:'b1', text:'Please use this. You are a Product Manager interview assistant. Extra note' }]; },
    async write(text) { calls.push(['write',text]); return true; },
    verifyComposer() { return true; },
    submit() { calls.push(['submit']); return true; },
    async verifyRenderedTurn() { calls.push(['rendered']); return true; }
  };
  const result = await mod.deliverTurn({
    adapter,
    turn:{ sessionId:'s1', turnId:'boot:1', text:'You are a Product Manager interview assistant.', kind:'boot' }
  });
  assert.equal(result.stage, 'rendered');
  assert.equal(result.reason, 'already_present');
  assert.deepEqual(calls, []);
});

test('delivery appends an existing composer draft and waits until send clears the box', async () => {
  let box = 'Boot prompt';
  const adapter = {
    composerText:() => box,
    async write(text) { box = text; return true; },
    verifyComposer(text) { return box === text; },
    submit() { box = ''; return true; },
    async verifyRenderedTurn(text) { return text === 'Boot prompt\nMetric?'; }
  };
  const result = await mod.deliverTurn({ adapter, turn });
  assert.equal(result.stage, 'rendered');
  assert.equal(box, '');
});

test('delivery ignores placeholder drafts and does not append an incoming question twice', async () => {
  const writes = [];
  const make = box => ({
    composerText:() => box,
    async write(text) { writes.push(text); box = text; return true; },
    verifyComposer(text) { return box === text; },
    submit() { box = ''; return true; },
    async verifyRenderedTurn() { return true; }
  });
  assert.equal((await mod.deliverTurn({ adapter:make('Ask ChatGPT'), turn })).stage, 'rendered');
  assert.equal((await mod.deliverTurn({ adapter:make('Boot prompt\nMetric?'), turn })).stage, 'rendered');
  assert.equal((await mod.deliverTurn({ adapter:make('Boot prompt Metric?'), turn })).stage, 'rendered');
  assert.deepEqual(writes, ['Metric?', 'Boot prompt\nMetric?', 'Boot prompt Metric?']);
});

test('a short prompt that ends in a period is verified after it renders', async () => {
  let box = '';
  const turns = [];
  const adapter = {
    readUserTurns:() => turns,
    async write(text) { box = text; return true; },
    verifyComposer(text) { return box === text; },
    submit() { turns.push({ id:'short-1', text:box }); box = ''; return true; },
    async verifyRenderedTurn(text) { return turns.some(turn => textsMatchRendered(turn.text, text)); }
  };
  const result = await mod.deliverTurn({
    adapter,
    turn:{ sessionId:'s1', turnId:'short', text:'Introduce yourself.', kind:'question' }
  });
  assert.equal(result.stage, 'rendered');
});

test('a later question is delivered even when the previous question shares its opening', async () => {
  const shared = 'You are interviewing for a marketplace. Given declining conversion over the last two quarters, how would you improve user ';
  const previous = `${shared}acquisition?`;
  const next = `${shared}retention?`;
  let box = '';
  const turns = [{ id:'q1', text:previous }];
  const adapter = {
    readUserTurns:() => turns,
    async write(text) { box = text; return true; },
    verifyComposer(text) { return box === text; },
    submit() { turns.push({ id:'q2', text:box }); box = ''; return true; },
    renderedBaseline:() => new Set(),
    async verifyRenderedTurn(text) { return turns.some(turn => textsMatchRendered(turn.text, text)); }
  };
  const result = await mod.deliverTurn({
    adapter,
    turn:{ sessionId:'s1', turnId:'q2', text:next, kind:'question' }
  });
  assert.equal(result.stage, 'rendered');
  assert.equal(result.reason, undefined);
  assert.equal(turns.at(-1).text, next);
});

test('submit without rendered provider turn is failure', async () => {
  let submitted = false;
  const adapter = {
    async write() { return true; },
    verifyComposer() { return !submitted; },
    submit() { submitted = true; return true; },
    async verifyRenderedTurn() { return false; }
  };
  const result = await mod.deliverTurn({ adapter, turn });
  assert.equal(result.stage, 'failed');
  assert.equal(result.reason, 'render_not_verified');
});
