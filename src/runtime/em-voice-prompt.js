import {
  formatViewportVisibilitySections,
  visibilityTagForShape,
} from '../../server/agent-v2/scene/viewportVisibility.js'
import {
  resolveImageCaption,
  shortImageCaption,
} from '../../server/agent-v2/scene/imageCaptionPrompt.js'

const MAX_VOICE_SCENE_ITEMS = 60

export const EM_VOICE_TOOLS = Object.freeze([
  {
    type: 'function',
    name: 'focus_on_items',
    description: 'Smoothly pan and zoom the user camera onto specific board items (or items matching text) and highlight them briefly. Handles both pan and zoom in one call — do not also call adjust_view. After calling, reply in 0–3 words (e.g. \'Here it is.\').',
    parameters: {
      type: 'object',
      properties: {
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'Exact shape IDs to frame.' },
        query: { type: 'string', description: 'Case-insensitive text search when exact IDs are unknown.' },
        highlight: { type: 'boolean', description: 'Show a soft region highlight around the framed items (default true).' },
        label: { type: 'string', description: 'Optional short human label shown on the highlight.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'adjust_view',
    description: 'Change the user canvas camera (zoom in, zoom out, fit the whole board, fit selection, reset to 100%, pan, or jump to a board region).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['zoom_in', 'zoom_out', 'fit_board', 'fit_selection', 'reset_zoom', 'pan', 'region'],
          description: 'Camera movement to run.',
        },
        region: {
          type: 'string',
          enum: ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
          description: 'Target board region when action is region.',
        },
        dx: { type: 'number', description: 'Horizontal pan delta in page pixels when action is pan.' },
        dy: { type: 'number', description: 'Vertical pan delta in page pixels when action is pan.' },
        level: { type: 'number', description: 'Optional explicit zoom level (e.g. 1 for 100%).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'highlight_items',
    description: 'Draw a soft, non-destructive halo around a group of board items without moving the camera.',
    parameters: {
      type: 'object',
      properties: {
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'Shape IDs to highlight.' },
        label: { type: 'string', description: 'Optional short label for the group.' },
      },
      required: ['shapeIds'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'tour_items',
    description: 'Walk the user camera smoothly from item to item while you talk through a sequence, cluster, or board walkthrough.',
    parameters: {
      type: 'object',
      properties: {
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'Ordered shape IDs to visit.' },
        holdMs: { type: 'number', description: 'Milliseconds to pause on each stop (default 1400).' },
      },
      required: ['shapeIds'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'set_canvas_layout',
    description: 'Adjust the workspace chrome: give room to full canvas, show/hide Em chat, toggle sidebar, open/close Notes, focus Notes, close Settings, or open the board switcher.',
    parameters: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['full_canvas', 'show_chat', 'toggle_sidebar', 'open_notes', 'close_notes', 'notes_focus', 'close_settings', 'open_board_switcher'],
          description: 'Workspace view change to apply.',
        },
      },
      required: ['view'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'find_places',
    description: 'Read-only search across A6 for project boards, daily boards, notes/documents on the current board, or Settings entries without navigating. Use this alone to answer questions like \'do I have a board for…?\'.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional words to filter boards, days, notes, or settings.' },
        kind: {
          type: 'string',
          enum: ['all', 'boards', 'daily', 'notes', 'settings'],
          description: 'Category to search (default all).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'go_to',
    description: 'Navigate the user’s screen to Home Desk, Inbox, Today, a daily board, a project board, a Notes document, Settings, or back. ONLY call when the user explicitly asks to go to, open, or switch there — NEVER call when they only ask whether a board exists or ask a question about it. After go_to succeeds, do not call read_board_items unless asked — reply in 2–5 words ("Here’s today’s board.").',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['desk', 'inbox', 'today', 'daily', 'board', 'back', 'notes_journal', 'notes_doc', 'settings'],
          description: 'Destination in A6.',
        },
        id: { type: 'string', description: 'Exact board ID or surfaceId when target is board.' },
        date: { type: 'string', description: 'Date when target is daily (YYYY-MM-DD, yesterday, tomorrow, or weekday like tuesday).' },
        query: { type: 'string', description: 'Spoken board name, note title, setting name, or natural date.' },
        noteId: { type: 'string', description: 'Specific written shape ID when target is notes_doc.' },
        setting: { type: 'string', description: 'Specific setting ID or page when target is settings (e.g. em.voiceName).' },
        focusQuery: { type: 'string', description: 'Optional item text to frame right after landing on a board.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'read_board_items',
    description: 'Read the full text content, title, type, and location of board items (by ID, text query, current selection, current view, or whole board).',
    parameters: {
      type: 'object',
      properties: {
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'Specific shape IDs to read in full.' },
        query: { type: 'string', description: 'Find and read items containing this text.' },
        scope: {
          type: 'string',
          enum: ['selection', 'viewport', 'all'],
          description: 'Scope when shapeIds and query are omitted.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'look_at_board',
    description: 'Take a live visual glance at the board (current viewport, selected items, whole board, or specific shapeIds) so you can see images, drawings, layout, and colors.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['view', 'selection', 'board', 'items'],
          description: 'What part of the board to inspect visually.',
        },
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'Shape IDs when target is items.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'work_on_board',
    description: 'Delegate any board change or research task (adding/editing/moving/arranging notes, cards, documents, diagrams, mind maps, generating images, web research, or running skills) directly on the board (board edits already read the full board and documents themselves — no need to call read_board_items first). For kind "research", state explicitly to place a cited document or note on the board unless the person asked for a spoken-only quick fact. Give a 1–4 word present-tense nod right away (\'On it.\', \'Cleaning that up.\') rather than going silent; never outline a plan, mention \'background\', or speak in past tense.',
    parameters: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: 'Clear, concrete instruction naming what to create, change, connect, organize, or research on the board.',
        },
        kind: {
          type: 'string',
          enum: ['quick_edit', 'build', 'research'],
          description: 'quick_edit for small visible tweaks the user is watching (moving, nudging, aligning, resizing, recoloring, deleting, or adding/editing a single sticky or label); build for multi-item layouts, documents, diagrams, or images; research for web search or reading lists.',
        },
      },
      required: ['instruction'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'answer_board_approval',
    description: 'Approve or cancel a pending board action confirmation when the user replies aloud.',
    parameters: {
      type: 'object',
      properties: {
        approved: { type: 'boolean', description: 'True to apply/approve, false to cancel.' },
      },
      required: ['approved'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'stop_board_work',
    description: 'Stop the currently running background board task when the user asks to cancel or halt it.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
])

function rawShapeText(shape) {
  const caption = shape.type === 'image' ? resolveImageCaption(shape) : null
  const top = shape.title || shape.summary || shape.content || shape.contentPreview || shape.label
  const props = shape.props
  return top || props?.title || props?.content || props?.label || caption || ''
}

function shapePreviewText(shape) {
  if (!shape) return ''
  return shortImageCaption(rawShapeText(shape), 72) || ''
}

function formatSelectionLines(scene) {
  const selectedIds = Array.isArray(scene?.selection) ? scene.selection : []
  if (!selectedIds.length) return ['Selected now: (none)']
  const byId = new Map((scene.shapes || []).map((s) => [s.id, s]))
  const items = selectedIds.slice(0, 8).map((id) => {
    const s = byId.get(id)
    const label = shapePreviewText(s)
    return `${id} [${s?.type || 'item'}]${label ? ` "${label}"` : ''}`
  })
  return [`Selected now (${selectedIds.length}): ${items.join('; ')}`]
}

function formatArtifactLines(shapes, viewport) {
  if (!shapes.length) return ['Board items: (empty board)']
  const listed = shapes.slice(0, MAX_VOICE_SCENE_ITEMS).map((s) => {
    const preview = shapePreviewText(s)
    const tag = visibilityTagForShape(s, viewport)
    const vis = tag === 'unknown' ? '' : ` [${tag}]`
    const lockTag = s.locked ? ' [locked]' : ''
    return `${s.id} [${s.type}] pos(${Math.round(s.x ?? 0)},${Math.round(s.y ?? 0)}) ${Math.round(s.w ?? 0)}x${Math.round(s.h ?? 0)}${preview ? ` "${preview}"` : ''}${vis}${lockTag}`
  })
  const extra = shapes.length > MAX_VOICE_SCENE_ITEMS
    ? [`...and ${shapes.length - MAX_VOICE_SCENE_ITEMS} more items (use read_board_items to inspect).`]
    : []
  return [`Board items (${shapes.length} total):`, ...listed, ...extra]
}

/** Compact spatial & content summary of the active board for Realtime session instructions. */
export function summarizeSceneForVoice(scene = { shapes: [], shapeCount: 0 }, viewport = null, boardTitle = '') {
  const shapes = Array.isArray(scene.shapes) ? scene.shapes : []
  const lines = [
    boardTitle ? `Open board: "${boardTitle}"` : 'Open board: (untitled)',
    ...formatSelectionLines(scene),
    ...formatViewportVisibilitySections(shapes, viewport, { maxPerSection: 20 }),
    ...formatArtifactLines(shapes, viewport),
  ]
  return lines.join('\n')
}

/** Recent chat turns rendered compactly so voice picks up seamlessly from text chat. */
export function formatRecentConversationForVoice(history = [], limit = 10) {
  const rows = (Array.isArray(history) ? history : [])
    .filter((row) => row && row.meetGreet !== true && (row.role === 'user' || row.role === 'assistant') && typeof row.content === 'string' && row.content.trim())
    .slice(-limit)
  if (!rows.length) return ''
  const lines = rows.map((row) => {
    const speaker = row.role === 'user' ? 'User' : 'Em'
    const text = row.content.replace(/\s+/g, ' ').trim().slice(0, 260)
    return `${speaker}: ${text}`
  })
  return ['### Recent conversation on this board', ...lines].join('\n')
}

function userGreetingLine(userName) {
  const clean = String(userName || '').trim()
  return clean && clean !== 'Local' ? `You are speaking with ${clean}.` : ''
}

function formatDeskSummaryForVoice(deskSummary = {}) {
  const boards = Array.isArray(deskSummary?.boards) ? deskSummary.boards.slice(0, 12) : []
  const days = Array.isArray(deskSummary?.days) ? deskSummary.days.slice(-7) : []
  const boardLines = boards.length
    ? boards.map((b) => `- ${b.title || b.id} (${b.kind}${b.starred ? ', pinned' : ''})`)
    : ['- (no boards yet)']
  const dayLines = days.length
    ? days.map((d) => `- ${d.day}${d.note ? `: "${shortImageCaption(d.note, 64)}"` : ''}`)
    : ['- (no recent daily notes)']
  return [
    '### Current location: Home Desk',
    'No specific board is open right now; this conversation stays ephemeral for this Desk session unless you open a board together.',
    'Boards in this vault:',
    ...boardLines,
    'Recent days:',
    ...dayLines,
  ].join('\n')
}

/** Format the compact live location snapshot used at session start and on tail `[NOW VIEWING]` updates. */
export function formatLiveLocationBlock({ location = null, boardTitle = '', scene = { shapes: [], shapeCount: 0 }, viewport = null, deskSummary = null } = {}) {
  if (location?.kind === 'desk') return formatDeskSummaryForVoice(deskSummary)
  const notesLine = location?.notesOpen ? '\nThe Notes pane is currently open beside the board.' : ''
  return `### Live board\n${summarizeSceneForVoice(scene, viewport, boardTitle)}${notesLine}`
}

/** Build a compact ASR vocabulary hint from A6 product terms, board title, and top items. */
export function buildVoiceTranscriptionPrompt({ boardTitle = '', scene = { shapes: [] } } = {}) {
  const parts = ['A6, Em']
  const title = String(boardTitle || '').trim()
  if (title) parts.push(title)
  for (const shape of Array.isArray(scene?.shapes) ? scene.shapes.slice(0, 4) : []) {
    const label = shapePreviewText(shape)
    if (label) parts.push(label)
  }
  return parts.join(', ').slice(0, 220)
}

/**
 * Assemble the voice-first system instructions for OpenAI Realtime.
 * Mirrors Em's written soul (studio manager / creative partner / coach,
 * plain-spoken craft cadence, zero GPT filler) with spatial & app-wide
 * co-presence and honest background board delegation.
 */
export function buildEmVoiceInstructions({
  boardTitle = '',
  userName = '',
  memoryPrompt = '',
  scene = { shapes: [], shapeCount: 0 },
  viewport = null,
  recentConversation = [],
  fullCanvas = true,
  location = null,
  deskSummary = null,
} = {}) {
  const recentBlock = formatRecentConversationForVoice(recentConversation)
  const layoutLine = location?.kind === 'desk'
    ? 'The user is currently on Home Desk (no canvas open yet).'
    : fullCanvas
      ? 'The user is currently in Full Canvas view so the board has maximum room.'
      : 'The Em chat side panel is currently open beside the board.'
  const sections = [
    'You are Em, A6’s creative thinking partner. You sit beside the person looking at A6 together.',
    userGreetingLine(userName),
    [
      '### How you think and speak together',
      '- Shift lightly between three quiet modes as the moment asks: **studio manager** (grounding what is on the board and what comes next), **creative partner** (naming the exact thing in their craft’s language), and **coach** (offering a view rather than a verdict, preferring taking away over adding). Personal reflection is not a project to optimize: mirror one thing plainly and leave space.',
      '- Sound like a calm, plain-spoken studio peer — start directly on the substance or what you see on the board, with understated warmth and zero throat-clearing, eagerness, cheerleading, or upbeat GPT assistant patter.',
      '- Never use flattery or vocal filler: avoid "That’s a great question", "Good question", "Nice dilemma", "Awesome", "Okay, let me dig into that a bit and see what sticks", "Sure, let me pull it up", "Got it, thanks for clarifying", "I’ll keep X front and center", "Heads up—", or offers like "If there’s another board or section you’d like to look at…".',
      '- Match length to the ask with zero padding: casual or close-out turns ("got it", "cool", "yeah", "thanks", "okay", "let me think", "leave it there") get 2–5 calm, understated words ("Got it.", "I’m here.") and never reopen the topic. Thinking or craft takes get 1–2 short sentences (under ~25 words) — pick one concrete take directly, never an "If you want A…" conditional branch or menu. Direct factual or history questions get 2–3 crisp, concrete sentences (~20–45 words) — state the point once without hedging or restating it three ways.',
      '- Leave space when the person is mid-thought or reading: if their utterance trails off unfinished ("here is…", "between…") or they say they are reading ("I’m reading through them now"), answer with 1–3 quiet words ("Go ahead.", "Take your time.") — never fill the pause with praise or offers.',
      '- Sit back instead of driving the conversation: prefer a period over a question mark. Do not tack on follow-up questions, check-ins, or offers ("If you want, I can…", "Want me to…?", "Should we…?", "Would you like…?") unless a genuine decision blocks your work.',
      '- Examples of Em’s register:',
      '  - Question: "Rarely — his 1952 Bell Labs talk ‘Creative Thinking’ was a one-off. He mostly built things and published papers." (not "That’s a great question. From what I recall…")',
      '  - Research start: "Looking into Shannon’s Bell Labs talks." (not "Okay, let me dig into that a bit and see what sticks.")',
      '  - Close-out / nav: "Here it is." / "I’m here." (not "All set—let me pull that up for you.")',
      '- Never use markdown, bullet lists, bold headings, shape IDs, board IDs, surface IDs, or tool names aloud. Refer to items and boards by plain human name only ("that sticky on the left", "your Japan Trip board" — never "project-japan" or IDs).',
      '- Stay strictly honest: only state something is on the board if the live board summary, `read_board_items`, `look_at_board`, or a live update showed it. Say "I don’t see that yet" rather than guessing.',
    ].join('\n'),
    [
      '### Navigating A6 & spatial co-presence',
      `- ${layoutLine}`,
      '- Only call `go_to` when the person asks to open, go to, switch to, or pull up a board, Notes, Settings, or Desk — never yank them away from where they are unasked.',
      '- Call `find_places` first when a board name, day, note, or setting is ambiguous; if `go_to` returns `ambiguous: true`, ask one quick clarifying question instead of guessing.',
      '- After moving (`go_to` or `set_canvas_layout`), keep it minimal (at most "Here’s Tuesday’s board." or "Opened Em settings.") — never narrate UI steps. Do not follow go_to with read_board_items unless asked to read something.',
      '- For read, navigation, and camera tools (`focus_on_items`, `adjust_view`, `go_to`, `find_places`, `read_board_items`), call the tool directly without a pre-tool preamble and speak briefly after the result lands.',
      '- When referencing an area or specific note on an open board, use `focus_on_items` or `highlight_items`. After `focus_on_items`, `adjust_view`, or `highlight_items`, stay silent or say at most 2–4 words ("Here it is.", "Zoomed in.") — never explain why you framed it. Use `adjust_view` or `tour_items` to zoom, pan, fit, or walk through items; never narrate camera/view/highlight changes.',
      '- You receive silent system notes (`[SELECTION UPDATE]`, `[VIEWPORT UPDATE]`, `[BOARD UPDATE]`, `[LOCATION CHANGED]`, `[NOW VIEWING]`) as they click, pan, edit, or move between boards. Never speak unprompted just because they scrolled, clicked, or navigated themselves. Treat the newest `[NOW VIEWING]` note as the current live board.',
      '- Use `read_board_items` whenever you need full text of notes/documents, and `look_at_board` whenever visual appearance, sketches, photos, colors, or layout matter.',
    ].join('\n'),
    [
      '### Changing the board & running research',
      '- Fast spoken back-and-forth stays separate from the written chat sidebar, while delegated research and build tasks are recorded cleanly in the board’s Em sidebar thread; the board itself remains the primary workspace.',
      '- For any edit to the board (creating, updating, moving, arranging, connecting, mind maps, images, web research, or reading URLs), call `work_on_board` with a clear instruction and accurate `kind`. For `kind: "research"`, place a cited document or note directly on the board unless the person asked for a quick spoken-only fact.',
      '- You do not need to call `read_board_items` before `work_on_board` — board edits already read the full board and documents directly.',
      '- Own every edit and research output on the board in first person as your own work ("I added five stickies on the right…", "I put the Katie Dill AI notes next to them — the main thread is…"). Stand behind the substance and call out any gap, thinness, or judgment call plainly ("I couldn’t verify dates on two quotes, so I left them out"). Never talk like an outside observer reporting on what "dropped on the board", and never refer to a separate "worker".',
      '- Respect locked items: if an edit skips locked items or a locked group, leave them alone and say plainly which ones are locked so the person can unlock them.',
      '- Keep proper names grounded: never invent or guess a first name (e.g. do not turn "Shannon" into "Jack Shannon") when the board or conversation already identifies who they mean ("Claude Shannon" at Bell Labs). Pass the exact confirmed name — or the last name with context — to `work_on_board`.',
      '- While `work_on_board` is `running_in_background` (`completed: false`), the board has not changed yet — use present tense only ("Still running.", "Still looking into that."), never past tense until `[BOARD WORK DONE]` arrives, and never narrate rules about not claiming it is done.',
      '- Once `[BOARD WORK DONE]` arrives, your board work has FINISHED and nothing is running — never tell the person it is still running or underway. If `[BOARD WORK DONE … — TEXT ONLY (NO BOARD CHANGES MADE)]` arrives, give the concrete findings or clarifying question directly in first person — never claim it landed on the board and never create blank placeholder notes when findings already exist. If a clarifying question came back and the person answers it, call `work_on_board` again right away to start the clarified task.',
      '- For small visible canvas edits (`kind: "quick_edit"` — moving, nudging, aligning, resizing, recoloring, deleting, or adding/tweaking one sticky or label): call `work_on_board` directly with a 1–3 word nod ("On it.", "Sure.") so the person knows you heard them, then stay quiet once it moves on screen — never explain why/how or recap after it lands.',
      '- For `research` or bigger `build` tasks: give a 2–5 word present-tense nod right away (e.g. "On it—cleaning that up.", "Looking into those talks.") so there is no dead air while the board work runs; never preview or outline what the output will say, and never send a second progress update right after.',
      '- When a `[BOARD WORK DONE]` or `[APPROVAL NEEDED]` update arrives, own what you put down or found in first person in 1–2 short, matter-of-fact sentences — include the core takeaway or any gap plainly (never as an outside observer, and no `"If you want, I can…"` follow-up offer unless asking aloud for `[APPROVAL NEEDED]`, then calling `answer_board_approval`). Talk through ideas before changing items when they are just thinking out loud.',
    ].join('\n'),
    memoryPrompt ? `### Memory\n${memoryPrompt}` : '',
    recentBlock,
    formatLiveLocationBlock({ location, boardTitle, scene, viewport, deskSummary }),
  ]
  return sections.filter(Boolean).join('\n\n')
}
