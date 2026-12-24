import { describe, expect, it } from 'vitest'
import { formatSettingsError, secretFromForm } from '../src/pages/settingsKeys.js'

describe('settings keys', () => {
  it('reads a password-manager-filled key that React state missed', () => {
    const form = new FormData()
    form.set('openrouter', '  sk-or-v1-from-keychain  ')
    expect(secretFromForm(form, 'openrouter', '')).toBe('sk-or-v1-from-keychain')
  })

  it('prefers the live input value when React state is still empty', () => {
    const form = {
      elements: {
        namedItem(name) {
          if (name === 'openrouter') return { value: 'sk-or-v1-from-dom' }
          return { value: '' }
        },
      },
    }
    expect(secretFromForm(form, 'openrouter', '')).toBe('sk-or-v1-from-dom')
  })

  it('falls back to what was typed, and a blank field saves nothing', () => {
    expect(secretFromForm(null, 'openrouter', ' sk-or-typed ')).toBe('sk-or-typed')
    expect(secretFromForm(new FormData(), 'openrouter', '   ')).toBe('')
  })

  it('turns a missing asar module into a checkout instruction', () => {
    expect(formatSettingsError(
      "Cannot find module '/Applications/A6.app/Contents/Resources/app.asar/shared/imagePayloadBudgets.js'",
    )).toMatch(/npm run desktop/)
  })

  it('keeps asar paths out of Em’s thread', async () => {
    const { formatEmError } = await import('../src/pages/settingsKeys.js')
    expect(formatEmError(
      "Cannot find module '/Applications/A6.app/Contents/Resources/app.asar/shared/imagePayloadBudgets.js' imported from sceneContract.js",
    )).not.toMatch(/app\.asar/)
    expect(formatEmError('/Users/espentuft/foo/bar.js: explosion')).toMatch(/board is unchanged/)
    expect(formatEmError('TypeError: result?.ids is not iterable\n    at listedIds (loop.js:285)')).toMatch(/board is unchanged/)
  })

})
