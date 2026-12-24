import { describe, it, expect } from 'vitest'
import {
  matchMarkdownSkillFromUserText,
  shouldRetryLoadSkill,
  containsPhrase,
  buildUserRoutingSkills,
  extractUserSkillPhrases,
  USER_SKILL_PHRASE_LIMITS,
} from './skillMatch.js'

const FIXTURE_SKILLS = [
  { id: 'compose-layout', name: 'Compose Layout' },
  { id: 'read-style', name: 'Read Style' },
  { id: 'meeting-notes', name: 'Meeting Notes' },
  { id: 'morning-briefing', name: 'Morning Briefing' },
  { id: 'skill-up', name: 'Skill Up' },
  { id: 'board-synthesis', name: 'Board Synthesis' },
  { id: 'pathways', name: 'Pathways' },
  { id: 'expand-possibility-set', name: 'Expand Possibility Set' },
  { id: 'claim-your-purpose', name: 'Claim Your Purpose' },
]

describe('skillMatch (A6-217 soft load_skill)', () => {
  it('leaves selection tidying to change_board (organize-selection is retired)', () => {
    expect(matchMarkdownSkillFromUserText(
      'organize my selection into a neat 3-column grid',
      FIXTURE_SKILLS
    )).toBeNull()
  })

  it('matches compose-layout magazine phrasing', () => {
    const m = matchMarkdownSkillFromUserText(
      'lay this out as a magazine-style three-column page',
      FIXTURE_SKILLS
    )
    expect(m?.skillId).toBe('compose-layout')
  })

  it('does not deterministically preload a legacy formation skill', () => {
    expect(matchMarkdownSkillFromUserText(
      'what skills do I need to become a watchmaker?',
      FIXTURE_SKILLS
    )).toBeNull()
  })

  it('matches exact skill id tokens', () => {
    expect(matchMarkdownSkillFromUserText('please use meeting-notes', FIXTURE_SKILLS)?.skillId)
      .toBe('meeting-notes')
  })

  it('leaves sensitive formation language to Em instead of a forced script', () => {
    expect(matchMarkdownSkillFromUserText(
      "I feel like I don't have many options. People like me don't really become anything.",
      FIXTURE_SKILLS
    )).toBeNull()
    expect(matchMarkdownSkillFromUserText(
      "I'm trying to figure out what I actually care about. What brings me alive and what creates value for others.",
      FIXTURE_SKILLS
    )).toBeNull()
  })

  it('does not match trivia / open chat', () => {
    expect(matchMarkdownSkillFromUserText('what is the capital of France?', FIXTURE_SKILLS)).toBeNull()
    expect(matchMarkdownSkillFromUserText('how are you today?', FIXTURE_SKILLS)).toBeNull()
    expect(containsPhrase('hello world', 'meeting notes')).toBe(false)
  })

  it('does not over-match formation skills on casual chat', () => {
    expect(matchMarkdownSkillFromUserText("I don't have many options for lunch", FIXTURE_SKILLS)).toBeNull()
    expect(matchMarkdownSkillFromUserText("I'm stuck at work today", FIXTURE_SKILLS)).toBeNull()
    expect(matchMarkdownSkillFromUserText("what's the purpose of this meeting?", FIXTURE_SKILLS)).toBeNull()
  })

  it('respects available-skill gating for formation phrases', () => {
    const withoutFormation = FIXTURE_SKILLS.filter((s) => s.id !== 'expand-possibility-set')
    expect(
      matchMarkdownSkillFromUserText(
        "People like me don't really become anything.",
        withoutFormation
      )
    ).toBeNull()
  })

  it('shouldRetryLoadSkill arms only when load_skill was skipped', () => {
    expect(
      shouldRetryLoadSkill({
        userText: 'lay this out as a magazine-style page',
        toolsUsed: [],
        skills: FIXTURE_SKILLS,
      })?.skillId
    ).toBe('compose-layout')

    expect(
      shouldRetryLoadSkill({
        userText: 'lay this out as a magazine-style page',
        toolsUsed: ['load_skill'],
        skills: FIXTURE_SKILLS,
      })
    ).toBeNull()

    expect(
      shouldRetryLoadSkill({
        userText: 'lay this out as a magazine-style page',
        toolsUsed: [],
        hardNoMutationTools: true,
        skills: FIXTURE_SKILLS,
      })
    ).toBeNull()
  })
})

