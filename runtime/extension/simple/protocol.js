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
  const raw = compareKey(String(rendered || '').replace(/^\s*You said:\s*/i, ''));
  const want = compareKey(expected);
  if (!raw || !want) return false;
  if (raw === want) return true;
  const current = compareKey(raw.replace(/[.…]+$/g, ''));
  const bare = compareKey(want.replace(/[.…]+$/g, ''));
  if (current && bare && current === bare) return true;
  if (!current || (!want.includes('You are a Product Manager interview assistant') && want.length < 48)) return false;
  return current.includes(bare) || (current.length >= 40 && bare.startsWith(current));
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
