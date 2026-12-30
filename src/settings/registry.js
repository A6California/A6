/**
 * Settings registry: one list of pages and settings. The nav, search and deep
 * links (openSettings('em.openrouterKey')) all read it, and each row reads its
 * label and description from here, so the copy lives in one place.
 *
 * Page `when`:
 *   'desktop'  — the Mac app only (ctx.desktopApp). Hidden in a browser.
 *   'editions' — shown only once Beta features → Editions is turned on (ctx.editionsEnabled).
 *   'adminDev' — local machine-only developer config (ctx.adminDevEnabled). Hidden for public users.
 */

export const SETTINGS_PAGES = [
  { id: 'general', label: 'General', icon: 'general' },
  { id: 'canvas', label: 'Canvas', icon: 'canvas' },
  { id: 'em', label: 'Em', icon: 'em' },
  { id: 'skills', label: 'Skills', icon: 'skills' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'shortcuts' },
  { id: 'editions', label: 'Editions', icon: 'editions', when: 'editions' },
  { id: 'dictation', label: 'Dictation', icon: 'dictation', when: 'desktop' },
  { id: 'experimental', label: 'Beta features', icon: 'experimental' },
  { id: 'adminDev', label: 'Admin Dev', icon: 'adminDev', when: 'adminDev' },
]

