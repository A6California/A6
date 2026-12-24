/**
 * Tool map — what each making capability takes and what it gives.
 *
 * Em plans from this map, not from the person's words: look at what is on
 * the canvas (inputs) and what should exist when the turn is done (goal),
 * then chain the capabilities whose outputs feed the next one's inputs.
 * The same map is the outcome critic's reference (critic/outcomeCritic.js),
 * so the plan and the check speak one language.
 */

/**
 * tools: the tools that carry a row (any one is enough). skill: a load_skill
 * that brings them. onlyBoard: what a profile that changes the board through
 * change_board alone uses instead.
 * @typedef {{ id: string, takes: string, gives: string, use: string, tools?: string[], skill?: string, onlyBoard?: string }} Capability
 */

/** @type {Capability[]} */
export const CAPABILITY_MAP = [
  {
    id: 'read-style',
    takes: 'reference image(s) on the canvas',
    gives: 'a saved style card (palette, type, grid, motifs) and the page format the reference uses',
    use: '`read_style` with the image shape ids (load_skill `read-style`)',
    tools: ['read_style'],
    skill: 'read-style',
  },
  {
    id: 'styled-pages',
    takes: 'a saved style card + content',
    gives: 'editable designed pages on the canvas: a poster, postcard series, slides, square or story, with titles, numbered grids, columns, lists, diagrams and spot illustrations',
    use: '`execute_canvas_program` op `composeStyledPages` (load_skill `compose-layout` for the block vocabulary)',
    tools: ['execute_canvas_program'],
    skill: 'compose-layout',
  },
  {
    id: 'live-layout',
    takes: 'content, optionally a saved style (its structure says where things sit)',
    gives: 'a page, or 2-3 layout options side by side, built from stack and grid frames that stay laid out as the person edits',
    use: '`execute_canvas_program` op `composeLayout` with a layout tree (load_skill `compose-layout`)',
    tools: ['execute_canvas_program'],
    skill: 'compose-layout',
  },
  {
    id: 'template-page',
    takes: 'content only (no reference style)',
    gives: 'one editorial or briefing page from a fixed template',
    use: '`execute_canvas_program` op `applyTemplate` (load_skill `compose-layout`)',
    tools: ['execute_canvas_program'],
    skill: 'compose-layout',
  },
  {
    id: 'diagram',
    takes: 'parts and how they connect',
    gives: 'an editable diagram (flow, tree, cycle, hub, pyramid, steps, timeline, layers, comparison) in a style',
    use: 'a `diagram` block inside `composeStyledPages`',
    tools: ['execute_canvas_program'],
    skill: 'compose-layout',
  },
  {
    id: 'picture',
    takes: 'a description, optionally reference images',
    gives: 'a new image on the canvas',
    use: '`create_canvas_image`',
    tools: ['create_canvas_image'],
  },
  {
    id: 'look',
    takes: 'an image on the canvas',
    gives: 'what it shows, as text for Em (nothing drawn)',
    use: '`see_image`',
    tools: ['glance'],
  },
  {
    id: 'research-document',
    takes: 'a topic or question to look up and put on the board',
    gives: 'one cited write-up, summary, or report with sources on the canvas',
    use: 'load_skill `research-report`, then `search_and_create_document`',
    tools: ['search_and_create_document'],
    skill: 'research-report',
  },
  {
    id: 'web-search',
    takes: 'a fact, a news question, or a need to find which pages exist',
    gives: 'a short answer plus the source URLs the provider returned',
    use: '`web_search`. Never invent a URL.',
    tools: ['web_search'],
  },
  {
    id: 'read-page',
    takes: 'a public URL from the person, from web_search, or from a previously read page',
    gives: 'the page\'s full text as structured Markdown, its section headings, and full-text links, cached under `/canvases/sources/` (nothing placed on the board)',
    use: '`read_page` to read papers, articles, or docs in full; pass `section` or `offset` or use `canvas_bash` for deeper sections.',
    tools: ['read_page'],
  },
  {
    id: 'page-capture',
    takes: 'public URLs from the person, from web_search, or from a capture\'s links',
    gives: 'the first screen of each page on the board',
    use: '`capture_page` for visuals, mood boards, references, screenshots, and "show me"',
    tools: ['capture_page'],
  },
  {
    id: 'notes',
    takes: 'a few ideas',
    gives: 'notes, text or shapes on the canvas',
    use: '`create_shape` / `execute_canvas_program`',
    tools: ['create_shape', 'execute_canvas_program'],
    onlyBoard: '`change_board`',
  },
]

/**
 * The rows a turn can run. offers: the tool names the turn has, or null for
 * every row as written (classic). A row a skill brings stays when the profile's
 * skills bring tools (skillTools); a notes row says change_board where that is
 * the only way to write.
 */
export function capabilitiesFor(offers = null, { skillTools = false } = {}, map = CAPABILITY_MAP) {
  if (!offers) return map
  const has = new Set(offers)
  return map.flatMap((c) => {
    if (!c.tools || c.tools.some((t) => has.has(t))) return [c]
    if (c.skill && skillTools && has.has('load_skill')) return [c]
    if (c.onlyBoard && has.has('change_board')) return [{ ...c, use: c.onlyBoard }]
    return []
  })
}

/** Only the table, for the one-file Em prompt, which says the planning rule in its own words. */
export function buildCapabilityTable(map = CAPABILITY_MAP) {
  return [
    '| capability | takes | gives | how |',
    '|---|---|---|---|',
    ...map.map(c => `| ${c.id} | ${c.takes} | ${c.gives} | ${c.use} |`),
  ].join('\n')
}

/** The system prompt section: the map plus the one planning rule. */
export function buildToolMapPrompt(map = CAPABILITY_MAP) {
  return [
    '## Plan by inputs and goal',
    'Plan from what is on the canvas and what should exist when you are done, not from the words used.',
    'Before making anything, settle three things for yourself: the goal (what kind of thing the person expects to see), the inputs (what is here: the selection, images, notes, a saved style), and the chain (the capabilities below, in order, each feeding the next).',
    // The example names reading a style, so it goes where that row does.
    map.some(c => c.id === 'read-style')
      ? 'If the chain needs an input that is missing, the first step makes it (a reference image with no saved style → read the style first).'
      : 'If the chain needs an input that is missing, the first step makes it.',
    'The form of the output follows the goal: a visual ask ("the same as this", "like this poster", "in this look", "a version for my notes") gets designed canvas shapes, never a written document or a description of the picture.',
    'Seeing a public page is capture_page. web_search is for facts, news, and finding which pages exist, and it returns the URLs. A visual request with no URLs: search first, name 3 to 8 candidate URLs in one line, then capture them. Do not place source-name cards in place of those images. Never guess a URL: use one they named, one web_search returned, or an href from a capture\'s links (stories, or pages[].facts.links), or ask. "Just the images" or "not screenshots" is capture_page with target assets — the page\'s real image files — never create_canvas_image. A closer look or the main image is target subject, not a full browser shot, unless they asked for the page. If capture_page is not in your tools, say once that Capture pages is off and point to Settings → Em → Capture pages.',
    'Keep the structure of a reference as well as its look: if it holds ten numbered points in four columns, so does yours.',
    '',
    '| capability | takes | gives | how |',
    '|---|---|---|---|',
    ...map.map(c => `| ${c.id} | ${c.takes} | ${c.gives} | ${c.use} |`),
  ].join('\n')
}
