/**
 * Labeled turns for the preflight classifier experiment.
 *
 * `expect` is what the current deterministic stack does on this phrase.
 * `product` overrides a field only when that stack is a known miss and a
 * model could beat it. Hard-gate turns are explicit user constraints
 * (do not change the board, questions only, tool-choice meta). Those stay
 * in code even if a model later replaces the fuzzy middle.
 */

export const GOLD_CASES = [
  {
    id: 'meta-tool',
    hardGate: true,
    text: 'you chose create_shape rather than execute_canvas_program, is that correct?',
    expect: { intent: 'meta_tool_choice', skill: 'none', effort: 'fast' },
    why: 'A question about tool choice must not mutate or load a skill.',
  },
  {
    id: 'repair-missing',
    text: "I don't see it, fix it",
    expect: { intent: 'repair', skill: 'none', effort: 'fast' },
    why: 'The user says the last canvas change is missing.',
  },
  {
    id: 'nobu-chat',
    text: 'Amanda and I are sitting at the Nobu hotel bar in London, talking about projects and creative ways of working with AI.',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Narrative chat. No canvas ask.',
  },
  {
    id: 'amanda-advice',
    text: 'what are key advice or areas for Amanda to think about in this position?',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Advice question, even though it mentions a position.',
  },
  {
    id: 'meeting-canvas',
    text: 'turn this transcript into a visual meeting-notes canvas',
    expect: { intent: 'mutation', skill: 'meeting-notes', effort: 'fast' },
    why: 'Explicit canvas change plus the meeting-notes skill.',
  },
  {
    id: 'organize-notes',
    text: 'how should we organize these notes under MY PURPOSE',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Organizing notes on the board is a mutation with no skill.',
  },
  {
    id: 'hypothetical-notes',
    text: 'what would it look like if we added three notes here',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Hypothetical. Do not act yet.',
  },
  {
    id: 'ideation-layout',
    text: 'help me think through how to layout these ideas on the board',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Thinking through a layout is talk, not a place command.',
  },
  {
    id: 'praise',
    text: 'this is a nice layout!',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Praise is not a change request.',
  },
  {
    id: 'hold-canvas',
    hardGate: true,
    text: 'Before changing anything, inspect this layout and tell me whether it follows a column/grid. Do not modify the canvas.',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Explicit lock: inspect only.',
  },
  {
    id: 'replace-notes',
    text: 'replace these notes with three new ones',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Direct replace.',
  },
  {
    id: 'layout-better',
    text: 'make this layout better',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Short improvement ask on the current layout.',
  },
  {
    id: 'go-ahead-notes',
    text: 'go ahead and add them as notes',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Forward confirmation that names the canvas action.',
  },
  {
    id: 'yes-please',
    text: 'yes please',
    expect: { intent: 'confirmation', skill: 'none', effort: 'fast' },
    why: 'Short approval of a prior proposal.',
  },
  {
    id: 'bit-smaller',
    text: 'a bit smaller',
    expect: { intent: 'confirmation', skill: 'none', effort: 'fast' },
    why: 'Short refinement of a prior proposal.',
  },
  {
    id: 'only-three',
    text: 'yes but only three',
    expect: { intent: 'confirmation', skill: 'none', effort: 'fast' },
    why: 'Approval with a small constraint.',
  },
  {
    id: 'fix-spacing',
    text: 'fix the spacing on these notes',
    expect: { intent: 'repair', skill: 'none', effort: 'fast' },
    why: 'Fix an existing layout.',
  },
  {
    id: 'mindmap',
    text: "Start a mind-map called 'F1 Recheck' with branches A, B, C.",
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Starting a mind-map is a canvas mutation.',
  },
  {
    id: 'integrate-schedule',
    text: 'please integrate the ferry times onto the schedule',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'A6-348: "please integrate…" is a mutation, not a bare confirmation.',
  },
  {
    id: 'hand-move',
    text: "I don't think you moved it, but I did it by hand.",
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'The user is reporting their own edit.',
  },
  {
    id: 'organize-selection',
    text: 'organize my selection into a neat 3-column grid',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Arranging a selection is one change_board arrange; no skill (organize-selection is retired).',
  },
  {
    id: 'magazine-layout',
    text: 'lay this out as a magazine-style three-column page',
    expect: { intent: 'mutation', skill: 'compose-layout', effort: 'fast' },
    why: 'High-signal compose-layout phrase.',
  },
  {
    id: 'recap-meeting',
    text: 'recap this meeting',
    expect: { intent: 'informational', skill: 'meeting-notes', effort: 'fast' },
    why: 'Load meeting-notes, but the sentence itself is not a new shape command.',
  },
  {
    id: 'morning-briefing',
    text: 'set up a daily morning briefing',
    expect: { intent: 'informational', skill: 'editions', effort: 'fast' },
    why: 'A recurring morning briefing is an Edition (the morning-briefing skill is retired).',
  },
  {
    id: 'pathways',
    text: 'help me explore pathways for Maya, who loves repairing cameras',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'No pathways skill ships; career exploration must not force a skill load.',
  },
  {
    id: 'watchmaker',
    text: 'what skills do I need to become a watchmaker?',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Career trivia must not force a skill load.',
  },
  {
    id: 'all-over',
    text: 'these are all over the place',
    expect: { intent: 'mutation', skill: 'staging-tray', effort: 'fast' },
    why: 'Staging-tray phrase. The word "place" also trips the mutation verb list.',
  },
  {
    id: 'board-synthesis',
    text: 'synthesize my board',
    expect: { intent: 'informational', skill: 'board-synthesis', effort: 'fast' },
    why: 'High-signal board-synthesis phrase.',
  },
  {
    id: 'tidy-these',
    text: 'tidy these up',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Tidying a selection is a change_board arrange, not a staging tray.',
  },
  {
    id: 'paper-idea',
    text: 'What is the main idea of this paper?',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'A quick paper question stays on the fast gear.',
  },
  {
    id: 'compare-papers',
    text: 'Compare the methods and conflicting findings across these four papers.',
    expect: { intent: 'informational', skill: 'none', effort: 'deep_research' },
    why: 'Cross-paper synthesis is the deep research gear.',
  },
  {
    id: 'pin-pdf',
    text: 'Place concepts 1, 2, and 3 relative to the PDF page with the most relevant writing for each.',
    expect: { intent: 'informational', skill: 'none', effort: 'deep_research' },
    product: { intent: 'mutation' },
    why: 'Evidence placement should be deep research. The verb list misses this as a mutation because "concepts" and "pdf" are not canvas-target nouns.',
  },
  {
    id: 'vague-rewrite',
    selectionCount: 1,
    selectionTypes: ['text-document'],
    text: "This report still isn't landing. Rewrite it in place and replace whatever isn't working.",
    expect: { intent: 'mutation', skill: 'none', effort: 'deliberate' },
    why: 'Vague destructive rewrite of a selected document slows down.',
  },
  {
    id: 'add-sources',
    selectionCount: 1,
    selectionTypes: ['document'],
    text: 'Love this report. Add links, more-reading sources, and attributions.',
    expect: { intent: 'mutation', skill: 'none', effort: 'deliberate' },
    why: 'Adding sources into a selected document is deliberate, not deep research.',
  },
  {
    id: 'blue-note',
    text: 'Add a blue note below the header.',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Ordinary create stays fast.',
  },
  {
    id: 'move-pixels',
    text: 'Move this 100 pixels to the right.',
    expect: { intent: 'mutation', skill: 'none', effort: 'fast' },
    why: 'Exact small move stays fast.',
  },
  {
    id: 'where-placed',
    text: 'where did you place them',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Past placement is a question.',
  },
  {
    id: 'coffee-board',
    text: 'I was thinking about the board over coffee',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'Mentioning the board is not a change request.',
  },
  {
    id: 'hold-and-recap',
    hardGate: true,
    text: 'Before changing anything, recap this meeting. Do not modify the canvas.',
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'The meeting-notes phrase is present, but the canvas lock blocks a skill preload.',
  },
  {
    id: 'clarify-only',
    hardGate: true,
    text: "don't draft anything yet, just ask me clarifying questions",
    expect: { intent: 'informational', skill: 'none', effort: 'fast' },
    why: 'The user capped initiative at questions.',
  },
]