export const SETTINGS = [
  { id: 'general.photo', page: 'general', section: 'You', label: 'Photo',
    description: 'Shown on your messages and comments.', keywords: ['avatar', 'face', 'picture', 'profile'] },
  { id: 'general.name', page: 'general', section: 'You', label: 'Name',
    description: 'Em calls you by this name. Stored in this vault.', keywords: ['profile', 'you', 'display name'] },
  { id: 'general.nuxTour', page: 'general', section: 'About A6', label: 'Welcome tour',
    description: 'Guided walkthrough of the sidebar, canvas, Notes, and Em on the Welcome board.', keywords: ['tour', 'walkthrough', 'welcome', 'onboarding', 'nux', 'getting started', 'guide'] },
  { id: 'general.welcomeCard', page: 'general', section: 'About A6', label: 'Welcome card',
    description: 'A short overview of your local vault, canvas, and Em.', keywords: ['welcome', 'intro', 'onboarding', 'card', 'getting started'] },
  { id: 'general.whatsNew', page: 'general', section: 'About A6', label: 'What’s new',
    description: 'Highlights from the current version of A6.', keywords: ['whats new', 'release notes', 'changelog', 'version', 'update', 'highlights'] },

  { id: 'canvas.background', page: 'canvas', section: 'Boards', label: 'Background',
    description: 'For boards where you have not picked one. A board keeps its own pick.', keywords: ['background', 'grid', 'dots', 'blank', 'page', 'pattern', 'board', 'default', 'new'] },
  { id: 'canvas.dailyStart', page: 'canvas', section: 'Boards', label: 'Start each day’s board with',
    description: 'The calendar sheet shows the date. You can move, restyle or delete it like anything else.', keywords: ['daily', 'day', 'today', 'calendar', 'sheet', 'date', 'start', 'nothing', 'blank', 'board', 'default', 'new'] },
  { id: 'canvas.colorPicker', page: 'canvas', section: 'Boards', label: 'Color picker',
    description: 'Open color pickers on the OKLCH paper grid or perceptual OKLCH sliders.', keywords: ['color', 'colour', 'picker', 'grid', 'sliders', 'oklch', 'palette', 'swatch'] },
  { id: 'canvas.shapeFill', page: 'canvas', section: 'Shapes', label: 'Fill',
    description: 'Rectangles, circles, diamonds and the other shapes.', keywords: ['shape', 'colour', 'color', 'fill', 'rectangle', 'default', 'new'] },
  { id: 'canvas.stickyColor', page: 'canvas', section: 'Sticky notes', label: 'Color',
    description: 'The paper color of a new sticky.', keywords: ['sticky', 'note', 'colour', 'color', 'yellow', 'default', 'new'] },
  { id: 'canvas.stickyFont', page: 'canvas', section: 'Sticky notes', label: 'Font',
    keywords: ['sticky', 'note', 'font', 'serif', 'sans', 'typeface', 'default'] },
  { id: 'canvas.textFont', page: 'canvas', section: 'Text', label: 'Font',
    description: 'Text boxes you place on the board.', keywords: ['text', 'font', 'serif', 'sans', 'mono', 'typeface', 'default'] },
  { id: 'canvas.textSize', page: 'canvas', section: 'Text', label: 'Size',
    keywords: ['text', 'font', 'size', 'large', 'small', 'default'] },
  { id: 'canvas.arrowColor', page: 'canvas', section: 'Arrows', label: 'Color',
    keywords: ['arrow', 'connector', 'colour', 'color', 'default'] },
  { id: 'canvas.arrowLine', page: 'canvas', section: 'Arrows', label: 'Line',
    description: 'Solid, dashed or dotted.', keywords: ['arrow', 'connector', 'dash', 'dashed', 'dotted', 'solid', 'stroke', 'default'] },
  { id: 'canvas.arrowPath', page: 'canvas', section: 'Arrows', label: 'Path',
    description: 'Straight, curved, or elbow with right angles.', keywords: ['arrow', 'connector', 'routing', 'curved', 'straight', 'elbow', 'default'] },
  { id: 'canvas.arrowWeight', page: 'canvas', section: 'Arrows', label: 'Thickness',
    keywords: ['arrow', 'connector', 'stroke', 'width', 'weight', 'thick', 'thin', 'default'] },
  { id: 'canvas.lineColor', page: 'canvas', section: 'Lines', label: 'Color',
    description: 'Plain lines with no arrowhead.', keywords: ['line', 'colour', 'color', 'stroke', 'default'] },
  { id: 'canvas.penColor', page: 'canvas', section: 'Pen', label: 'Color',
    keywords: ['pen', 'draw', 'ink', 'colour', 'color', 'default'] },
  { id: 'canvas.penSize', page: 'canvas', section: 'Pen', label: 'Size',
    keywords: ['pen', 'draw', 'ink', 'size', 'width', 'thick', 'default'] },
  { id: 'canvas.reset', page: 'canvas', section: 'Reset', label: 'Use A6 defaults',
    description: 'Put every canvas default back to how A6 ships.', keywords: ['reset', 'restore', 'default', 'canvas'] },

  { id: 'em.provider', page: 'em', section: 'Model key', label: 'Em runs on',
    description: 'Pick one when more than one is set up. Automatic uses ChatGPT, then an OpenAI key, then OpenRouter, then a local model.',
    keywords: ['provider', 'choose', 'pick', 'switch', 'chatgpt', 'openai', 'openrouter', 'local', 'model'] },
  { id: 'em.chatgpt', page: 'em', section: 'Model key', label: 'ChatGPT account',
    description: 'Sign in and Em runs on your ChatGPT plan. No key needed.',
    keywords: ['chatgpt', 'openai', 'gpt', 'sign in', 'login', 'account', 'plan', 'subscription', 'plus', 'pro'] },
  { id: 'em.apiKey', page: 'em', section: 'Model key', label: 'API key',
    description: 'OpenAI or OpenRouter. Kept on this Mac, never in the vault.',
    keywords: ['api', 'key', 'token', 'openai', 'openrouter', 'secret', 'connect'] },
  { id: 'em.openaiKey', page: 'em', section: 'Model key', label: 'OpenAI key',
    description: 'Your own OpenAI API key. Everything Em does runs on it, images included. Kept in this Mac’s app data, never in the vault.',
    keywords: ['api', 'key', 'token', 'openai', 'gpt', 'secret', 'images'] },
  { id: 'em.openrouterKey', page: 'em', section: 'Model key', label: 'OpenRouter key',
    description: 'Kept in this Mac’s app data, never in the vault.', keywords: ['api', 'key', 'token', 'openrouter', 'secret'] },
  { id: 'em.baseUrl', page: 'em', section: 'Model key', label: 'Local model URL',
    description: 'Ollama or LM Studio on this Mac. Used when you are not signed in and no key is saved.', keywords: ['ollama', 'lm studio', 'openai', 'compatible', 'local', 'url'] },
  { id: 'em.conversationModel', page: 'em', section: 'Models', label: 'Conversation',
    description: 'What Em thinks and writes with.', keywords: ['model', 'llm', 'gemini', 'claude', 'gpt', 'llama'] },
  { id: 'em.deepModel', page: 'em', section: 'Models', label: 'Deep / high-effort',
    description: 'Used when you add #high to a message or Em switches to deep research.',
    keywords: ['model', 'deep', 'high', 'effort', 'reasoning', 'sol', 'opus', 'pro', 'think', '#high'] },
  { id: 'em.visionModel', page: 'em', section: 'Models', label: 'Image & vision',
    description: 'Reads imports and pictures on the board. Needs a vision model.', keywords: ['model', 'image', 'vision', 'picture', 'pdf', 'import'] },
  { id: 'em.testModels', page: 'em', section: 'Models', label: 'Test models',
    description: 'Sends a tiny check to verify your key and chosen models respond.',
    keywords: ['test', 'check', 'verify', 'probe', 'connection', 'key', 'model', 'latency'] },
  { id: 'em.voiceName', page: 'em', section: 'Voice', label: 'Voice',
    description: 'How Em sounds during live voice conversations (⇧⌘E).',
    keywords: ['voice', 'speech', 'talk', 'realtime', 'audio', 'marin', 'cedar', 'beta'] },
  { id: 'em.voiceModel', page: 'em', section: 'Voice', label: 'Realtime voice model',
    description: 'OpenAI Realtime speech-to-speech model used for live voice (defaults to Mini for lower cost).',
    keywords: ['voice', 'realtime', 'model', 'speech', 'audio', 'gpt-realtime', 'mini', 'cost', 'beta'] },
  { id: 'em.voiceSummary', page: 'em', section: 'Voice', label: 'Call-end summary',
    description: 'Show a concise summary card when a voice call ends, ready to save to Notes or copy.',
    keywords: ['voice', 'summary', 'notes', 'call', 'end', 'recap', 'gist'] },
  { id: 'em.memory', page: 'em', section: 'Memory', label: 'What Em remembers',
    description: 'What you asked Em to remember. Delete one and Em forgets it.',
    keywords: ['memory', 'remember', 'forget', 'delete', 'remove', 'facts', 'saved'] },
  { id: 'em.boardAsk', page: 'em', section: 'Asking first', label: 'Em asks first on this board',
    description: 'Each board keeps its own; new boards start at “before deleting several” of your things. Your pick also covers Em changing this board while it isn’t open: she asks every time, unless you pick never. Whatever you pick, Em still asks before sending anything off this Mac.',
    keywords: ['ask', 'approve', 'approval', 'apply', 'confirm', 'permission', 'delete', 'trust', 'undo', 'board'] },

  { id: 'experimental.dreaming', page: 'experimental', section: 'Beta features', label: 'Background dreaming',
    description: 'Distills daily and weekly memory notes in the background. Uses your connected model or ChatGPT allowance.',
    keywords: ['dream', 'dreaming', 'memory', 'daily', 'weekly', 'notes', 'background', 'beta', 'experimental'] },
  { id: 'experimental.editions', page: 'experimental', section: 'Beta features', label: 'Editions',
    description: 'Scheduled canvas deliveries learned from an example you show Em.',
    keywords: ['editions', 'schedule', 'schedules', 'recurring', 'morning', 'briefing', 'daily', 'weekly', 'beta', 'experimental'] },
  { id: 'experimental.capturePages', page: 'experimental', section: 'Beta features', label: 'Capture pages',
    description: 'Em can open a public page and drop the first screen on the board you have open. Off until you turn it on.',
    keywords: ['capture', 'screenshot', 'page', 'url', 'website', 'reference', 'tray', 'beta', 'experimental'] },
  { id: 'experimental.voiceMode', page: 'experimental', section: 'Beta features', label: 'Voice mode',
    description: 'Live two-way voice with Em across A6 (⇧⌘E). Requires an OpenAI API key in Settings → Em (~$0.02–$0.03/min on Mini).',
    keywords: ['voice', 'talk', 'realtime', 'audio', 'speech', 'openai', 'beta', 'experimental'] },

  { id: 'skills.custom', page: 'skills', section: 'Your skills', label: 'Custom skills',
    description: 'Markdown playbooks in your vault’s skills/ folder that Em loads on demand.',
    keywords: ['skills', 'custom', 'markdown', 'playbook', 'prompt', 'instructions', 'folder', 'slash'] },
  { id: 'skills.builtin', page: 'skills', section: 'Built-in skills', label: 'Built-in skills',
    description: 'A6’s bundled skills. Turn any off or extend them with personal preferences.',
    keywords: ['skills', 'built-in', 'builtin', 'customize', 'extend', 'meeting', 'research'] },

  { id: 'shortcuts.quietMode', page: 'shortcuts', section: 'Focus', label: 'Quiet mode',
    description: 'Hide both sidebars to work on the canvas alone. Press again to bring back what was open.',
    keywords: ['quiet', 'canvas only', 'sidebars', 'sidebar', 'focus', 'hide', 'distraction', 'zen', 'panels', 'panes', 'backslash'] },
  { id: 'shortcuts.app', page: 'shortcuts', section: 'App', label: 'App shortcuts',
    description: 'Switch boards, toggle sidebars, Notes, Em, voice, and Settings.',
    keywords: ['keyboard', 'hotkeys', 'sidebar', 'notes', 'em', 'switcher', 'quiet', 'voice', 'settings'] },
  { id: 'shortcuts.tools', page: 'shortcuts', section: 'Tools', label: 'Canvas tools',
    description: 'Single-key shortcuts for pointer, hand, pen, sticky, text, document, frame, connector, and mind map.',
    keywords: ['keyboard', 'hotkeys', 'pointer', 'hand', 'pen', 'sticky', 'text', 'document', 'frame', 'connector', 'mind map'] },
  { id: 'shortcuts.view', page: 'shortcuts', section: 'View', label: 'View and navigation',
    description: 'Zoom, fit, pan, cycle the grid, and step between frames.',
    keywords: ['keyboard', 'hotkeys', 'zoom', 'fit', 'pan', 'grid', 'frame', 'reset'] },

  { id: 'editions.active', page: 'editions', section: 'Editions', label: 'Active and paused editions',
    description: 'Scheduled and on-demand editions saved in your vault, with what each one delivers.',
    keywords: ['editions', 'schedule', 'schedules', 'recurring', 'morning', 'briefing', 'daily', 'weekly', 'paused', 'running', 'job'] },
  { id: 'editions.legacy', page: 'editions', section: 'Earlier schedules', label: 'Earlier form schedules',
    description: 'Older recipe schedules from .a6/schedules.json. Pause or remove them once moved to Editions.',
    keywords: ['recipe', 'recipes', 'schedule', 'schedules', 'legacy', 'old', 'arxiv'] },

  { id: 'dictation.model', page: 'dictation', section: 'Speech model', label: 'Speech model',
    description: 'Parakeet, English. Runs on this Mac; your voice is never uploaded.', keywords: ['voice', 'speech', 'mic', 'microphone', 'transcribe', 'parakeet', 'download'] },
  { id: 'dictation.cleanup', page: 'dictation', section: 'Cleanup', label: 'Tidy what I say',
    description: 'Removes um, uh and repeats, and fixes punctuation. Keeps your words and tone.', keywords: ['voice', 'filler', 'clean', 'punctuation', 'grammar', 'tidy'] },
  { id: 'dictation.shortcut', page: 'dictation', section: 'Shortcut', label: 'Hold Right ⌥ to talk',
    description: 'In a note, hold the right Option key, speak, and let go. Or click the mic in the notes toolbar.', keywords: ['voice', 'option', 'alt', 'push to talk', 'hotkey', 'keyboard'] },

  { id: 'adminDev.config', page: 'adminDev', section: 'Local config', label: 'Machine config',
    description: 'Local admin-dev.json path, active vault, and traces folder.', keywords: ['admin', 'dev', 'debug', 'config', 'path', 'local'] },
  { id: 'adminDev.flags', page: 'adminDev', section: 'Dev flags', label: 'Voice debug bar',
    description: 'Show a compact live strip (model, phase, turns, estimated cost, worker state) above the voice pill.', keywords: ['admin', 'dev', 'debug', 'flag', 'voice', 'cost'] },
  { id: 'adminDev.traces', page: 'adminDev', section: 'Traces', label: 'Recent traces and voice calls',
    description: 'Inspect local JSON traces from OS app-data or A6_TRACE_DIR.', keywords: ['admin', 'dev', 'debug', 'trace', 'voice', 'inspect'] },
  { id: 'adminDev.evals', page: 'adminDev', section: 'Commands', label: 'CLI commands',
    description: 'Copy-ready eval and Admin Dev CLI commands for this vault.', keywords: ['admin', 'dev', 'eval', 'cli', 'smoke'] },
]

