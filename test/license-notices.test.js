import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))

function readRootFile(relPath) {
  return readFileSync(join(root, relPath), 'utf8')
}

function readBuilderFiles(yaml) {
  const entries = []
  let inFiles = false
  for (const line of yaml.split('\n')) {
    if (/^files:\s*$/.test(line)) {
      inFiles = true
      continue
    }
    if (inFiles && /^\S/.test(line)) break
    if (!inFiles) continue
    const match = line.match(/^\s+-\s+'?([^'\s]+)'?\s*$/)
    if (match) entries.push(match[1])
  }
  return entries
}

describe('Apache-2.0 license and third-party notices', () => {
  it('ships the full Apache License, Version 2.0 at repo root', () => {
    expect(existsSync(join(root, 'LICENSE'))).toBe(true)
    const license = readRootFile('LICENSE')
    expect(license).toContain('Apache License')
    expect(license).toContain('Version 2.0, January 2004')
    expect(license).toContain('http://www.apache.org/licenses/')
    expect(license).toContain('END OF TERMS AND CONDITIONS')
  })

  it('ships the A6 NOTICE file with the required copyright line', () => {
    expect(existsSync(join(root, 'NOTICE'))).toBe(true)
    const notice = readRootFile('NOTICE')
    expect(notice).toContain('https://github.com/A6California/A6')
    expect(notice).toContain('Copyright 2026 Espen Tuft, Amanda Tuft and Keith Yamashita')
    expect(notice).toContain('This product includes software developed by the A6 authors.')
  })

  it('documents key third-party dependencies, fonts, and desktop components in THIRD_PARTY_NOTICES.md', () => {
    expect(existsSync(join(root, 'THIRD_PARTY_NOTICES.md'))).toBe(true)
    const notices = readRootFile('THIRD_PARTY_NOTICES.md')
    const expectedEntries = [
      '@fontsource/inter',
      'shared/svgKitFonts',
      'playwright-core',
      'ThirdPartyNotices.txt',
      'sherpa-onnx',
      'heic2any',
      'libheif',
      'LGPL-3.0',
      'Electron',
      'Chromium',
      'LICENSES.chromium.html',
      'just-bash',
      'pdfjs-dist',
      '@openrouter/sdk',
      'better-sqlite3',
      '@tiptap/pm',
    ]
    for (const token of expectedEntries) {
      expect(notices, `missing ${token} in THIRD_PARTY_NOTICES.md`).toContain(token)
    }
  })

  it('includes LICENSE, NOTICE, and THIRD_PARTY_NOTICES.md in npm and Electron packaging manifests', () => {
    const pkg = JSON.parse(readRootFile('package.json'))
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.files).toEqual(expect.arrayContaining(['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']))

    const builderFiles = readBuilderFiles(readRootFile('desktop/electron-builder.yml'))
    expect(builderFiles).toEqual(expect.arrayContaining([
      'LICENSE',
      'NOTICE',
      'THIRD_PARTY_NOTICES.md',
      '!**/node-liblzma/**',
    ]))
  })
})
