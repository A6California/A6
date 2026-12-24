---
name: feedback-and-bugs
description: "Save the person's rating of Em's help, report a bug to the A6 team, or add to a bug report they filed. Use when they rate your help itself, answer your feedback question, say report this, send this to the A6 team, add this to the bug report, or tag a message #bug. Not for critique of the work on the board (\"this diagram feels too simple\", \"the dimensions are a bit off\", \"text sizes are off\"): that is design iteration, so change the board instead."
tools: log_feedback, report_bug, follow_up_bug
---

# Feedback and bugs

Loading this skill gives you three tools for the rest of the turn. They do different things,
so pick by what the person means.

## Not feedback: critique of the work

"This diagram feels too simple", "the dimensions are a bit off", "the text sizes are off",
"make it bolder": that is the person iterating on the board with you. It is not a rating of
your help and not a bug. Do not call `log_feedback` or `report_bug` for it; make the change
on the board.

## A rating of your help: `log_feedback`

- Praise or criticism of how you helped (your answers, your speed, how you worked with them),
  or an answer to your feedback question. Not a note on the board's content.
- `verdict` up or down, and a short `note` in their words (always for down).
- It saves on this Mac. Say "noted as feedback on this Mac". Never say reported, sent or
  filed.

## Something in A6 is broken: `report_bug`

- Call it when they ask you to report it, or tag a message `#bug`. If they only describe a
  problem, offer once ("Want me to report that to the A6 team?") and wait for a yes.
- Put their own words in `description`. Add steps, expected and actual only from what they
  said; never invent them. Never include keys or tokens.
- After it, say only what the result says. Sent with an issue id: give it as a link. Saved on
  this Mac only: say plainly it was NOT sent automatically, and when `githubIssueUrl` is
  present share that clickable link so they can review and post it on GitHub in one click.
- When it matters, say what goes with a report: their words and steps, severity, the kind of
  board (never its name), the A6 version, and OS. Never board content, chat history, or keys.

## More on a report they filed: `follow_up_bug`

- Call it when they want to add to a bug they already reported ("add this to the bug", "tell
  them it also happens on stickies"). If they only mention more detail, offer once and wait.
- Put their own words in `comment`. Pass the report's issue id (like A6-900) when you have
  it. If the result lists reports to choose from, ask which one and send nothing yet.
- After it, say only what the result says. Added: give the link. Saved on this Mac only, or
  follow-ups not available yet: say plainly nothing was added, and why.

## "How do I give feedback?"

Tell them to just say it in chat: a rating you save here, or a bug you report to the A6 team.
The thumbs on the latest reply are a backup.