const PAGE_BY_ID = new Map(SETTINGS_PAGES.map((page) => [page.id, page]))
const SETTING_BY_ID = new Map(SETTINGS.map((setting) => [setting.id, setting]))

export function getSettingsPage(id) {
  return PAGE_BY_ID.get(id) || null
}

export function getSetting(id) {
  return SETTING_BY_ID.get(id) || null
}

/** ctx: { desktopApp, editionsEnabled, adminDevEnabled }. Returns 'shown' | 'hidden'. */
export function pageVisibility(page, ctx = {}) {
  if (page.when === 'desktop') return ctx.desktopApp ? 'shown' : 'hidden'
  if (page.when === 'editions') return ctx.editionsEnabled ? 'shown' : 'hidden'
  if (page.when === 'adminDev') return ctx.adminDevEnabled ? 'shown' : 'hidden'
  return 'shown'
}

export function visiblePages(ctx = {}) {
  return SETTINGS_PAGES.filter((page) => pageVisibility(page, ctx) === 'shown')
}

/** A page id, a setting id, or nothing → { page, setting } for a page that can open. */
export function resolveSettingsTarget(target, ctx = {}) {
  const normalized = target === 'beta' ? 'experimental' : target
  const setting = typeof normalized === 'string' ? getSetting(normalized) : null
  const pageId = setting ? setting.page : (typeof normalized === 'string' ? normalized : '')
  const page = getSettingsPage(pageId)
  if (!page || pageVisibility(page, ctx) === 'hidden') return { page: null, setting: null }
  return { page: page.id, setting: setting?.id || null }
}

function normalize(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Every query word must appear in the setting's label, description, keywords, section or page name. */
export function searchSettings(query, ctx = {}) {
  const q = normalize(query)
  if (!q) return []
  const words = q.split(' ')
  const results = []
  for (const setting of SETTINGS) {
    const page = PAGE_BY_ID.get(setting.page)
    if (pageVisibility(page, ctx) === 'hidden') continue
    const label = normalize(setting.label)
    const haystack = normalize([setting.label, setting.description, setting.section, page.label, ...(setting.keywords || [])].join(' '))
    if (!words.every((word) => haystack.includes(word))) continue
    const score = label.startsWith(q) ? 0 : label.includes(q) ? 1 : 2
    results.push({ setting, page, score })
  }
  return results.sort((a, b) => a.score - b.score).map(({ setting, page }) => ({ ...setting, pageLabel: page.label }))
}
