/**
 * A6 Editorial House Image Registers & Prompt Enrichment
 *
 * Supplies Monocle-grade default creative direction for bare / unstyled image
 * generation prompts tuned for GPT Image (openai/gpt-5.4-image-2) and Gemini,
 * while strictly honoring override precedence: any explicit custom style,
 * medium, era, or already art-directed prompt passes through untouched.
 */

export const A6_IMAGE_DEFAULTS = Object.freeze({
  image:
    'Quiet editorial visual with calm magazine-grade craft. '
    + 'Single unambiguous focal subject with generous negative space, crisp natural daylight, '
    + 'honest tactile materials, and a restrained natural palette. '
    + 'Deliberate, unhurried framing with no stock-photo gloss or AI HDR sheen.',

  photo:
    'Monocle-grade editorial documentary photograph, 35mm Leica or medium-format look. '
    + 'Natural available daylight with moderate depth of field keeping architectural and environmental context '
    + 'crisp and legible (never portrait-mode background blur). '
    + 'Candid unposed presence, true-to-life filmic colour with subtle grain, and honest tactile textures '
    + '(timber, stone, linen, ceramic). Zero HDR, zero teal-and-orange grade, zero plastic skin.',

  photoIllustration:
    'Conceptual editorial photo-illustration in the craft of Monocle, NYT Magazine, and The Economist. '
    + 'Crisp daylight photography of real physical objects or cleanly cut-out subjects composed on matte warm paper '
    + '(#FDFCFB or #F5F3F0) in warm stone and deep ink neutrals with one sharp editorial Brick (#B4361C) accent '
    + '(never a busy multi-colour rainbow; any secondary muted print tone only when the subject calls for it), '
    + 'paired with restrained graphic intervention — clean paper-cut geometry, hairline ink annotations, or clever physical prop staging. '
    + 'Generous breathing room; zero surreal Photoshop chaos, glowing neon, or 3D overlays.',

  illustration:
    'Matte editorial magazine illustration on warm off-white paper (#FDFCFB). '
    + 'Confident ink contours or clean flat-cutout shapes in matte gouache and flat wash, '
    + 'anchored in warm stone and deep ink neutrals with one sharp editorial Brick (#B4361C) accent '
    + '(never a busy multi-colour rainbow; extra muted print tones stay strictly optional/secondary). '
    + 'Quiet wit and generous margin; zero glossy gradients or corporate clip-art.',
})

// Explicit styles, mediums, eras, movements, and aesthetic directives that
// always override A6 house defaults.
const CUSTOM_STYLE_PATTERNS = [
  // Comics, animation, character styles
  /\b(?:manga|anime|comic(?:\s+book)?|graphic\s+novel|webtoon|chibi|screentone|cel[\s-]shaded)\b/i,
  /\b(?:pixar|ghibli|disney|moebius|cartoon|caricature|kawaii|die[\s-]cut|sticker|emoji\s+style)\b/i,

  // Painting, printmaking, drawing & tactile craft mediums
  /\b(?:watercolou?r|oil\s+painting|acrylic\s+painting|impasto|gouache|tempera|fresco)\b/i,
  /\b(?:sumi[\s-]?e|ink\s+(?:wash|drawing|sketch|illustration|linework)|india\s+ink)\b/i,
  /\b(?:woodcut|linocut|risograph|screen[\s-]?print|lithograph|etching|engraving|ukiyo[\s-]?e)\b/i,
  /\b(?:charcoal|pastel|pencil\s+sketch|graphite|crayon|chalk|sketch(?:ed|ing)?|line\s+art|line\s+drawing|doodle)\b/i,
  /\b(?:stained\s+glass|mosaic|embroidery|claymation|stop[\s-]motion|origami|papercraft)\b/i,

  // Digital, 3D, vector, graphic genres
  /\b(?:pixel\s+art|3d|3-d|cgi|low[\s-]poly|isometric|voxel|ray[\s-]?traced|blender|octane\s+render|unreal\s+engine)\b/i,
  /\b(?:render(?:ed|ing)?|digital\s+art|vector(?:\s+(?:art|graphic|illustration))?|flat\s+design|painterly)\b/i,
  /\b(?:cyberpunk|steampunk|solarpunk|vaporwave|synthwave|retrowave|neon|psychedelic)\b/i,
  /(?<!pinot\s)\bnoir\b/i,

  // Art movements, eras & photographic styles
  /\b(?:baroque|renaissance|gothic|impressionis[mt]|expressionis[mt]|surreal(?:is[mt])?|cubis[mt]|pop\s+art|art\s+deco|art\s+nouveau|bauhaus|brutalist)\b/i,
  /\b(?:vintage|retro|19[2-9]0s|[5-9]0s|mid[\s-]?century)\b/i,
  /\b(?:cinematic|35mm|16mm|medium[\s-]format|polaroid|instax|kodachrome|portra|velvia|daguerreotype|cyanotype|tintype|fisheye|tilt[\s-]shift)\b/i,
  /\b(?:macro|botanical|scientific\s+illustration|technical\s+drawing|blueprint|nadir\s+aerial)\b/i,
  /\b(?:monochrome|black[\s-]+and[\s-]+white|b&w|sepia|hdr|bokeh|film\s+(?:grain|still)|movie\s+still|chiaroscuro)\b/i,
  /\b(?:photorealistic|hyperrealistic)\b/i,

  // Explicit style/direction declarations and house references
  /\b(?:in\s+the\s+style\s+of|styled\s+(?:like|as)|inspired\s+by|evocative\s+of|aesthetic|style|monocle)\b/i,
]

