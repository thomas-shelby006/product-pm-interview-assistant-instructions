import test from 'node:test';
import assert from 'node:assert/strict';
import { alreadyRendered, compareKey, makeTurn, normalizeText, textsEqual, textsMatchRendered } from '../simple/protocol.js';

test('normalizeText keeps punctuation while collapsing unicode spaces and zero-width characters', () => {
  assert.equal(normalizeText('  Activation\u00a0metric?\u200b  '), 'Activation metric?');
  assert.equal(textsEqual('Line one\nLine two', 'Line one Line two'), true);
  assert.equal(compareKey('Keep? Yes!'), 'Keep? Yes!');
});

test('captured turns are stored as normalized text', () => {
  const turn = makeTurn({ sessionId:'s1', turnId:'t1', text:'  Hello\u00a0there?  ' });
  assert.equal(turn.text, 'Hello there?');
});

test('boot already-present search checks the last two rendered messages and allows extra surrounding text', () => {
  const boot = 'You are a Product Manager interview assistant.';
  assert.equal(alreadyRendered([{ text:'Earlier' }, { text:`Note: ${boot} Thanks` }], boot)?.text.includes(boot), true);
  assert.equal(alreadyRendered([{ text:boot }, { text:'Unrelated' }, { text:'Later' }], boot), null);
  assert.equal(alreadyRendered([{ text:'Activation metric?' }], 'Activation metric?')?.text, 'Activation metric?');
  assert.equal(alreadyRendered([{ text:'Please discuss the Activation metric? today' }], 'Activation metric?'), null);
  assert.equal(alreadyRendered([{ text:'You are a Product Manager interview assistant. Answer the interviewer' }], boot)?.text.startsWith('You are'), true);
});

test('rendered match keeps exact short prompts that end in a period', () => {
  assert.equal(textsMatchRendered('Introduce yourself.', 'Introduce yourself.'), true);
  assert.equal(textsMatchRendered('You said: Introduce yourself.', 'Introduce yourself.'), true);
  assert.equal(alreadyRendered([{ text:'Introduce yourself.' }], 'Introduce yourself.')?.text, 'Introduce yourself.');
});

test('rendered match accepts a truncated copy and rejects a different question with the same opening', () => {
  const shared = 'You are interviewing for a marketplace. Given declining conversion over the last two quarters, how would you improve user ';
  const acquisition = `${shared}acquisition?`;
  const retention = `${shared}retention?`;
  assert.equal(textsMatchRendered(acquisition, retention), false);
  assert.equal(alreadyRendered([{ text:acquisition }], retention), null);
  assert.equal(textsMatchRendered(`${acquisition.slice(0, 60)}…`, acquisition), true);
});
