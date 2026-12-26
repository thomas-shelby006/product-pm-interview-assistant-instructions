import test from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../simple/sender.js').catch(() => null);

function source(initial = []) {
  let turns = initial;
  return {
    read: () => turns,
    set: value => { turns = value; }
  };
}

test('simple sender module exists', () => assert.ok(mod));

test('sender baselines historical rendered turns and emits only later turns', async () => {
  const s = source([{ id:'old-1', text:'Old question' }]);
  const emitted = [];
  const sender = mod.createSimpleSender({ readTurns:s.read, onTurn:turn => emitted.push(turn) });
  sender.prime();
  await sender.scan();
  assert.deepEqual(emitted, []);
  s.set([{ id:'old-1', text:'Old question' }, { id:'new-1', text:'New question' }]);
  await sender.scan();
  assert.deepEqual(emitted, [{ id:'new-1', text:'New question' }]);
});

test('sender emits each rendered turn once even when MutationObserver scans repeat', async () => {
  const s = source([]);
  const emitted = [];
  const sender = mod.createSimpleSender({ readTurns:s.read, onTurn:turn => emitted.push(turn) });
  sender.prime();
  s.set([{ id:'t1', text:'Metric?' }]);
  await Promise.all([sender.scan(), sender.scan(), sender.scan()]);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].id, 't1');
});

test('sender does not wait for onTurn completion before detecting a later DOM turn', async () => {
  const s = source([]);
  let releaseFirst;
  const started = [];
  const sender = mod.createSimpleSender({
    readTurns:s.read,
    onTurn:turn => {
      started.push(turn.id);
      if (turn.id === 't1') return new Promise(resolve => { releaseFirst = resolve; });
      return Promise.resolve();
    }
  });
  sender.prime();
  s.set([{ id:'t1', text:'One' }]);
  const firstScan = sender.scan();
  await new Promise(resolve => setImmediate(resolve));
  s.set([{ id:'t1', text:'One' }, { id:'t2', text:'Two' }]);
  await sender.scan();
  assert.deepEqual(started, ['t1','t2']);
  releaseFirst();
  await firstScan;
});

test('sender restores bounded seen keys across same-session navigation without losing first new turn', async () => {
  const s = source([{ id:'old', text:'Old' }]);
  let persisted = [];
  const first = mod.createSimpleSender({
    readTurns:s.read,
    onTurn:() => {},
    onSeenChange:keys => { persisted = keys; }
  });
  first.prime();
  assert.deepEqual(persisted, ['id:old']);

  s.set([{ id:'old', text:'Old' }, { id:'first-live', text:'Activation metric?' }]);
  const emitted = [];
  const resumed = mod.createSimpleSender({
    readTurns:s.read,
    onTurn:turn => emitted.push(turn),
    initialSeen:persisted,
    onSeenChange:keys => { persisted = keys; }
  });
  await resumed.scan();
  assert.deepEqual(emitted, [{ id:'first-live', text:'Activation metric?' }]);
  assert.ok(persisted.includes('id:first-live'));
});

test('sender treats a fallback id upgrade as the same already emitted turn', async () => {
  const s = source([]);
  const emitted = [];
  const sender = mod.createSimpleSender({ readTurns:s.read, onTurn:turn => emitted.push(turn) });
  sender.prime();
  s.set([{ id:'chatgpt-user-1', text:'Introduce yourself.' }]);
  await sender.scan();
  s.set([{ id:'prompt-9', text:'Introduce yourself.' }]);
  await sender.scan();
  assert.deepEqual(emitted, [{ id:'chatgpt-user-1', text:'Introduce yourself.' }]);
});

test('sender restored seen keys suppress duplicates on a later restart', async () => {
  const turns = [{ id:'old', text:'Old' }, { id:'first-live', text:'Activation metric?' }];
  let persisted = ['id:old','id:first-live'];
  const emitted = [];
  const sender = mod.createSimpleSender({
    readTurns:() => turns,
    onTurn:turn => emitted.push(turn),
    initialSeen:persisted,
    onSeenChange:keys => { persisted = keys; }
  });
  await sender.scan();
  assert.deepEqual(emitted, []);
  assert.deepEqual(persisted, ['id:old','id:first-live']);
});