// Craft cues indicating a prompt is already art-directed (e.g. written by Em
// using the skill) and should not receive appended house boilerplate.
const ART_DIRECTION_PATTERNS = [
  /\b(?:natural\s+(?:available\s+)?daylight|available\s+light|directional\s+light|window\s+light|golden\s+hour|studio\s+lighting|overhead\s+light|soft\s+side[\s-]light)\b/i,
  /\b(?:colou?r\s+palette|palette\s*:|muted\s+(?:natural|earthy|editorial)\s+(?:palette|tones?)|restrained\s+(?:natural\s+)?palette)\b/i,
  /\b(?:depth\s+of\s+field|wide\s+establishing\s+shot|extreme\s+close[\s-]up|medium\s+shot|low\s+angle|rule\s+of\s+thirds|off[\s-]cent(?:re|er)|generous\s+negative\s+space|negative\s+space)\b/i,
  /\b(?:matte\s+(?:warm\s+)?paper|cut[\s-]out\s+shapes?|flat[\s-]cutout|paper[\s-]cut|hairline\s+ink|subtle\s+grain|filmic\s+colou?r|leica)\b/i,
  /\b(?:mood\s*:|composition\s*:|lighting\s*:|camera\s*:)\b/i,
]

// Ordered from most specific to most general.
const REGISTER_PATTERNS = [
  ['photoIllustration', /\b(?:photo[\s-]+illustrations?|editorial\s+collages?|photo[\s-]+collages?|magazine\s+collages?)\b/i],
  ['photo', /\b(?:photographs?|photography|photos?)\b/i],
  ['illustration', /\billustrations?\b/i],
]

function hasCustomStyle(lower) {
  return CUSTOM_STYLE_PATTERNS.some((pattern) => pattern.test(lower))
}

function hasRichArtDirection(lower) {
  const cueCount = ART_DIRECTION_PATTERNS.filter((pattern) => pattern.test(lower)).length
  if (cueCount >= 2) return true
  return /\beditorial\b/i.test(lower) && cueCount >= 1
}

/**
 * Detect which A6 house default register applies to a prompt.
 *
 * Returns:
 *   - 'photoIllustration' | 'photo' | 'illustration' | 'image' when a house default applies
 *   - null when the prompt is empty, specifies a custom style, or already carries rich art direction
 *
 * @param {string} prompt
 * @returns {'photoIllustration' | 'photo' | 'illustration' | 'image' | null}
 */
export function detectImageRegister(prompt) {
  const trimmed = typeof prompt === 'string' ? prompt.trim() : ''
  if (!trimmed) return null

  const lower = trimmed.toLowerCase()
  if (hasCustomStyle(lower) || hasRichArtDirection(lower)) return null

  for (const [register, pattern] of REGISTER_PATTERNS) {
    if (pattern.test(lower)) return register
  }
  return 'image'
}

/**
 * Enrich an unstyled image prompt with its matching A6 house default register.
 * Returns the original prompt untouched when custom style or art direction is present.
 *
 * @param {string} prompt
 * @returns {string}
 */
export function enrichImagePrompt(prompt) {
  if (typeof prompt !== 'string') return ''
  const trimmed = prompt.trim()
  if (!trimmed) return prompt

  const register = detectImageRegister(trimmed)
  if (!register) return prompt

  const separator = /[.!?]$/.test(trimmed) ? ' ' : '. '
  return `${trimmed}${separator}${A6_IMAGE_DEFAULTS[register]}`
}
