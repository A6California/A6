/**
 * Initiative resolver — the single per-turn policy authority.
 *
 * One module decides, once per turn, how much initiative Em may take and
 * which (single) system instruction steers the turn. The priority stack is
 * explicit and ordered by signal precision:
 *
 *   1. clarify_only — user explicitly capped initiative ("just ask questions")
 *   2. hold_canvas  — user explicitly locked the canvas ("don't change anything")
 *   3. meta         — user is asking about tool choice / process
 *   4. confirm      — user is confirming a prior proposal
 *   5. act          — inferred canvas mutation/repair request
 *   6. open         — everything else (chat-first)
 *
 * HARD enforcement (stripping side-effect tools from the schema) is reserved
 * for modes 1–3, where the signal is explicit or near-explicit user text.
 * Modes 4–6 come from the keyword classifier, which is a HINT: it selects the
 * per-turn instruction and telemetry label but never removes capability and
 * never forces a tool call. The model's own reply is the arbiter of intent —
 * see indicatesUnfulfilledCanvasIntent, which gates the loop's corrective
 * retry on the model claiming/promising canvas work it did not perform.
 *
 * Lean trial (`lean: true`): skip classifyCanvasIntent and the meta/confirm/act
 * keyword stack. Keep only explicit hard gates (clarify_only, hold_canvas).
 * Everything else is open, tools on, no per-intent instruction.
 */

import { normalizeCanvasActionLanguage } from '../../shared/canvasActionLanguage.js'

// Explicit "keep the canvas as-is" phrases. These are the ONE case where intent
// is allowed to hard-remove mutation tools from the schema — the user has told
// us not to touch the board. Everything else keeps tools and relies on the
// intent instruction + model judgment (soft gate).
const CONVERSATIONAL_LOCK_RE = /\b(just talking|just chatting|no tools needed|no tool needed|no action needed|not asking you to|before changing anything|no changes? needed|no board changes?|no canvas changes?|(?:don't|do not|dont)\s+(?:change|modify|touch)\s+(?:anything(?!\s+else)|the (?:board|canvas)|anything on the (?:board|canvas))|(?:don't|do not|dont)\s+(?:change|modify|touch)\s+(?:this|that|these|those|it|them)(?:\s+first)?[\s,;—-]+(?:just\s+)?(?:tell|explain|describe|answer|inspect|check|verify|look))\b/

// User explicitly caps Em initiative — questions only, no drafting/advice yet.
const INITIATIVE_CAP_RE = /\b(don't|do not|dont)\s+(draft|propose|suggest|recommend|write)\b|\bnot yet\b|\bhold off\b|\bbefore you (draft|propose|suggest|recommend|write)\b|\bno (draft|proposal|suggestions?)\b/
const CLARIFICATION_ONLY_REQUEST_RE = /\bjust ask (me )?(some )?(clarifying )?questions?\b|\bask (me )?(some )?(clarifying )?questions?\b|\b(clarifying )?questions? (only|first)\b|\bonly ask (me )?(some )?(clarifying )?questions?\b/

export function relaxContractions(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\bdont\b/g, "don't")
    .replace(/\bdidnt\b/g, "didn't")
    .replace(/\bdoesnt\b/g, "doesn't")
    .replace(/\bcant\b/g, "can't")
}

export function isConversationalLock(text) {
  if (!text) return false
  return CONVERSATIONAL_LOCK_RE.test(relaxContractions(text))
}

/**
 * User capped initiative: reply with clarifying questions only — no framing,
 * positioning advice, or board artifacts until they invite it.
 */
