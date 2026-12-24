# Third-Party Notices

A6 is licensed under the Apache License, Version 2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

This document lists notice-bearing and non-MIT production dependencies, fonts, derived typeface outlines, and bundled desktop components used by A6. Standard MIT and ISC dependencies without special third-party notices are omitted except where they bundle native libraries, sub-components, or copyleft artifacts.

---

## Bundled Desktop Runtime (Mac App)

### Electron (`45.5.0`)
- **License:** MIT
- **Source:** https://github.com/electron/electron
- **Notice:**
  ```text
  Copyright (c) Electron contributors
  Copyright (c) 2013-2020 GitHub Inc.
  ```

### Chromium (bundled by Electron)
- **License:** BSD-style and various open-source licenses
- **Notice:** The packaged `A6.app` desktop build ships the full Chromium and third-party license notices in `LICENSES.chromium.html` bundled by Electron inside the application bundle.

---

## Fonts and Derived Typeface Outlines

### `@fontsource/inter` (`5.3.0`)
- **License:** SIL Open Font License 1.1 (`OFL-1.1`)
- **Source:** https://fontsource.org/fonts/inter / https://github.com/rsms/inter
- **Notice:**
  ```text
  Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)
  This Font Software is licensed under the SIL Open Font License, Version 1.1.
  http://scripts.sil.org/OFL
  ```

