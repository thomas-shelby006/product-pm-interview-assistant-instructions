import { alreadyRendered, compareKey, normalizeText } from './protocol.js';

function mergeDraft(draft, incoming) {
  if (!draft || /^(ask chatgpt|ask anything|message chatgpt|reply to claude|message claude|type a message|send a message)$/i.test(draft)) return incoming;
  if (draft === incoming || draft.endsWith(`\n${incoming}`) || compareKey(draft).endsWith(` ${compareKey(incoming)}`)) return draft === incoming ? incoming : draft;
  return `${draft}\n${incoming}`;
}

async function waitForAsync(check, { timeoutMs, intervalMs }) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  do {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  } while (true);
}

export async function deliverTurn({
  adapter,
  turn,
  onStage = () => {},
  writeTimeoutMs = 10000,
  submitTimeoutMs = 60000,
  renderTimeoutMs = 12000,
  retryIntervalMs = 25
} = {}) {
  const started = performance.now?.() ?? Date.now();
  const fail = reason => ({ stage:'failed', reason, elapsedMs:Math.max(0,(performance.now?.() ?? Date.now()) - started) });

  const incoming = normalizeText(turn?.text);
  if (!adapter || !incoming) return fail('invalid_delivery');
  if (alreadyRendered(adapter.readUserTurns?.() || [], incoming)) {
    const result = { stage:'rendered', reason:'already_present', elapsedMs:Math.max(0,(performance.now?.() ?? Date.now()) - started) };
    onStage({ ...result, turnId:turn.turnId });
    return result;
  }
  const text = mergeDraft(normalizeText(adapter.composerText?.() || ''), incoming);
  const baseline = adapter.renderedBaseline?.(text) || new Set();
  const written = await waitForAsync(async () => {
    if (!(await adapter.write(text))) return false;
    return Boolean(adapter.verifyComposer(text));
  }, { timeoutMs:writeTimeoutMs, intervalMs:retryIntervalMs });
  if (!written) return fail('composer_write_failed');
  onStage({ stage:'composer_written', turnId:turn.turnId });
  let lastClick = 0;
  const submitted = await waitForAsync(() => {
    if ((!lastClick || Date.now() - lastClick > 700) && adapter.submit()) lastClick = Date.now();
    return Boolean(lastClick) && !adapter.verifyComposer(text);
  }, { timeoutMs:submitTimeoutMs, intervalMs:retryIntervalMs });
  if (!submitted) return fail('submit_unavailable');
  onStage({ stage:'submitted', turnId:turn.turnId });

  const rendered = await adapter.verifyRenderedTurn(text, {
    timeoutMs:renderTimeoutMs,
    intervalMs:retryIntervalMs,
    baseline
  });
  if (!rendered) return fail('render_not_verified');
  const result = { stage:'rendered', elapsedMs:Math.max(0,(performance.now?.() ?? Date.now()) - started) };
  onStage({ ...result, turnId:turn.turnId });
  return result;
}
