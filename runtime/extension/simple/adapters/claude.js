import { first, latest, nodeText, waitForDom, uniqueNodes, readVisibleConversation } from '../dom.js';
import { normalizeText, textsEqual, textsMatchRendered } from '../protocol.js';

const COMPOSER = ['div[contenteditable="true"].ProseMirror','[contenteditable="true"][data-testid="chat-input"]'];
const SEND = ['button[aria-label="Send message"]','button[data-testid="send-button"]','button[aria-label^="Send"]'];
const USER = ['[data-testid="user-message"]','[data-testid*="user-message"]','[data-author="user"]','[data-message-author-role="user"]'];
const ASSISTANT = ['[data-testid="assistant-message"]','[data-testid*="assistant-message"]','[data-author="assistant"]','[data-message-author-role="assistant"]','.font-claude-message'];

export function createSimpleClaudeAdapter({ doc = document, writeInMain } = {}) {
  if (typeof writeInMain !== 'function') throw new TypeError('writeInMain is required');
  const composer = () => first(doc, COMPOSER);
  const send = () => first(doc, SEND);
  const cleanUser = value => String(value || '').replace(/^\s*You said:\s*/i, '').trim();
  const timestampChrome = text => /^(?:just now|yesterday|\d+\s+minutes?\s+ago|\d+\s+hours?\s+ago)(?:\s+\d{1,2}:\d{2}\s*[AP]M)?$/i.test(normalizeText(text).replace(/\n/g, ' ')) || /^\d{1,2}:\d{2}\s*[AP]M$/i.test(normalizeText(text));
  const matchingNodes = text => uniqueNodes(doc, USER).filter(node => textsMatchRendered(cleanUser(nodeText(node)), text));
  const readUserTurns = () => {
    const result = [];
    for (const node of uniqueNodes(doc, USER)) {
        const text = normalizeText(cleanUser(nodeText(node)));
        if (!text || timestampChrome(text)) continue;
        const id = String(node.getAttribute?.('data-message-id') || node.id || '').trim();
        result.push({ id:id || `claude-user-${result.length + 1}`, text });
    }
    return result;
  };
  return {
    provider:'claude',
    isReady() { return Boolean(composer()); },
    async write(text) {
      const response = await writeInMain(String(text ?? '').trim());
      return Boolean(response?.ok && response?.matches !== false);
    },
    composerText() { return nodeText(composer()); }, verifyComposer(text) { return textsEqual(nodeText(composer()), text); },
    submit() {
      const button = send();
      if (button) { if (button.disabled) return false; button.click?.(); return true; }
      const node = composer();
      const Keyboard = doc?.defaultView?.KeyboardEvent || globalThis.KeyboardEvent;
      if (!node || typeof Keyboard !== 'function' || typeof node.dispatchEvent !== 'function') return false;
      node.focus?.();
      if (doc?.activeElement && doc.activeElement !== node) return false;
      const event = new Keyboard('keydown', { key:'Enter', code:'Enter', bubbles:true, cancelable:true });
      node.dispatchEvent(event);
      return true;
    },
    renderedBaseline(text) { return new Set(matchingNodes(text)); },
    verifyRenderedTurn(text, { baseline = new Set(), ...options } = {}) {
      return waitForDom(() => matchingNodes(text).some(node => !baseline.has(node)), { root:doc.documentElement, ...options });
    },
    readUserTurns,
    readConversationTurns() {
      return readVisibleConversation(doc, { userSelectors:USER, assistantSelectors:ASSISTANT, normalizeUser:value => timestampChrome(cleanUser(value)) ? '' : cleanUser(value) });
    },
    readLatestAssistantText() { return String(latest(doc, ASSISTANT)?.text || '').trim(); },
    readLatestUserTurn() { const hit = latest(doc, USER); return hit ? { id:String(hit.node?.id || ''), text:normalizeText(cleanUser(hit.text)) } : null; }
  };
}
