/**
 * Normalize natural progressive action language before lightweight intent scans.
 *
 * Keep past-tense forms unchanged: “I moved it by hand” describes history and
 * must not be upgraded into a new command. These replacements target ongoing or
 * proposed work such as “we should be moving it” and “making this larger”.
 */
const PROGRESSIVE_ACTION_FORMS = [
  [/\bmaking\b/gi, 'make'],
  [/\bmoving\b/gi, 'move'],
  [/\bshifting\b/gi, 'shift'],
  [/\bcent(?:er|re)ing\b/gi, 'center'],
  [/\baligning\b/gi, 'align'],
  [/\bdistributing\b/gi, 'distribute'],
  [/\barranging\b/gi, 'arrange'],
  [/\borganizing\b/gi, 'organize'],
  [/\borganising\b/gi, 'organise'],
  [/\btidying\b/gi, 'tidy'],
  [/\bneatening\b|\bneating\b/gi, 'neaten'],
  [/\bcleaning\s+up\b/gi, 'clean up'],
  [/\bresizing\b/gi, 'resize'],
  [/\badding\b/gi, 'add'],
  [/\bcreating\b/gi, 'create'],
  [/\bdrawing\b/gi, 'draw'],
  [/\binserting\b/gi, 'insert'],
  [/\bplacing\b/gi, 'place'],
  [/\bdeleting\b/gi, 'delete'],
  [/\bremoving\b/gi, 'remove'],
  [/\bconnecting\b/gi, 'connect'],
  [/\bstyling\b/gi, 'style'],
  [/\bcolou?ring\b/gi, 'color'],
  [/\bupdating\b/gi, 'update'],
  [/\bchanging\b/gi, 'change'],
  [/\breplacing\b/gi, 'replace'],
  [/\bediting\b/gi, 'edit'],
  [/\brewriting\b/gi, 'rewrite'],
  [/\brevising\b/gi, 'revise'],
  [/\brewording\b/gi, 'reword'],
  [/\bmodifying\b/gi, 'modify'],
  [/\bshortening\b/gi, 'shorten'],
  [/\blengthening\b/gi, 'lengthen'],
  [/\bexpanding\b/gi, 'expand'],
  [/\bcondensing\b/gi, 'condense'],
  [/\btrimming\b/gi, 'trim'],
  [/\btightening\b/gi, 'tighten'],
  [/\bpolishing\b/gi, 'polish'],
  [/\brenaming\b/gi, 'rename'],
]

export function normalizeCanvasActionLanguage(text) {
  let normalized = String(text || '')
  for (const [pattern, replacement] of PROGRESSIVE_ACTION_FORMS) {
    normalized = normalized.replace(pattern, replacement)
  }
  return normalized
}
