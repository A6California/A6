#!/usr/bin/env node
/**
 * Builds shared/svgKitFonts/<face>.json: glyph outlines the SVG construction
 * kit (shared/svgKit.js, lettering()) draws real letterforms from.
 *
 * Run by hand when a face is added; the output is committed. The tools are
 * not project dependencies:
 *
 *   mkdir /tmp/kit-fonts && cd /tmp/kit-fonts && npm init -y
 *   npm i opentype.js@1.3.4 fontkit@2 @fontsource/inter @fontsource/playfair-display \
 *     @fontsource/source-serif-4 @fontsource/jetbrains-mono @fontsource/poppins \
 *     @fontsource/space-grotesk @fontsource/architects-daughter
 *   node <repo>/scripts/build-svg-kit-fonts.mjs /tmp/kit-fonts/node_modules
 *
 * Every face is under the SIL Open Font License 1.1, which allows the
 * outlines to be redistributed; shared/svgKitFonts/LICENSES.md names each.
 *
 * Output per face: { face, family, weight, license, unitsPerEm, ascender,
 * descender, capHeight, xHeight, glyphs: { "A": { w, d } }, kern: { "AV": -n } }
 * in font units, y down, baseline at y = 0, path data absolute (M L Q C Z).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const modules = path.resolve(process.argv[2] || 'node_modules')
const require = createRequire(path.join(modules, 'x.js'))
const opentype = require('opentype.js') // outlines
const fontkit = require('fontkit') // kerning: it reads the class-based pair tables opentype.js skips
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'svgKitFonts')

const FACES = [
  { face: 'inter-400', pkg: '@fontsource/inter', file: 'inter-latin-400-normal.woff', family: 'Inter', weight: 400 },
  { face: 'inter-700', pkg: '@fontsource/inter', file: 'inter-latin-700-normal.woff', family: 'Inter', weight: 700 },
  { face: 'inter-900', pkg: '@fontsource/inter', file: 'inter-latin-900-normal.woff', family: 'Inter', weight: 900 },
  { face: 'playfair-700', pkg: '@fontsource/playfair-display', file: 'playfair-display-latin-700-normal.woff', family: 'Playfair Display', weight: 700 },
  { face: 'playfair-900', pkg: '@fontsource/playfair-display', file: 'playfair-display-latin-900-normal.woff', family: 'Playfair Display', weight: 900 },
  { face: 'source-serif-400', pkg: '@fontsource/source-serif-4', file: 'source-serif-4-latin-400-normal.woff', family: 'Source Serif 4', weight: 400 },
  { face: 'source-serif-700', pkg: '@fontsource/source-serif-4', file: 'source-serif-4-latin-700-normal.woff', family: 'Source Serif 4', weight: 700 },
  { face: 'poppins-500', pkg: '@fontsource/poppins', file: 'poppins-latin-500-normal.woff', family: 'Poppins', weight: 500 },
  { face: 'poppins-700', pkg: '@fontsource/poppins', file: 'poppins-latin-700-normal.woff', family: 'Poppins', weight: 700 },
  { face: 'space-grotesk-700', pkg: '@fontsource/space-grotesk', file: 'space-grotesk-latin-700-normal.woff', family: 'Space Grotesk', weight: 700 },
  { face: 'architect-hand-400', pkg: '@fontsource/architects-daughter', file: 'architects-daughter-latin-400-normal.woff', family: 'Architects Daughter', weight: 400 },
  { face: 'jetbrains-mono-500', pkg: '@fontsource/jetbrains-mono', file: 'jetbrains-mono-latin-500-normal.woff', family: 'JetBrains Mono', weight: 500 },
]

/** Printable ASCII plus the marks a title or a label reaches for. */
const CHARS = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), '–', '—', '’', '‘', '“', '”', '·', '•', '×', '→', '°', '…', 'é', 'ø', 'å', 'æ', 'Ø', 'Å', 'Æ', 'ü', 'ö', 'ä']
const n = value => String(Math.round(value))

function pathData(glyph, unitsPerEm) {
  return glyph.getPath(0, 0, unitsPerEm).commands.map((c) => {
    if (c.type === 'M' || c.type === 'L') return `${c.type}${n(c.x)} ${n(c.y)}`
    if (c.type === 'Q') return `Q${n(c.x1)} ${n(c.y1)} ${n(c.x)} ${n(c.y)}`
    if (c.type === 'C') return `C${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`
    return 'Z'
  }).join('')
}

const heightOf = (font, char) => {
  const box = font.charToGlyph(char).getBoundingBox()
  return Math.round(box.y2)
}

mkdirSync(OUT, { recursive: true })
for (const spec of FACES) {
  const bytes = readFileSync(path.join(modules, spec.pkg, 'files', spec.file))
  const font = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  const glyphs = {}
  const present = []
  for (const char of CHARS) {
    const glyph = font.charToGlyph(char)
    if (!glyph || (glyph.index === 0 && char !== ' ')) continue
    glyphs[char] = { w: Math.round(glyph.advanceWidth), d: pathData(glyph, font.unitsPerEm) }
    present.push([char, glyph])
  }
  const shaped = fontkit.openSync(path.join(modules, spec.pkg, 'files', spec.file))
  const scale = font.unitsPerEm / shaped.unitsPerEm
  const kern = {}
  for (const [a] of present) {
    const alone = shaped.layout(a).positions[0]?.xAdvance
    for (const [b] of present) {
      const value = Math.round((shaped.layout(a + b).positions[0].xAdvance - alone) * scale)
      if (value) kern[a + b] = value
    }
  }
  const data = {
    face: spec.face,
    family: spec.family,
    weight: spec.weight,
    license: 'SIL Open Font License 1.1',
    unitsPerEm: font.unitsPerEm,
    ascender: Math.round(font.ascender),
    descender: Math.round(font.descender),
    capHeight: heightOf(font, 'H'),
    xHeight: heightOf(font, 'x'),
    glyphs,
    kern,
  }
  const text = `${JSON.stringify(data)}\n`
  writeFileSync(path.join(OUT, `${spec.face}.json`), text)
  console.log(`${spec.face}: ${Object.keys(glyphs).length} glyphs, ${Object.keys(kern).length} kerning pairs, ${(text.length / 1024).toFixed(0)} KB`)
}
