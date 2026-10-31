# PMIA 0.12.2 — Simplify and export: implementation specification

Date: 2026-10-31. Source: clean `.worktrees/pmia-main` at `5ccd5b9`.
Status: design decision, written before implementation; no authenticated provider acceptance is assumed.

## Goal and non-goals
Preserve PMIA 0.12's single Manifest V3 worker, one sender, two independent receiver lanes, existing acceptance/acknowledgement/checkpoint guarantees and its lightweight UI. The enhancement is a user-initiated, **end-of-session visible-DOM extraction** from three open managed provider tabs. No live transcript stream, background collector, retry state machine, new service worker, Go component, extra browser permissions, model selector, or external telemetry.

## Alternatives evaluated
1. Continuously store every user/assistant turn in the worker: rejected — message volume, duplicated data, persistent state, and correctness complexity on the interview hot path.
2. Invoke provider account exports or API at session end: rejected — account-level asynchronous formats, authentication/token setup, potentially extra billing and inability to target the managed current session.
3. **Chosen:** reuse existing role ports; only on explicit Export/End, ask each content runtime to extract the **currently rendered** conversation turns from its own document and return the result. Download a single JSON file from cockpit; never store raw answer text in the worker. Retain the existing status/summary/marker report.

## API contract and ownership
* Provider adapter: `readConversationTurns(): Array<{id, role:'user'|'assistant', text}>`. No max count and no word truncation. Return only rendered message elements; do not scrape entire document or composer. Include duplicate user questions if they occur in distinct turns. IDs use DOM-provided IDs when available, else stable-on-snapshot positional IDs. Preserve DOM order even where selectors overlap.
* Existing content runtime: `inspect_request.scope==='export'` calls the adapter once on demand; `scope==='review'` stays lightweight (20 most recent user questions or latest answer metric only). Catch export extraction errors and signal unavailable for that window. No new observer or background state.
* Existing service worker: `ui_command.command==='export_conversations'` fans out `inspectRole(sessionId, role, 'export')` concurrently to configured roles, using existing request/result correlation. Return per-role availability and turns without persistent storage or injecting code. Missing/disconnected roles count as incomplete.
* Cockpit: Export requests one snapshot of all three roles, joins existing metadata, summary, markers, and diagnostic trace, and downloads one `pmia-<session>-session.json`. JSON schema version 1, `windows.window1/window2/window3` with provider, availability, turn list and error reason; `capture.complete` is only true when all configured roles succeeded. No synthetic answers, no claimed full server transcript.
* End Session: explicitly initiate export **before** closing browser windows. Do not close when extraction fails or is partial; show an actionable error. If extraction succeeds, prompt user to confirm that the downloaded file has been saved before closing managed windows; retain existing unresolved-work guard. `End anyway` remains the explicitly named force action.
* Privacy: exported text is private local download only, not Git-tracked, sent to GitHub or saved into `chrome.storage`. The user controls sharing/removal.

## Duplicate / performance / UI decisions
* Remove inactive `chatgpt-main-writer.js` and `claude-main-writer.js` test-only duplicate implementations after migrating tests to the actual MAIN-world entry scripts; keep both provider implementations separate because their editor APIs differ. Preserve all existing main-world behavior.
* Replace O(n²) duplicate-turn ID search with a local `Set`. Do not redesign sender observer until live profiling supports it.
* Keep one extension service worker and both content runtimes. Avoid introducing a second service/lifecycle.
* Fix strictly mechanical known defects when validated: Studio launch response timeout shorter than worker waiting budget; poisoned persistence chains after a storage error (without new state).
* Minimal dock: retain small readiness/flow display and Pause + Tools, put Auto/Gather, Send gathered and Export into the existing secondary panel. Keyboard shortcuts remain scoped to cockpit; do not silently promise global shortcuts.
* Model selection is an external account/voice setting, not an extension control. Do not automatically change W1/W2/W3 models.

## Acceptance criteria
1. Unit tests cover ordered and overlapping user/assistant DOM nodes, duplicate question text, multiline text, and full 25+ turns; controls and composer excluded.
2. `scope=review` remains bounded to 20 and never returns raw answer text; `scope=export` runs only on explicit request and returns complete visible DOM with no cap.
3. Two-window fallback exports configured roles only; unavailable third window and missing role are clearly represented as incomplete; no fabricated data.
4. No new storage keys, runtime polling, worker count, browser permissions, changes to delivery logic or user profile.
5. End Session exports first and does not close on missing/incomplete data. Existing explicit force close remains available.
6. All Node tests, graph validator, source/diff review pass; local worktree clean after commit; GitHub push only after verified matching remote. Authenticated live provider and Voice capture testing must be separately disclosed if not performed.

## Caveats
Provider DOMs can change; content extraction can omit old messages removed by virtualized rendering. Exports are explicitly labeled `visible_dom`, **not authoritative provider server history**. Audio/Voice user messages appear only if rendered in the DOM. Download-click success cannot prove the operating system persisted the file; closing therefore requires user confirmation. OAuth/cookies and live tabs are not manipulated as part of this change.

## Implementation verification — 2026-10-31

Implemented in the clean `.worktrees/pmia-main` source tree. The manifest and pinned launcher still identify version **0.12.1** for compatibility with the separately deployed verified 0.12.1 extension. This document is the planned next-release specification, **not evidence that the installed Edge extension has been upgraded**.

Implemented:
- On-demand provider DOM extraction of user + assistant messages, no Review's 20-question limit; role-port fanout from the existing single worker.
- Single structured JSON `conversations.window1/2/3`, including per-window `provider`, `model:null` (not inferred), `available`, `reason`, and ordered `turns` plus prior operational summary.
- Explicit partial-capture reporting and export-before-End flow; confirmation before normal close and separately named force close if needed.
- Minimal two-primary-button cockpit; preserved Auto/Gather, Send gathered, Export and all other existing Tools/shortcuts.
- Removed two unused test-only MAIN writer modules, moved their behavior tests to the manifest-loaded actual writers.
- Set-based duplicate ID check in ChatGPT sender; no new observer/collector.
- Fixed Studio launch timeout mismatch and recovered the existing storage promise chains from prior rejected operations without new state.

Verification:
- 169/169 deterministic Node tests passing, including actual three-window worker export and partial-capture behavior.
- Module validation: 30 active JS, 27 reachable production modules.
- Two isolated Microsoft Edge fixture smokes passing in temporary scratch profiles, including three-window transport and both provider write/submit flows.
- No authenticated production-provider test; provider HTML may change. No Voice DOM capture acceptance; current W1 Voice behavior remains a separate compatibility gate.
- Installed `__pmia012_deploy`, active Edge profile, desktop shortcuts and existing session data intentionally **not modified or reloaded**. Source changes require a separate controlled deployment between sessions.

The word count and speaking-time estimates remain only in the on-demand Review summary. They do not limit or truncate conversation export. `capture.complete` means all configured windows responded with nonempty visible turns; it is not a guarantee that the providers kept all older chat turns mounted or that Voice has rendered its transcript. A successful download-click is not proof the operating system saved the file; the user must confirm before closing.

Performance: no additional per-turn export work, timers, storage keys, background polling, extension permissions or new service workers. No measured authenticated provider end-to-end latency gains are claimed.
