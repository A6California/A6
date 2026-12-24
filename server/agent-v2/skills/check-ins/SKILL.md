---
name: check-ins
tools: check_in
description: "Set a one-off timed check-in for the person: remind me at end of day, ping me at 3, check back on this later, nudge me tomorrow at 9. A6 shows a notification at that time and puts a card with their words on this board. Also lists or cancels check-ins. Not for recurring schedules (editions)."
---

# Check-ins

Use this when the person wants to hear back at a time: "remind me to check back on this list at end of day", "ping me at 3 to call the print shop", "nudge me tomorrow at 9".

## Set it in one step

Call `check_in` once with:

- `action`: "set"
- `at`: their time phrase as they said it ("end of day", "3", "3pm", "tomorrow 9am", "in 20 minutes"). A6 works out the time in their time zone. Do not convert it yourself.
- `words`: what to check back on, in their own words, short ("call the print shop", "check back on the Friday list: what got done, how did it work").

The check-in comes back to this board.

## Do the whole ask

Often the check-in is the second half of the ask: "simple friday list - remind me to check back on it end of day". Do both halves in this turn. First make the thing on the board (the list, with `change_board`), then set the check-in about it. Setting only the check-in leaves half the ask undone.

If `check_in` is not in your tools, say in one line that you can't set timed check-ins from this Em, and offer the nearest thing, such as a note on the board. Do not say a reminder is set.

## Say what was saved

- Say a check-in is set only when `check_in` returned `ok` in this turn. Use its `confirm` sentence: the exact time, the words and the board as saved.
- "End of day" means 5:00 PM. When the answer has `assumed`, say that time back ("I set it for 5:00 PM, end of day").
- Say once, plainly, that it fires only while A6 is open. If A6 is closed then, it shows when A6 next opens.
- If `check_in` returns an error (a time already past, or one A6 can't read), don't guess a new time. Tell the person in one line and ask for the time they want, for example "3 PM has passed today. Tomorrow at 3, or later today?"

## List and cancel

- "What reminders do I have?" → `check_in` with action "list".
- "Cancel the print shop one" → list first if you don't have the id, then `check_in` with action "cancel" and that id. Say what was cancelled.

## Not this skill

- A recurring delivery ("every weekday at 7") is an Edition (the `editions` skill).
- The memory `reminder` type is a note to yourself for your next session. It is not timed and never reaches the person. Don't use it for "remind me at 3".
