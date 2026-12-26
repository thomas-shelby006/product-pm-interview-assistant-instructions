const VALID_KINDS = new Set(['question', 'boot']);
const SUCCESS_STAGE = 'rendered';

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}
export function compareKey(value) {
  return normalizeText(value).replace(/\s+/g, ' ');
}
export function textsEqual(left, right) {
  return compareKey(left) === compareKey(right);
}
export function textsMatchRendered(rendered, expected) {
  const current = compareKey(String(rendered || '').replace(/^\s*You said:\s*/i, '').replace(/[.…]+$/g, ''));
  const want = compareKey(expected);
  if (!current || !want) return false;
  if (current === want) return true;
  const boot = want.includes('You are a Product Manager interview assistant');
  if (!boot && want.length < 48) return false;
  return current.includes(want) || (current.length >= 40 && want.startsWith(current)) || current.includes(want.slice(0, Math.min(80, want.length)));
}
export function alreadyRendered(turns, text) {
  const expected = compareKey(text);
  if (!expected) return null;
  return [...(turns || [])].slice(-2).reverse().find(turn => textsMatchRendered(turn?.text, text)) || null;
}

export function makeTurn({ sessionId, turnId, text, kind = 'question' } = {}) {
  const normalized = Object.freeze({
    sessionId: String(sessionId || '').trim(),
    turnId: String(turnId || '').trim(),
    text: normalizeText(text),
    kind: VALID_KINDS.has(kind) ? kind : 'question'
  });
  if (!normalized.sessionId || !normalized.turnId || !normalized.text) {
    throw new TypeError('sessionId, turnId and text are required');
  }
  return normalized;
}

export function isSuccessfulRoleResult(result) {
  return String(result?.stage || '') === SUCCESS_STAGE;
}

export function roleDeliveryKey(turn, role) {
  return `${turn.sessionId}:${turn.turnId}:${String(role || '').trim()}`;
}