### SVG Kit Typeface Outlines (`shared/svgKitFonts/LICENSES.md`)
- **License:** SIL Open Font License 1.1 (`OFL-1.1`, https://openfontlicense.org/open-font-license-official-text/)
- **Description:** Glyph outline JSON data extracted from open typefaces (no font binaries are shipped; derived outline data is redistributed under `OFL-1.1`):
  - **Inter** (`inter-400`, `inter-700`, `inter-900`) — The Inter Project Authors (https://github.com/rsms/inter)
  - **Playfair Display** (`playfair-700`, `playfair-900`) — The Playfair Project Authors (https://github.com/clauseggers/Playfair)
  - **Source Serif 4** (`source-serif-400`, `source-serif-700`) — Adobe (http://www.adobe.com/), with Reserved Font Name `Source`
  - **Poppins** (`poppins-500`, `poppins-700`) — The Poppins Project Authors (https://github.com/itfoundry/Poppins)
  - **Space Grotesk** (`space-grotesk-700`) — The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)
  - **Architects Daughter** (`architect-hand-400`) — Kimberly Geswein (kimberlygeswein.com)
  - **JetBrains Mono** (`jetbrains-mono-500`) — The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

---

## Apache-2.0 Production Dependencies and Upstream Notices

### `playwright-core` (`1.63.0`)
- **License:** Apache-2.0
- **Source:** https://github.com/microsoft/playwright
- **Upstream `NOTICE` (`node_modules/playwright-core/NOTICE`):**
  ```text
  Playwright
  Copyright (c) Microsoft Corporation

  This software contains code derived from the Puppeteer project (https://github.com/puppeteer/puppeteer),
  available under the Apache 2.0 license (https://github.com/puppeteer/puppeteer/blob/master/LICENSE).
  ```
- **Additional notices:** Includes portions Copyright 2017 Google Inc. and inlined bundle dependencies documented in `node_modules/playwright-core/ThirdPartyNotices.txt` and its sidecar `<bundle>.js.LICENSE` files under `node_modules/playwright-core/lib/` (such as `lib/utilsBundle.js.LICENSE`).

### `just-bash` (`3.6.0`)
- **License:** Apache-2.0
- **Source:** https://github.com/vercel-labs/just-bash
- **Copyright:** `Copyright 2025 Vercel Inc.`
- **Packaging note:** `just-bash` declares `node-liblzma` (`2.2.0`, `LGPL-3.0`) as an optional dependency. `desktop/electron-builder.yml` explicitly excludes `!**/node-liblzma/**` so it is never bundled into `A6.app`.

### `run` (`2.1.3`, transitive dependency of `just-bash`)
- **License:** Apache-2.0
- **Source:** https://github.com/vercel-labs/run
- **Copyright:** `Copyright 2023 Vercel, Inc.`
- **Embedded components (`node_modules/run/THIRD_PARTY_NOTICES.md`):**
  - `devalue` (`5.8.2`, `MIT`) — `Copyright (c) 2018-19 devalue contributors` (https://github.com/sveltejs/devalue)
  - `quickjs-wasi` (`3.6.0`, `MIT`) — `Copyright (c) quickjs-wasi contributors` (https://github.com/vercel-labs/quickjs-wasi)

### `pdfjs-dist` (`6.5.438`)
- **License:** Apache-2.0
- **Source:** https://github.com/mozilla/pdf.js
- **Copyright:** `Copyright 2024 Mozilla Foundation`

### `@openrouter/sdk` (`1.2.106`)
- **License:** Apache-2.0
- **Source:** https://github.com/OpenRouterTeam/typescript-sdk
- **Copyright:** `Copyright 2025 OpenRouter Inc.`

### `sherpa-onnx-node` (`1.13.8`) and `sherpa-onnx-darwin-arm64` (`1.13.8`)
- **License:** Apache-2.0
- **Source:** https://github.com/csukuangfj/sherpa-onnx
- **Author:** The next-gen Kaldi team
- **Bundled native libraries (`sherpa-onnx-darwin-arm64`):** Native Node addon (`sherpa-onnx.node`) and dynamic libraries (`libonnxruntime.dylib`, `libsherpa-onnx-c-api.dylib`, `libsherpa-onnx-cxx-api.dylib`). Optional platform packages in `package-lock.json` (`sherpa-onnx-darwin-x64`, `sherpa-onnx-linux-arm64`, `sherpa-onnx-linux-x64`, `sherpa-onnx-win-ia32`, `sherpa-onnx-win-x64`, `1.13.8`) are likewise licensed under Apache-2.0.

### Other Apache-2.0 Production Dependencies
- **`@mongodb-js/zstd`** (`7.0.0`, Apache-2.0, optional) — `Copyright 2022 MongoDB` (https://github.com/mongodb-js/zstd)
- **`detect-libc`** (`2.1.2`, Apache-2.0, optional) — Lovell Fuller (https://github.com/lovell/detect-libc)
- **`guarded-fetch`** (`0.1.3`, Apache-2.0) — `Copyright 2017 Vercel, Inc.` (https://github.com/vercel-labs/guarded-fetch)
- **`tunnel-agent`** (`0.6.0`, Apache-2.0, optional) — Mikeal Rogers (https://github.com/mikeal/tunnel-agent)
- **`typescript`** (`5.9.3`, Apache-2.0) — Microsoft Corporation (https://github.com/microsoft/TypeScript); see `node_modules/typescript/ThirdPartyNoticeText.txt`.

---

## BSD-Licensed and Multi-Licensed Production Dependencies

- **`@mixmark-io/domino`** (`2.2.0`, `BSD-2-Clause`) — `Copyright (c) 2011 The Mozilla Foundation.` (https://github.com/mixmark-io/domino)
- **`diff`** (`8.0.4`, `BSD-3-Clause`) — `Copyright (c) 2009-2015, Kevin Decker <kpdecker@gmail.com>` (https://github.com/kpdecker/jsdiff)
- **`ieee754`** (`1.2.1`, `BSD-3-Clause`) — `Copyright 2008 Fair Oaks Labs, Inc.` (https://github.com/feross/ieee754)
- **`jpeg-js`** (`0.4.4`, `BSD-3-Clause`) — `Copyright (c) 2014, Eugene Ware` (https://github.com/eugeneware/jpeg-js)
- **`smol-toml`** (`1.9.1`, `BSD-3-Clause`) — `Copyright (c) Squirrel Chat et al., All rights reserved.` (https://github.com/squirrelchat/smol-toml)
- **`sprintf-js`** (`1.1.3`, `BSD-3-Clause`) — `Copyright (c) 2007-present, Alexandru Mărășteanu <hello@alexei.ro>` (https://github.com/alexei/sprintf.js)
- **`expand-template`** (`2.0.3`, `(MIT OR WTFPL)`, optional) — `Copyright (c) 2018 Lars-Magnus Skog` (https://github.com/ralphtheninja/expand-template), used under `MIT`.
- **`rc`** (`1.2.8`, `(BSD-2-Clause OR MIT OR Apache-2.0)`, optional) — `Copyright (c) 2011 Dominic Tarr` (https://github.com/dominictarr/rc), used under `MIT` / `Apache-2.0`.

---

## Selected MIT Dependencies with Native, Editor, or LGPL-Bundled Components

### `better-sqlite3` (`13.2.0`)
- **License:** MIT
- **Source:** https://github.com/WiseLibs/better-sqlite3
- **Copyright:** `Copyright (c) 2017 Joshua Wise`
- **Embedded component:** Embeds SQLite (Public Domain).

### `@tiptap/pm` (`3.31.3`)
- **License:** MIT
- **Source:** https://github.com/ueberdosis/tiptap
- **Copyright:** `Copyright (c) 2025, Tiptap GmbH`
- **Third-party notice (`node_modules/@tiptap/pm/THIRD_PARTY_LICENSES.md`):** Re-exports ProseMirror packages (`prosemirror-*`, https://prosemirror.net), licensed under MIT (`Copyright (C) 2015-2017 by Marijn Haverbeke <marijn@haverbeke.berlin> and others`).

### `heic2any` (`0.0.4`)
- **License:** MIT (`Copyright (c) 2020 Alex Corvi`, https://github.com/alexcorvi/heic2any)
- **Bundled LGPL-3.0 component:** For browser-side HEIC/HEIF image conversion, `heic2any` bundles a compiled build of `libheif` / `libde265`, which is licensed under the GNU Lesser General Public License v3.0 (`LGPL-3.0`).
- **Upstream links:**
  - `heic2any`: https://github.com/alexcorvi/heic2any
  - `libheif`: https://github.com/strukturag/libheif
  - `libde265`: https://github.com/strukturag/libde265
