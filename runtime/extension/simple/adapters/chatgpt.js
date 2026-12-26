import { first, latest, nodeText, waitForDom, uniqueNodes, readVisibleConversation } from '../dom.js';
import { normalizeText, textsEqual, textsMatchRendered } from '../protocol.js';

const COMPOSER = ['#prompt-textarea','textarea[name="prompt-textarea"]','div[contenteditable="true"][role="textbox"]'];
const SEND = ['button[aria-label="Send prompt"]','button[data-testid="send-button"]','button[aria-label^="Send"]'];
const USER = ['[data-user-message-bubble="true"]','[data-message-author-role="user"]','section[data-turn="user"][data-turn-id]','[data-turn="user"]','[data-message-role="user"]','[data-testid="user-message"]'];
const ASSISTANT = ['[data-chatgpt-assistant-response]','[data-response-body]','[data-local-conversation-final-assistant="true"]','section[data-turn="assistant"]','[data-message-author-role="assistant"]','[data-message-role="assistant"]'];

function cleanUser(text) {
  return String(text || '').replace(/^\s*You said:\s*/i, '').trim();
}

export function createSimpleChatGptAdapter({ doc = document, writeInMain } = {}) {
  const composer = () => first(doc, COMPOSER);
  const send = () => first(doc, SEND);
  const matchingNodes = text => uniqueNodes(doc, USER).filter(node => textsMatchRendered(cleanUser(nodeText(node)), text));
  const readUserTurns = () => {
    const result = [];
    const ids = new Set();
    const nodes = uniqueNodes(doc, USER);
    for (const node of nodes.filter(item => !nodes.some(other => other !== item && other.contains?.(item)))) {
        const text = normalizeText(cleanUser(nodeText(node)));
        if (!text) continue;
        const id = String(node.getAttribute?.('data-turn-id') || node.getAttribute?.('data-message-id') || node.closest?.('[data-accepted-prompt-id]')?.getAttribute?.('data-accepted-prompt-id') || node.id || '').trim();
        if (id && ids.has(id)) continue;
        if (id) ids.add(id);
        result.push({ id:id || `chatgpt-user-${result.length + 1}`, text });
    }
    return result;
  };
  return {
    provider:'chatgpt',
    isReady() { return Boolean(composer()); },
    async write(text) {
      if (typeof writeInMain !== 'function') return false;
      const response = await writeInMain(String(text ?? '').trim());
      return Boolean(response?.ok && response?.matches !== false);
    },
    composerText() { return nodeText(composer()); }, verifyComposer(text) { return textsEqual(nodeText(composer()), text); },
    submit() {
      const button = send();
      if (button) { if (button.disabled) return false; button.click?.(); return true; }
      const form = composer()?.closest?.('form');
      if (typeof form?.requestSubmit !== 'function') return false;
      form.requestSubmit();
      return true;
    },
    renderedBaseline(text) { return new Set(matchingNodes(text)); },
    verifyRenderedTurn(text, { baseline = new Set(), ...options } = {}) {
      return waitForDom(() => matchingNodes(text).some(node => !baseline.has(node)), { root:doc.documentElement, ...options });
    },
    readUserTurns,
    readConversationTurns() {
      return readVisibleConversation(doc, { userSelectors:USER, assistantSelectors:ASSISTANT, normalizeUser:cleanUser });
    },
    readLatestAssistantText() { return String(latest(doc, ASSISTANT)?.text || '').trim(); },
    readLatestUserTurn() {
      const hit = latest(doc, USER); if (!hit) return null;
      const id = String(hit.node?.getAttribute?.('data-turn-id') || hit.node?.closest?.('[data-accepted-prompt-id]')?.getAttribute?.('data-accepted-prompt-id') || hit.node?.id || '').trim();
      return { id, text: normalizeText(cleanUser(hit.text)) };
    }
  };
}
