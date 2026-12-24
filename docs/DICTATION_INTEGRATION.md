# Dictation into the focused editor

Plan for extending the existing notes dictation to Em chat and written shapes on the canvas. Keep the current microphone interaction, Right ⌥ hold, top-bar status pill, cleanup setting, and Show original behavior.

## Status

Implemented: one controller (`src/dictation/controller.js`) and a target registry (`src/dictation/targets.js`) in place of `useDictation.js` and `surface.js`; focus-based targets for the notes pane, `InlinePlainTipTapEditor` (stickies, cards, text, mind-map ideas), `DocumentShape` while editing, and Em's composer in both layouts; the target locked through cleanup, with the words kept in a rescue card when it closes first; selection replacement (the ghost keeps both ends); Em's draft written with native `insertText`, so ⌘Z and Show original both work and nothing is sent. Mind-map ideas collapse paragraph breaks to spaces; every other surface keeps them.

Not yet: rejecting a TipTap range that an intervening edit deleted (the ends are mapped, not checked), and a draft-revision check for Em beyond the thread id. Architecture: [ARCHITECTURE.md](ARCHITECTURE.md#dictation-on-device-speech-to-text).

## Existing foundation

- `src/dictation/useDictation.js` owns capture, HTTP sessions, final cleanup and keyboard handling. It currently takes a TipTap editor.
- `src/dictation/extension.js` owns the live ghost, insertion, undo and original/cleaned versions. Paragraph cleanup inserts real paragraph nodes, with literal text rather than model-supplied HTML.
- `src/dictation/surface.js` publishes one surface to `DictationPill.jsx`. Today every notes-editor render publishes itself; this must become focus-based before multiple editors participate.
- `NotesEditor.jsx` already installs the extension and writes through `writeShapeHtml`.
- `MusePanel.jsx` uses a controlled textarea in both docked and floating layouts. Its `setDraft` writes through `emComposerDraft.js`, scoped to the current conversation.
- `InlinePlainTipTapEditor.jsx` edits canvas cards, stickies and text. It flushes and exits on blur; microphone interaction must not accidentally destroy the target.
- `DocumentShape.jsx` has its own TipTap editor and shape save path. It can remain mounted while not editable, so registration must also check editability.

## Target selection and lifetime

Introduce one shared capture controller and a registry of supported input adapters. Only an actually focused, editable text input qualifies. Selecting a shape, hovering over a note, or merely mounting the notes pane does not select a dictation target.

At microphone activation, capture target identity, board/conversation identity, selection and content revision before toolbar focus changes. Keyboard activation uses the same capture path. Preserve focus with the existing microphone pointer behavior; keep a captured selection for keyboard activation as well. Lock the target for that recording, including final cleanup. A deliberate focus change selects the target for the next recording, never redirects a response already in flight. If nothing supported has focus, do not start a recording into a guessed destination.

Expose adapter operations for availability, selection capture, preview, commit, original/cleaned toggle, and teardown. Move capture/session state out of the editor-specific hook, while retaining the current API endpoints and cleanup service. The shared pill subscribes to the active recording, then its most recent insertion; background editor renders cannot take ownership. Keep a run identity and cancellation signal through cleanup: the current hook clears `run.current` before awaiting cleanup, which would allow stale results after teardown. Fix that lifecycle before sharing it across editors.

## Adapter implementations

**Notes pane and canvas TipTap editors:** reuse the dictation extension, including paragraph nodes and two-step undo. Extend its ghost anchor to capture both ends of a selection (today it only captures `selection.to` and inserts there). Map both ends through document transactions; reject a range deleted or replaced by intervening edits. Use each editor's existing update/save callback. Canvas cards/stickies/text install the extension in `InlinePlainTipTapEditor`; documents install it in `DocumentShape`. Respect each shape's schema and existing edit lifecycle, including sticky formatting restrictions and Escape behavior.

**Em chat:** use a textarea adapter instead of a hidden TipTap editor. Capture `selectionStart`, `selectionEnd`, the draft revision and conversation identity. Commit through `setDraft`, never direct DOM assignment or `send()`, and restore the caret after React updates. Preserve blank lines in the draft. Show live text without saving partial speech to the draft. Provide raw/cleaned replacement and an explicit undo path consistent with the existing pill; verify native textarea undo rather than assuming programmatic React updates enter its history. Do this for both composer layouts. A board/thread switch invalidates the pending target; text must not appear in another conversation.

For all adapters, insertion replaces the captured selection or inserts at its caret and fits boundary spacing without rewriting surrounding text. A recording does not clean an entire existing note. Editing an existing paragraph should be an explicitly selected scope in a later feature.

## Failure and navigation

Recheck identity, editability and selection validity immediately before commit. Map safe intervening TipTap edits; for an unresolvable textarea edit or replaced range, retain the finalized transcript in controller memory for manual recovery. Do not overwrite changed content, reopen a deleted note, switch the target, or refocus a different editor. Closing a target, changing board/thread, or unmounting cancels its run and clears live preview. Ignore late audio/cleanup responses. Keep existing cleanup failure fallback and the original transcript. Do not persist audio or introduce extra transcript storage.

## Delivery and acceptance

1. Refactor capture into a single controller while retaining the notes-pane behavior. Test cancellation during startup, recording and cleanup, and keep the existing dictation browser suite green.
2. Add focus registration and the textarea adapter. Verify both Em composer layouts, caret/selection replacement, paragraph breaks, per-thread draft persistence, explicit send, Show original and undo.
3. Add canvas adapters and mapped selection ranges. Verify document/card/sticky/text targets, saved content after reload, note resize, toolbar focus, Right ⌥ alongside canvas Option/comment shortcuts, and Escape stop before exiting edit mode.
4. Verify cross-surface cases: notes pane open while chat is focused; canvas note focus while chat is open; selecting without editing; focus moving during cleanup; edited/deleted/read-only targets; navigation; no target; a stale response from a prior run. One recording and one status pill at a time.

Use the fake speech engine and intercepted cleanup responses for deterministic browser checks. Real Mac permission, keyboard and offline speech checks remain a separate desktop verification. Live cleanup quality should be evaluated on fragment-heavy and multi-topic speech using the configured model when a live run is authorized.