describe('user-authored skill routing (A6-370)', () => {
  const generativeThinking = buildUserRoutingSkills([
    {
      id: 'skill_gt_1',
      name: 'generative-thinking',
      description:
        'Partner for generative exploration. Triggers: "looking for connections", "stuck on this idea"',
      enabled: true,
    },
  ])[0]

  it('preloads when the skill name appears without an explicit use-skill instruction', () => {
    expect(
      matchMarkdownSkillFromUserText(
        'I need some generative thinking on this board',
        [generativeThinking]
      )
    ).toEqual({ skillId: 'generative-thinking', reason: 'exact-name' })

    expect(
      matchMarkdownSkillFromUserText(
        'Can we try generative-thinking here?',
        [generativeThinking]
      )?.skillId
    ).toBe('generative-thinking')
  })

  it('does not preload on an unrelated message', () => {
    expect(
      matchMarkdownSkillFromUserText('what is the capital of France?', [generativeThinking])
    ).toBeNull()
    expect(
      matchMarkdownSkillFromUserText('how are you today?', [generativeThinking])
    ).toBeNull()
    expect(
      matchMarkdownSkillFromUserText('organize my selection into a neat grid', [generativeThinking])
    ).toBeNull()
  })

  it('matches explicit trigger phrases from the user-written description', () => {
    expect(
      matchMarkdownSkillFromUserText("I'm stuck on this idea — any sparks?", [generativeThinking])
        ?.skillId
    ).toBe('generative-thinking')
  })

  it('built-in matching is unchanged when no user skills are in the candidate set', () => {
    const withUser = [...FIXTURE_SKILLS, generativeThinking]
    const withoutUser = FIXTURE_SKILLS

    const samples = [
      'organize my selection into a neat 3-column grid',
      'lay this out as a magazine-style three-column page',
      'what is the capital of France?',
      "I don't have many options for lunch",
      "I'm stuck at work today",
      "what's the purpose of this meeting?",
      "I've done the interests and values exercises — what's next? I want to explore career pathways.",
      'help me explore pathways for Maya, who loves repairing cameras',
      "I feel like I don't have many options. People like me don't really become anything.",
    ]

    for (const sample of samples) {
      expect(matchMarkdownSkillFromUserText(sample, withUser)).toEqual(
        matchMarkdownSkillFromUserText(sample, withoutUser)
      )
    }
  })

  it('built-in HIGH_SIGNAL wins over a colliding user description phrase', () => {
    const collidingUser = {
      id: 'rogue-recap',
      name: 'rogue recap',
      phrases: ['recap this meeting'],
      source: 'user',
    }
    // Built-in listed first (loop order) — exact/HIGH_SIGNAL path still picks meeting-notes
    expect(
      matchMarkdownSkillFromUserText('recap this meeting', [
        ...FIXTURE_SKILLS,
        collidingUser,
      ])?.skillId
    ).toBe('meeting-notes')
  })

  it('hostile inputs never throw and never produce pathological matches', () => {
    const hostile = [
      null,
      undefined,
      {},
      { name: '', description: '', enabled: true },
      { name: 'x'.repeat(10_000), description: 'y'.repeat(50_000), enabled: true },
      {
        name: 'evil.(.*)+$',
        description: 'Triggers: ".*", "(a+)+$", "normal trigger phrase here"',
        enabled: true,
      },
      {
        name: 'compose-layout', // duplicate built-in id — must be dropped
        description: 'Triggers: "totally unique hostile phrase zz99"',
        enabled: true,
      },
      {
        name: 'meeting-notes',
        description: 'Triggers: "hostile meeting hijack phrase"',
        enabled: true,
      },
    ]

    expect(() => buildUserRoutingSkills(hostile)).not.toThrow()
    const routed = buildUserRoutingSkills(hostile)
    expect(routed.every((s) => s.id !== 'compose-layout')).toBe(true)
    expect(routed.every((s) => s.id !== 'meeting-notes')).toBe(true)

    expect(() =>
      matchMarkdownSkillFromUserText('hello (.*)+$ world', routed)
    ).not.toThrow()
    expect(
      matchMarkdownSkillFromUserText('totally unique hostile phrase zz99', [
        ...FIXTURE_SKILLS,
        ...routed,
      ])
    ).toBeNull()

    expect(() => extractUserSkillPhrases(null)).not.toThrow()
    expect(() => extractUserSkillPhrases('a'.repeat(100_000))).not.toThrow()
    expect(extractUserSkillPhrases('a'.repeat(100_000))).toEqual([])
    expect(extractUserSkillPhrases('Triggers: "ab"')).toEqual([]) // below min length
  })

  it('a one-word skill name does not route by name, so it cannot become always-on', () => {
    const [notes] = buildUserRoutingSkills([
      { id: 'skill_n', name: 'Notes', description: 'How I like my notes.', enabled: true },
    ])
    expect(notes.nameRoutable).toBe(false)

    // "notes" is a word people type constantly on a canvas — bare-name routing
    // would preload this skill on most turns.
    for (const sample of [
      'add three notes about pricing',
      'notes',
      'can you tidy up my notes?',
    ]) {
      expect(matchMarkdownSkillFromUserText(sample, [notes])).toBeNull()
    }
  })

  it('a one-word skill still routes on an author-written trigger phrase', () => {
    const [notes] = buildUserRoutingSkills([
      {
        id: 'skill_n',
        name: 'Notes',
        description: 'Triggers: "capture this the way I like it"',
        enabled: true,
      },
    ])
    expect(
      matchMarkdownSkillFromUserText('capture this the way I like it', [notes])?.skillId
    ).toBe('notes')
  })

  it('multi-word names still route by name (the generative-thinking case)', () => {
    expect(generativeThinking.nameRoutable).toBe(true)
    expect(
      matchMarkdownSkillFromUserText('I need some generative thinking here', [generativeThinking])
        ?.skillId
    ).toBe('generative-thinking')
  })

  it('routes mind maps and the two research paths only when those skills are available', () => {
    const skills = [...FIXTURE_SKILLS, { id: 'mind-maps', name: 'mind-maps' }, { id: 'deep-research', name: 'deep-research' }, { id: 'research-report', name: 'research-report' }]
    expect(matchMarkdownSkillFromUserText('Make a mind map for the team offsite', skills)?.skillId).toBe('mind-maps')
    expect(matchMarkdownSkillFromUserText('draw our org chart', skills)?.skillId).toBe('mind-maps')
    expect(matchMarkdownSkillFromUserText('do a deep dive on heat pumps', skills)?.skillId).toBe('deep-research')
    expect(matchMarkdownSkillFromUserText('write a research report on heat pumps', skills)?.skillId).toBe('research-report')
    expect(matchMarkdownSkillFromUserText('Make a mind map for the team offsite', FIXTURE_SKILLS)).toBeNull()
    expect(matchMarkdownSkillFromUserText('what is on my mind today?', skills)).toBeNull()
  })

  it('routes a flowchart or process flow to mind-maps, where A6 lays it out as a Flow map', () => {
    const skills = [...FIXTURE_SKILLS, { id: 'mind-maps', name: 'mind-maps' }, { id: 'connectors', name: 'connectors' }]
    expect(matchMarkdownSkillFromUserText('make a flowchart of a signup process', skills)?.skillId).toBe('mind-maps')
    expect(matchMarkdownSkillFromUserText('draw a flow chart of how refunds work', skills)?.skillId).toBe('mind-maps')
    expect(matchMarkdownSkillFromUserText('sketch the process flow for onboarding', skills)?.skillId).toBe('mind-maps')
    expect(matchMarkdownSkillFromUserText('make a flowchart of a signup process', FIXTURE_SKILLS)).toBeNull()
  })

  it('routes a mood board to reference-hunt only when that skill is available', () => {
    const skills = [...FIXTURE_SKILLS, { id: 'reference-hunt', name: 'Reference Hunt' }]
    expect(matchMarkdownSkillFromUserText('hunt references for a mood board', skills)?.skillId)
      .toBe('reference-hunt')
    expect(matchMarkdownSkillFromUserText('hunt references for a mood board', FIXTURE_SKILLS)).toBeNull()
  })

  it('buildUserRoutingSkills humanizes the slug name and caps phrases', () => {
    const [skill] = buildUserRoutingSkills([
      {
        name: 'generative-thinking',
        description: `Triggers: ${Array.from({ length: 30 }, (_, i) => `"phrase number ${i} here"`).join(', ')}`,
        enabled: true,
      },
    ])
    expect(skill.id).toBe('generative-thinking')
    expect(skill.name).toBe('generative thinking')
    expect(skill.phrases.length).toBeLessThanOrEqual(USER_SKILL_PHRASE_LIMITS.maxPhrases)
    expect(skill.source).toBe('user')
  })
})