export function isClarificationOnlyCap(text) {
  if (!text) return false
  const relaxed = relaxContractions(text)
  if (/\bjust ask (me )?(some )?clarifying questions?\b/.test(relaxed)) return true
  if (/\bonly ask (me )?(some )?(clarifying )?questions?\b/.test(relaxed)) return true
  if (/\bask me (some )?clarifying questions? (first|only)\b/.test(relaxed)) return true
  if (/\bdon't draft anything yet\b/.test(relaxed) && /\bask\b/.test(relaxed)) return true
  return INITIATIVE_CAP_RE.test(relaxed) && CLARIFICATION_ONLY_REQUEST_RE.test(relaxed)
}

/**
 * User is asking for a take, not authorizing a board change.
 * Used by the lean loop so "I'm going to look" does not force a place().
 */
export function isAlignmentSeekingTurn(text) {
  if (!text) return false
  const relaxed = relaxContractions(text)
  if (/\bwhat do you think\b/.test(relaxed)) return true
  if (/\bshould we\b[\s\S]{0,240}\bor\b/.test(relaxed)) return true
  if (/\bany gaps\b/.test(relaxed) && /\?/.test(relaxed)) return true
  return false
}

export function clarificationOnlyCapInstruction() {
  return [
    'System initiative boundary: the user explicitly capped initiative for this turn.',
    'Reply with 1–3 short clarifying questions only. Target under 200 characters total.',
    'Do not give strategic framing, positioning advice, recommendations, or a problem recap.',
    'Do not reference board items unless a question truly needs that anchor.',
    'Do not load skills, create board artifacts, or promise to draft or place anything.',
    'End after the questions — no preamble like "before we shape this angle".',
  ].join('\n')
}

export function classifyCanvasIntent(text, options = {}) {
  const selectionCount = Number(options?.selectionCount) || 0
  if (!text) return 'uncertain'
  const relaxed = normalizeCanvasActionLanguage(relaxContractions(text))
  const conversationalOverride = isConversationalLock(relaxed)
  if (conversationalOverride) return 'informational'

  // "start" counts as an action verb but only routes to mutation alongside a
  // canvas target ("start a mind-map…"); bare "let's start by…" stays chat-first.
  // "map" inside the NOUN "mind map"/"mind-map"/"mindmap" must not count as the
  // action verb "map" — otherwise "tell me about the mind map" reads as
  // action+target and misroutes to mutation (Bugbot on #446). Mask the noun
  // before the verb test; the target regex below still sees it.
  const actionScan = relaxed.replace(/\bmind[- ]?maps?\b/g, 'mindmapnoun')
  const hasCanvasAction = /\b(add|create|make|draw|insert|place|put|move|shift|center|centre|align|distribute|arrange|layout|organize|organise|tidy|neaten|clean up|resize|delete|remove|connect|style|color|colour|update|change|turn|convert|transform|visualize|visualise|diagram|map|replace|rebuild|recreate|swap|edit|rewrite|re-write|revise|reword|rephrase|modify|shorten|lengthen|expand|condense|trim|tighten|polish|reformat|format|proofread|capitalize|capitalise|bold|italicize|italicise|correct|rename|start|begin|integrate|merge|fill in|populate)\b/.test(actionScan)
  // Content-level edit verbs — combined with a live selection or a deictic these
  // strongly imply "change the thing I'm pointing at" (e.g. "shorten this").
  const hasContentEditVerb = /\b(edit|rewrite|re-write|revise|reword|rephrase|rename|modify|shorten|lengthen|expand|condense|trim|tighten|polish|reformat|format|proofread|capitalize|capitalise|bold|italicize|italicise|correct|change|update|replace|fix|integrate|merge|fill in|populate)\b/.test(relaxed)
  // mind-map vocabulary included: "Start a mind-map called X with branches Y"
  // must always read as mutation (UXR A6-210 failure 5 — the same phrasing
  // routed act in most scenarios but open·informational in the F1 recheck).
  // schedule/itinerary/document: guest sessions often say "put this on the schedule"
  // without saying note/document (A6-348).
  const hasCanvasTarget = /\b(canvas|board|shape|artifact|note|notes|sticky|stickies|card|cards|image|images|photo|photos|arrow|connector|them|these|those|this|it|group|selection|selected|under|above|beside|next to|headline|heading|purpose|text|copy|wording|label|labels|content|paragraph|paragraphs|sentence|sentences|word|words|title|titles|body|caption|captions|line|bullet|bullets|list|mind-?maps?|mind maps?|node|nodes|branch|branches|subtree|subtrees|schedule|itinerary|document|documents|doc|paper|duplicate|duplicates)\b/.test(relaxed)
  const hasDeictic = /\b(this|that|these|those|it|them|selection|selected)\b/.test(relaxed)
  const isInformationRequest = /\b(what|where|when|whether|why|how|explain|describe|summarize|summarise|tell me|is it|is there|can you see|do you see)\b/.test(relaxed)
  const isIdeationConversation = /\b(brainstorm|ideate|ideating|think through|talk me through|talk through|talking about|riff|explore ideas|workshop|jam on|help me think)\b/.test(relaxed)
  const isRetryOrRepairRequest = /\b(try again|retry|again|redo|re-do|rerun|not yet|didn't|did not|doesn't|does not|don't see|do not see|not showing|not showing yet|not there|failed|fix it|shall we try)\b/.test(relaxed)
    || /\b(i )?(don't|dont) see\b/.test(relaxed)
  const isFixRequest = /\bfix (the|this|that|my|it|spacing|alignment|layout|overlap)\b/.test(relaxed)
  const hasToolChoiceTopic = /\b(tool|tools|tooling|tool choice|function|create_shape|update_shape|delete_shapes|execute_canvas_program|canvas_action|canvas action|canvas program|batch|super-canvas|low-level)\b/.test(relaxed)
  const hasToolChoiceQuestion = /\b(why|whether|should|correct|right|best|better|rather than|instead of|chose|choose|choice|using|used|use|prefer|appropriate)\b/.test(relaxed) || relaxed.includes('?')
  const explicitlyRequestsRedoWithTool = /\b(redo|re-do|rerun|run it|do it|go ahead|replace|recreate|rebuild|fix)\b/.test(relaxed)

  const isHypotheticalCanvasQuestion = /\b(what would|what if|would it look like)\b/.test(relaxed)
  const asksPastPlacement = /\bwhere did you (place|put|add|move|leave)\b/.test(relaxed)
    || /\bwhere (are|were) (they|these|those|it|the notes|the shapes)\b/.test(relaxed)
  const trimmed = relaxed.trim()
  // A genuine question that merely mentions an edit-ish token which doubles as a
  // noun/adjective ("what format is this?", "should this be bold?", "is that
  // correct?"). Without this guard those tokens hit the action+target branch and
  // are misread as mutation. Polite imperatives ("can you make this bigger?")
  // keep an explicit action verb, so they are excluded and still route to mutation.
  const isPureQuestion = /\?\s*$/.test(trimmed)
    && /^(what|whats|what's|which|whose|who|is|are|was|were|does|do|did|how|why|where|when|should|shall|can|could|would|will)\b/.test(trimmed)
    && !/\b(please|can you|could you|would you|will you|make|create|add|draw|insert|place|put|move|delete|remove|turn this into|turn it into|go ahead)\b/.test(relaxed)
  const isShortAffirmation = trimmed.length <= 40 && (
    /^(yes|yep|yeah|ok|okay|sure|please|do it|go ahead|sounds good|let's do it|lets do it|that works|perfect|very good)[\s!.,?-]*$/.test(trimmed)
    || /\b(yes|yep|ok|okay)[\s!.,-]*(please|go ahead|do it)\b/.test(trimmed)
  )
  const isDoThatConfirmation = trimmed.length <= 24 && /^(do that|do this)[\s!.,?-]*$/.test(trimmed)
  const isRefinementFollowUp = trimmed.length <= 64 && (
    /\b(yes but|but only|only three|only \d+|just those|just three|a bit smaller|a bit larger|a bit taller|smaller though|bigger though|more compact|fewer notes)\b/.test(relaxed)
    || /^(smaller|bigger|larger|taller|shorter|compact)[\s!.?-]*$/.test(trimmed)
  )
  const isPositiveCanvasFeedback = trimmed.length <= 120
    && hasCanvasTarget
    && /\b(nice|good|great|beautiful|lovely|excellent|solid|pretty good|looks good|love it|like it|well done)\b/.test(relaxed)
    && !/\b(can you|could you|would you|please|make|create|add|draw|insert|place|put|move|shift|center|centre|align|distribute|arrange|organize|organise|tidy|clean up|resize|delete|remove|connect|style|color|colour|update|change|turn|convert|transform|visualize|visualise|diagram|map|replace|rebuild|recreate|swap|fix|try again|redo|re-do|rerun|edit|rewrite|re-write|revise|reword|rephrase|modify|shorten|lengthen|expand|condense|trim|tighten|polish|reformat|format|proofread|capitalize|capitalise|bold|italicize|italicise|correct)\b/.test(relaxed)
  // Approval of a prior proposal that carries a short trailing rationale —
  // e.g. "yes - worth fixing", "yeah, fix those", "ok let's clean it up".
  // Without this, such replies fall through to 'uncertain', which strips
  // mutation tools and traps Em narrating an action it cannot perform.
  // Bare "please" alone is handled by isShortAffirmation. Imperative
  // "please integrate/delete/…" must NOT count as affirming a prior proposal
  // (A6-348 — guest "please integrate… onto the schedule" was misrouted).
  const startsWithAffirmation = /^(yes|yeah|yep|yup|sure|ok|okay|absolutely|definitely|go ahead|go for it|sounds good|do it|let'?s do it|let'?s go)\b/.test(trimmed)
  const hasNegationOrPivot = /\b(no|not|don't|do not|dont|stop|wait|hold on|hold off|actually no|never mind|nevermind|instead|rather)\b/.test(relaxed)
  const isAffirmativeDirective = startsWithAffirmation
    && !hasNegationOrPivot
    && !trimmed.includes('?')
    && trimmed.length <= 80
    // Explicit action+target ("go ahead and add them as notes") is a real
    // mutation request — let it flow to the forced-tool path, not confirmation.
    && !(hasCanvasAction && hasCanvasTarget)
  const isForwardConfirmation = /\b(go ahead and|yes please|ok go ahead|sounds good)\b/.test(relaxed)
    && (hasCanvasAction || hasCanvasTarget)
  const isIdeationHowTo = isIdeationConversation
    && /\bhow\b/.test(relaxed)
    && !/\b(please|go ahead and|add |create |delete |remove |move |replace |turn this into)\b/.test(relaxed)
  // Strong ideation phrasings ("talk me through", "think through", …) should stay
  // informational even when the message also trips a canvas-action token like "layout"
  // — without this, "talk me through this layout, no board changes" misclassifies as
  // mutation because hasCanvasAction is true and the ideation override above is gated
  // on !hasCanvasAction. See A6-202 Bug 5 (CONFUSED_NO_TOOL_FALLBACK on probe 09c).
  const isStrongIdeation = /\b(talk me through|talk through|think through|thinking through|help me think|brainstorm)\b/.test(relaxed)

  if (isShortAffirmation || isDoThatConfirmation || isRefinementFollowUp || isAffirmativeDirective) return 'confirmation'

  if (hasToolChoiceTopic && hasToolChoiceQuestion && !explicitlyRequestsRedoWithTool) {
    return 'meta_tool_choice'
  }

  if (isForwardConfirmation) return 'mutation'
  if ((isRetryOrRepairRequest || isFixRequest) && hasCanvasTarget && !isForwardConfirmation) return 'repair'
  if (isPositiveCanvasFeedback) return 'informational'
  if (isIdeationHowTo || (isIdeationConversation && (!hasCanvasAction || isStrongIdeation))) return 'informational'
  if (asksPastPlacement) return 'informational'
  if (hasCanvasAction && hasCanvasTarget) {
    if (isHypotheticalCanvasQuestion || isPureQuestion) return 'informational'
    return 'mutation'
  }
  // Selection-aware safety layer: when the user has shapes selected and their
  // message carries a content-edit verb (with or without an explicit target
  // noun), treat it as a mutation of the selection — e.g. a selected text shape
  // with "shorten this" / "rewrite it" / "just edit the text". This closes the
  // regression where a real edit request was misread as informational and had
  // its mutation tools stripped. Hypotheticals and past-placement questions are
  // already handled above.
  if (selectionCount > 0 && hasDeictic && (hasContentEditVerb || hasCanvasAction) && !isHypotheticalCanvasQuestion && !isPureQuestion) {
    return 'mutation'
  }
  if (isInformationRequest || hasToolChoiceTopic) return 'informational'
  // Chat-first by default: new phrasing should feel like normal Em unless it
  // clearly asks for a canvas change.
  return 'informational'
}

function noMutationIntentInstruction(intent) {
  if (intent === 'meta_tool_choice') {
    return [
      'System intent boundary: the user is asking about tool choice or process, not asking you to change the canvas.',
      'Answer conversationally. Do not create, delete, move, navigate, load canvas skills, or promise to place anything on the board.',
      'If a canvas artifact would be useful, ask for explicit confirmation first.',
    ].join('\n')
  }
  if (intent === 'informational') {
    return [
      'System intent hint: this reads like thinking, discussing, synthesizing, or inspecting rather than a canvas-change request.',
      'Default to answering in chat. You may use non-mutating observation if needed.',
      'If they ask what you think, call the work thin, or ask now-what / suggestions, do not only agree — bring 2–3 material next moves in this reply.',
      'If the user message clearly matches a markdown skill in the Skills directory, call load_skill for that skill_id before coaching or answering from training data.',
      'This is a hint, not a rule — if the user clearly asked for a canvas change, make it. If a board artifact would merely be nice to have, ask a short confirmation question before acting.',
    ].join('\n')
  }
  if (intent === 'uncertain') {
    return [
      'System intent hint: the user intent is ambiguous.',
      'Prefer answering in chat or asking a concise clarification question, such as whether to keep discussing or turn the idea into board artifacts.',
    ].join('\n')
  }
  return null
}

function confirmationIntentInstruction() {
  return [
    'System intent boundary: the user is confirming a prior canvas proposal.',
    'Proceed with the agreed canvas change using tools when recent conversation makes the target clear.',
    'If no clear canvas target exists, ask one brief clarification instead of guessing.',
  ].join('\n')
}

/**
 * Resolve the initiative mode for a turn. Single decision point — the loop
 * consumes this and nothing else.
 *
 * @param {{ userText?: string, selectionCount?: number, lean?: boolean }} params
 * @returns {{
 *   mode: 'clarify_only'|'hold_canvas'|'meta'|'confirm'|'act'|'open',
 *   canvasIntent: string,
 *   allowCanvasMutationTools: boolean,
 *   hardNoMutationTools: boolean,
 *   instruction: string|null,
 * }}
 */
function leanHoldCanvasInstruction() {
  return [
    'System initiative boundary: the user asked to keep the canvas as-is.',
    'Answer in chat. Do not create, delete, move, or navigate.',
  ].join('\n')
}

export function resolveInitiative({ userText = '', selectionCount = 0, lean = false } = {}) {
  if (lean) {
    if (isClarificationOnlyCap(userText)) {
      return {
        mode: 'clarify_only',
        canvasIntent: 'unclassified',
        allowCanvasMutationTools: false,
        hardNoMutationTools: true,
        instruction: clarificationOnlyCapInstruction(),
      }
    }
    if (isConversationalLock(userText)) {
      return {
        mode: 'hold_canvas',
        canvasIntent: 'unclassified',
        allowCanvasMutationTools: false,
        hardNoMutationTools: true,
        instruction: leanHoldCanvasInstruction(),
      }
    }
    return {
      mode: 'open',
      canvasIntent: 'unclassified',
      allowCanvasMutationTools: true,
      hardNoMutationTools: false,
      instruction: null,
    }
  }

  const canvasIntent = classifyCanvasIntent(userText, { selectionCount })
  const allowCanvasMutationTools =
    canvasIntent === 'mutation' || canvasIntent === 'repair' || canvasIntent === 'confirmation'

  // 1. Explicit initiative cap — highest precision, hard gate.
  if (isClarificationOnlyCap(userText)) {
    return {
      mode: 'clarify_only',
      canvasIntent,
      allowCanvasMutationTools: false,
      hardNoMutationTools: true,
      instruction: clarificationOnlyCapInstruction(),
    }
  }

  // 2. Explicit canvas lock — user said keep the board as-is. Hard gate.
  if (isConversationalLock(userText)) {
    return {
      mode: 'hold_canvas',
      canvasIntent,
      allowCanvasMutationTools: false,
      hardNoMutationTools: true,
      instruction: noMutationIntentInstruction('informational'),
    }
  }

  // 3. Meta question about tools/process — near-explicit (names internal
  //    tooling), hard gate so Em answers instead of re-running the tool.
  if (canvasIntent === 'meta_tool_choice') {
    return {
      mode: 'meta',
      canvasIntent,
      allowCanvasMutationTools: false,
      hardNoMutationTools: true,
      instruction: noMutationIntentInstruction('meta_tool_choice'),
    }
  }

  // 4–6. Classifier hints — steer via instruction only, never remove tools.
  if (canvasIntent === 'confirmation') {
    return {
      mode: 'confirm',
      canvasIntent,
      allowCanvasMutationTools,
      hardNoMutationTools: false,
      instruction: confirmationIntentInstruction(),
    }
  }
  if (allowCanvasMutationTools) {
    return {
      mode: 'act',
      canvasIntent,
      allowCanvasMutationTools,
      hardNoMutationTools: false,
      instruction: null,
    }
  }
  return {
    mode: 'open',
    canvasIntent,
    allowCanvasMutationTools,
    hardNoMutationTools: false,
    instruction: noMutationIntentInstruction(canvasIntent),
  }
}

/** Past-tense mutation verbs shared by retry + honesty detectors. */
const COMPLETED_MUTATION_VERBS =
  'added|created|placed|moved|updated|edited|deleted|removed|connected|arranged|organized|organised|built|drawn|drew|made|laid|resized|aligned|shifted|enlarged|scaled|widened|neatened|tidied|converted|restored|recalled|recreated|rewrote|brought|integrated|merged|populated'

// Exclude subjunctive / conditional phrasing ("if I moved…") from completion claims.
const NON_HYPOTHETICAL_BEFORE_I =
  '(?<!what if )(?<!even if )(?<!if )(?<!had )(?<!unless )(?<!until )(?<!whether )(?<!suppose )(?<!imagine )(?<!when )(?<!while )'

const COMPLETED_MUTATION_I_VERB_RE = new RegExp(
  `${NON_HYPOTHETICAL_BEFORE_I}\\b(i've|i have|i)\\s+(just\\s+)?(${COMPLETED_MUTATION_VERBS})\\b`
)

const COMPLETED_BOARD_STATE_RE =
  /\b(the|your|this)\s+(board|canvas|layout|image|note|notes|shape|shapes|mind[- ]?map|document|doc|paper)\s+(is|are|has been|have been)\s+(now\s+)?(updated|moved|resized|aligned|fixed|finished|ready|clean|tidy|organized|organised|larger|bigger|smaller|neat|neater|converted|restored)\b/

// "Your note is right" means the user's idea is correct far more often than
// it means a completed move. Require explicit positional grammar for left/right.
const COMPLETED_POSITION_STATE_RE =
  /\b(the|your|this)\s+(board|canvas|layout|image|note|notes|shape|shapes|mind[- ]?map|document|doc|paper)\s+(is|are|has been|have been)\s+now\s+(on|to)\s+the\s+(left|right)\b/

/** Em-soul short confirmations: "Done — moved it left." */
const COMPLETED_DONE_MUTATION_RE = new RegExp(
  `^\\s*(done|all set|all done|finished)\\b[\\s\\S]{0,80}\\b(${COMPLETED_MUTATION_VERBS}|left|right|larger|bigger|smaller)\\b`,
  'i'
)

/**
 * Remove short quoted examples before interpreting Em's prose as a claim
 * about work it performed. Explanations often include illustrative UI copy
 * such as “I inferred this because the notes are aligned.” That is evidence
 * for a product recommendation, not a claim that Em aligned the live board.
 */
function withoutQuotedExamples(content) {
  return String(content)
    .replace(/[“"][^”"\n]{0,500}[”"]/g, ' ')
}

/**
 * Asserts an artifact is currently on the board without grounding evidence.
 * Distinct from mutation-completion claims ("Done — moved…"): presence language
 * like "still there" / "confirmed on the board" invents inventory from chat or
 * Session Briefing (A6-289).
 */
const PRESENCE_CLAIM_RE = new RegExp(
  [
    '\\b(still|right)\\s+there\\b',
    '\\bconfirmed\\s+on\\s+the\\s+board\\b',
    '\\b(it|that|the\\s+(doc(?:ument)?|paper|note|image|mind[- ]?map))\\s+is\\s+(still\\s+)?(on\\s+the\\s+(board|canvas)|right\\s+(here|next|beside|off))\\b',
    '\\b(your|the)\\s+(doc(?:ument)?|paper|note|image)\\s+(is|was)\\s+(still\\s+)?(there|here|on\\s+the\\s+(board|canvas)|just\\s+off)\\b',
    '\\b(brought|restored|recalled)\\s+(it|that|the\\s+(doc(?:ument)?|paper|note))\\s+back\\b',
    '\\b(document|note|image|mindnode|sticky)-[A-Za-z0-9_-]{4,}\\b[^\\n.]{0,40}\\b(on\\s+the\\s+(board|canvas)|confirmed|still\\s+there)\\b',
    '\\b(on\\s+the\\s+(board|canvas)|confirmed|still\\s+there)\\b[^\\n.]{0,40}\\b(document|note|image|mindnode|sticky)-[A-Za-z0-9_-]{4,}\\b',
  ].join('|'),
  'i'
)

/**
 * Claims the user's canvas request is already satisfied without a mutation
 * this turn ("already integrated", "it's all there"). Distinct from inventory
 * presence (A6-289): this dismisses an integrate/update ask (A6-348).
 */
const ALREADY_SATISFIED_CLAIM_RE = new RegExp(
  [
    '\\balready\\s+(integrated|merged|populated|added|on\\s+the\\s+(board|canvas|schedule|itinerary|document|doc|paper)|there(\\s+in|\\s+under)?)\\b',
    '\\ball\\s+of\\s+that\\s+(detail|info|information|content)\\s+is\\s+already\\b',
    '\\bit(\'| i)?s\\s+all\\s+there\\b',
    '\\beverything\\s+is\\s+already\\s+(there|on|in|integrated)\\b',
  ].join('|'),
  'i'
)

/**
 * Does the model's reply claim or promise canvas work it did not perform?
 *
 * This — the model's own words, not the keyword classifier — is what arms the
 * loop's corrective retry (forced tool choice). A conversational answer to a
 * message the classifier misread as a mutation request is accepted as-is; a
 * reply that says "I'll add them now" / "I've moved the notes" while calling
 * no tools is a phantom action and gets the corrective round.
 */
// Talk and memory idioms that read like forward promises but are not board
// work: "let me think / be honest / ask", "I'll make sure to remember",
// "I'll make a note of your role", "I'll keep that in mind". Only the idiom
// itself is removed, so a board promise later in the same sentence still
// counts ("let me think about it and I'll add a note").
const TALK_IDIOM_RE = new RegExp(
  [
    "\\blet me (?:think|be (?:honest|clear|direct)|say|ask|reflect|explain|share|clarify|summari[sz]e|suggest|offer|push back|play (?:it )?back|put it)\\b",
    "\\b(?:i'll|i will|i'm going to|i am going to)\\s+(?:make sure|make a (?:mental )?note of|keep|remember|bear)\\b",
  ].join('|'),
  'g'
)

export function indicatesUnfulfilledCanvasIntent(content, { boardRequested = true } = {}) {
  if (!content || !String(content).trim()) return true // empty reply to an action request = stall
  const relaxed = relaxContractions(withoutQuotedExamples(content))
  // When the user did not ask for a board change, conversational idioms are
  // not promises. On a board request they still count as a stall.
  const forward = boardRequested ? relaxed : relaxed.replace(TALK_IDIOM_RE, ' ')
  if (/\bi\s+(?:made|applied)\s+no\s+(?:canvas\s+)?changes?\b/.test(relaxed)) return false
  // Past-tense claims of work that never happened
  if (COMPLETED_MUTATION_I_VERB_RE.test(relaxed)) return true
  if (COMPLETED_BOARD_STATE_RE.test(relaxed)) return true
  if (COMPLETED_POSITION_STATE_RE.test(relaxed)) return true
  if (COMPLETED_DONE_MUTATION_RE.test(relaxed)) return true
  if (/^\s*(done|all set|all done|finished)\b/.test(relaxed)) return true
  // Forward promises that end the turn without acting ("let me know" excluded —
  // that hands the turn to the user, which is a legitimate ending)
  if (/\blet me (?!know\b)/.test(forward)) return true
  if (/\b(i'll|i will|i'm going to|i am going to)\s+(go ahead|start|begin|now\b|add|create|place|put|move|update|edit|delete|remove|connect|arrange|organize|organise|build|draw|make|lay|do that|do this|get (that|this|it)|take care|handle|look|check|inspect|scan)\b/.test(forward)) return true
  if (/\b(one moment|one sec\b|hang on|working on it|give me a (moment|sec|second))\b/.test(relaxed)) return true
  return false
}

/**
 * High-precision completion claim used by the final honesty guard. Unlike
 * indicatesUnfulfilledCanvasIntent, this excludes forward plans and empty text.
 */
export function claimsCompletedCanvasMutation(content) {
  if (!content || !String(content).trim()) return false
  const relaxed = relaxContractions(withoutQuotedExamples(content))
  if (/\bi\s+(?:made|applied)\s+no\s+(?:canvas\s+)?changes?\b/.test(relaxed)) return false
  if (COMPLETED_MUTATION_I_VERB_RE.test(relaxed)) return true
  if (COMPLETED_BOARD_STATE_RE.test(relaxed)) return true
  if (COMPLETED_POSITION_STATE_RE.test(relaxed)) return true
  if (COMPLETED_DONE_MUTATION_RE.test(relaxed)) return true
  return false
}

/**
 * Does the reply assert an artifact is present on the live board?
 * Used when no observe/mutation grounded that claim in the same turn (A6-289).
 */
export function claimsCanvasArtifactPresence(content) {
  if (!content || !String(content).trim()) return false
  const relaxed = relaxContractions(content)
  return PRESENCE_CLAIM_RE.test(relaxed)
}

/**
 * Does the reply claim the user's integrate/update request is already done?
 * Used when no mutation ran this turn (A6-348).
 */
export function claimsCanvasRequestAlreadySatisfied(content) {
  if (!content || !String(content).trim()) return false
  const relaxed = relaxContractions(content)
  return ALREADY_SATISFIED_CLAIM_RE.test(relaxed)
}
