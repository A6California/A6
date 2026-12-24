# Typeface outlines for the SVG construction kit

Each `<face>.json` here holds glyph outlines extracted from an open typeface by
`scripts/build-svg-kit-fonts.mjs`, so Em can draw real letterforms as shapes
(`lettering()` in `shared/svgKit.js`). No font file is shipped; the outlines
are data derived from the fonts, redistributed under the same licence.

| Files | Typeface | Copyright | Licence |
|---|---|---|---|
| `inter-400`, `inter-700`, `inter-900` | Inter | The Inter Project Authors (https://github.com/rsms/inter) | SIL Open Font License 1.1 |
| `playfair-700`, `playfair-900` | Playfair Display | The Playfair Project Authors (https://github.com/clauseggers/Playfair) | SIL Open Font License 1.1 |
| `source-serif-400`, `source-serif-700` | Source Serif 4 | Adobe (http://www.adobe.com/), with Reserved Font Name 'Source' | SIL Open Font License 1.1 |
| `poppins-500`, `poppins-700` | Poppins | The Poppins Project Authors (https://github.com/itfoundry/Poppins) | SIL Open Font License 1.1 |
| `space-grotesk-700` | Space Grotesk | The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk) | SIL Open Font License 1.1 |
| `architect-hand-400` | Architects Daughter | Kimberly Geswein (kimberlygeswein.com) | SIL Open Font License 1.1 |
| `jetbrains-mono-500` | JetBrains Mono | The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) | SIL Open Font License 1.1 |

The SIL Open Font License 1.1 text: https://openfontlicense.org/open-font-license-official-text/

Limits: Latin letters, digits, common punctuation and a few accented letters.
Kerning is pair kerning only: no ligatures or contextual alternates.