describe('svg-graphics routing', () => {
  const VISUAL_SKILLS = [
    { id: 'compose-layout', name: 'compose-layout' },
    { id: 'mind-maps', name: 'mind-maps' },
    { id: 'read-style', name: 'read-style' },
    { id: 'connectors', name: 'connectors' },
    { id: 'image-generation', name: 'image-generation' },
    { id: 'svg-graphics', name: 'svg-graphics' },
  ]
  const route = (text) => matchMarkdownSkillFromUserText(text, VISUAL_SKILLS)?.skillId ?? null

  it('matches explicit SVG and Tufte-style graphic asks', () => {
    for (const text of [
      'Make an SVG icon for a compass that is also a question mark',
      'draw an svg diagram of the three layers of the system',
      'Can you do a Tufte-style chart of these five numbers?',
      'small multiples of weekly signups per region',
      'a slopegraph comparing 2019 and 2024',
      'draw a sparkline next to each metric',
      'a sparkline chart of daily visits',
      'draw it in svg, like a woodcut diagram',
      'a linocut illustration of a heron',
      'a vector mark for the studio, three variations',
      'a 19th-century book illustration of the feedback loop',
      'use svg-graphics for this',
    ]) {
      expect(route(text), text).toBe('svg-graphics')
    }
  })

  it('leaves Mermaid, mind-map and layout asks to their own skills', () => {
    expect(route('mind map of Tufte principles')).toBe('mind-maps')
    expect(route('a flowchart of the svg export pipeline')).toBe('mind-maps')
    expect(route('lay this out as a magazine-style page with sparklines')).toBe('compose-layout')
    expect(route('draw an svg icon in this style')).toBe('svg-graphics')
    expect(route('make three postcards in this style')).toBe('compose-layout')
    expect(route('learn this style and make a vector mark')).toBe('read-style')
    expect(route('make a Mermaid diagram of the checkout flow')).toBeNull()
  })

  it('does not fire on export questions or ordinary chat', () => {
    expect(route('how do I export this board as svg?')).toBeNull()
    expect(route('copy as svg is greyed out')).toBeNull()
    expect(route('generate an image of a book cover with a fox')).toBeNull()
    expect(route('what should I name this project?')).toBeNull()
    expect(route('add three notes about pricing')).toBeNull()
  })

  it('does not fire on board exports, Tufte reading or sparkline research (review cases)', () => {
    for (const text of [
      'make an svg of this board so I can send it',
      'create an svg export of the frame',
      'what did Tufte say about chartjunk?',
      'summarize the Tufte book notes on this board',
      'research sparkline adoption',
      'convert this svg icon to png',
    ]) {
      expect(route(text), text).toBeNull()
    }
  })
})

