# Plan 012 — Profile editing commands

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Two daily-use commands so users can edit their profile without re-running onboarding:

- **`/profile`** — show current profile + inline keyboard (Edit Name / Edit Neighbourhood / Edit Interests / Done). Tapping a button sets `pending_action` in `state.json`; the user's next message becomes the new value for that field. Menu re-renders after each edit.
- **`/interests`** — one-tap shortcut: directly enters `edit_interests` mode.

## Decisions

See DECISIONS.md DT15. Short version: inline-keyboard menu beats argument-based commands for mobile UX, beats conversational-LLM for reliability on weak models. Slash commands always bypass the intercept (escape hatch).

## Files changed

- `chatStore.js` — `readUserProfile()` parses `USER.md` Profile section into `{ name, location, interests:[] }`. `setPendingAction()` / `clearPendingAction()` toggle the per-chat flag. `EMPTY_STATE` extended with `pending_action: null`. `isNewUser()` rewritten to use `readUserProfile` and require all three Profile fields, so the structural gate (DT14) stays on while any field is unset — including if the user is filling fields via `/profile`.
- `bot.js` — `InlineKeyboard` import. `PROFILE_MENU` keyboard factory. `formatProfile` rendering helper. New commands `/profile`, `/interests`. New callback handlers for the four buttons. New `applyPendingEdit()` to apply an edit and clear the flag. Message handler intercepts on `state.pending_action` before reaching the LLM.
- `PRD.md` §5.9 — Commands section now documents `/profile` and `/interests` and the `pending_action` interception model.
- `DECISIONS.md` — DT15 added.
- This plan.

## Test plan (manual)

1. `/profile` (new chat, blank profile):
   - Should show all fields as `_(not set)_`.
   - Inline keyboard with Name / Neighbourhood / Interests / Done.
2. Tap **Name** → message edits in place to *"Send me your new name."*. Type `Alice`. Bot replies with refreshed profile menu showing `Name: Alice`.
3. Tap **Neighbourhood** → *"Which neighbourhood are you in?..."*. Type `Tampines`. Refreshed menu.
4. Tap **Interests** → *"Send a comma-separated list..."*. Type `Walking, Yoga, Cycling`. Refreshed menu, interests shown as comma-joined string.
5. Tap **Done** → message changes to *"All saved 🌿"*.
6. Send `/profile` again — fields should persist.
7. **Escape hatch:** while in mid-edit (after tapping Edit Name but before sending the new value), type `/profile`. Bot should open a fresh menu and the in-progress edit should be abandoned (pending_action cleared by the `/profile` command).
8. **`/interests` shortcut:** in a new chat, send `/interests` directly. Bot shows current and asks for a list.
9. **Coupling with structural gate (DT14):** if you `/profile` and only fill Name, the bot should *still* be in onboarding mode on the next free-text message (since Location and Interests are blank). Verify by sending plain text — it should ask for one of the missing fields, not jump to Stage 1.
10. `/reset` clears profile, memory, and `pending_action`.

## Out of scope (future)

- **Multi-select interest pills.** Currently the user types a comma-separated list. A nicer flow: render the standard interests as toggleable inline-keyboard buttons + custom-text fallback. Defer to plan 013 (D37 inline keyboards in conversation flow), which builds the parsing/rendering machinery for in-flow keyboards anyway.
- **Profile-edit history.** Currently overwrites without trace. If we ever want to see "user changed neighbourhood from Clementi to Pasir Ris on 2026-05-12" we'd need an append-only edit log. YAGNI for now.
- **Validation on neighbourhood.** Currently free text. Could check against a known list of Singapore neighbourhoods, but the LLM will catch obvious typos in the actual coaching flow ("you wrote 'Tampnies' — should that be Tampines?").
- **Confirmation prompts before overwrite.** *"Replace 'Walking, Yoga' with 'Cycling'?"* Adds friction; not worth it for personal data the user controls.
