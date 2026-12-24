import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getRecipeBetaEmails,
  isRecipeBetaFeatureEnabled,
  isRecipeBetaUser,
} from './recipeBetaAccess.js'

describe('recipeBetaAccess', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('requires explicit enable + allowlist on production', () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('RECIPE_BETA_ENABLED', 'true')
    vi.stubEnv('RECIPE_BETA_EMAILS', 'tester@example.com')

    expect(isRecipeBetaUser('tester@example.com')).toBe(true)
    expect(isRecipeBetaUser('other@example.com')).toBe(false)
  })

  it('stays off on production when feature flag is unset', () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('RECIPE_BETA_ENABLED', '')
    vi.stubEnv('RECIPE_BETA_EMAILS', 'tester@example.com')

    expect(isRecipeBetaUser('tester@example.com')).toBe(false)
  })

  it('allows any signed-in email on preview when flag is unset', () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('RECIPE_BETA_ENABLED', '')

    expect(isRecipeBetaUser('anyone@example.com')).toBe(true)
  })

  it('honors allowlist on preview when feature flag is on', () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('RECIPE_BETA_ENABLED', 'true')
    vi.stubEnv('RECIPE_BETA_EMAILS', 'beta@example.com')

    expect(isRecipeBetaUser('beta@example.com')).toBe(true)
    expect(isRecipeBetaUser('other@example.com')).toBe(false)
  })

  it('parses comma-separated beta emails', () => {
    vi.stubEnv('RECIPE_BETA_EMAILS', ' One@Example.com , two@example.com ')
    expect(getRecipeBetaEmails()).toEqual(['one@example.com', 'two@example.com'])
    expect(isRecipeBetaFeatureEnabled()).toBe(false)
  })
})