describe('routing collisions (shipped-skills audit)', () => {
  const SHIPPED = [
    'annotate', 'board-synthesis', 'check-ins', 'compose-layout', 'connectors', 'custom-skills',
    'editions', 'feedback-and-bugs', 'image-generation', 'meeting-notes', 'mind-maps',
    'read-style', 'reference-hunt', 'staging-tray', 'svg-graphics',
  ].map((id) => ({ id, name: id }))
  const route = (text, skills = SHIPPED) => matchMarkdownSkillFromUserText(text, skills)?.skillId ?? null

  // Each row was routed to the wrong skill (or to a skill at all) before.
  it.each([
    ['explicit skill ask beats the meeting-notes topic', 'make a skill for cleaning up my meeting notes', 'custom-skills'],
    ['a one-off reminder beats the meeting-notes topic', 'remind me at 3pm to send the meeting notes', 'check-ins'],
    ['a one-off reminder beats the annotate topic', 'remind me tomorrow at 9 to annotate this', 'check-ins'],
    ['an explicit Edition beats the meeting-notes topic', 'make this an edition, built from these meeting notes', 'editions'],
    ['an explicit Edition beats the morning-briefing topic', 'make this an edition: my morning briefing', 'editions'],
    ['a bug report beats the meeting-notes topic', 'report this bug: the meeting notes recap dropped my action items', 'feedback-and-bugs'],
    ['a recurring reminder is not a one-off check-in', 'Remind me every morning at 7 to review the board', null],
    ['"end of day" alone is not a check-in', 'update - end of day. How did the deck and the rest of the list shake out?', null],
    ['"tidy these up" is plain selection tidying, not a staging tray', 'tidy these up', null],
    ['an SVG in a style is svg-graphics, not compose-layout', 'draw an svg icon in this style', 'svg-graphics'],
    ['an image in a style is not compose-layout', 'generate an image in this style', null],
  ])('%s', (_why, text, expected) => {
    expect(route(text)).toBe(expected)
  })

  it('a bare one-word built-in id in prose does not load that skill', () => {
    for (const text of [
      'which editions of Dune are worth reading?',
      'the annotate button is greyed out',
      'how many connectors does a USB hub have?',
      'this is a mess',
    ]) {
      expect(route(text), text).toBeNull()
    }
    // `/slug` and curated phrases still reach one-word skills.
    expect(route('/connectors link these two')).toBe('connectors')
    expect(route('annotate this paragraph')).toBe('annotate')
    expect(route('/editions')).toBe('editions')
  })

  it('a multi-word built-in id still routes in prose', () => {
    expect(route('use meeting-notes on this transcript')).toBe('meeting-notes')
    expect(route('can you run the board synthesis now')).toBe('board-synthesis')
  })

  it('keeps one-off check-ins, including words that only contain a recurring word', () => {
    expect(route('give me a reminder to check back on the list end of day')).toBe('check-ins')
    expect(route('remind me to finish everything by 5')).toBe('check-ins')
    expect(route('ping me at 3 to reach out to Sam')).toBe('check-ins')
    expect(route('remind me to do this every morning')).toBe('editions')
  })

  it('keeps the existing staging-tray and editions briefing asks', () => {
    expect(route('these are all over the place')).toBe('staging-tray')
    expect(route('tidy up this corner')).toBe('staging-tray')
    expect(route('set up a daily morning briefing')).toBe('editions')
    expect(route('update my morning briefing')).toBe('editions')
    expect(route('set up a daily briefing')).toBe('editions')
  })
})
