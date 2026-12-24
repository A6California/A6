import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  allowEmJobsAnonymousDevUser,
  allowEmJobsCronDevBypass,
  isTruthyEnv,
} from './museJobsDevAccess.js'

describe('emJobsDevAccess', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('isTruthyEnv', () => {
    it('accepts true, 1, yes (case-insensitive)', () => {
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'TRUE')
      expect(isTruthyEnv('ALLOW_JOBS_CRON_DEV')).toBe(true)
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', '1')
      expect(isTruthyEnv('ALLOW_JOBS_CRON_DEV')).toBe(true)
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', ' Yes ')
      expect(isTruthyEnv('ALLOW_JOBS_CRON_DEV')).toBe(true)
    })
  })

  describe('allowEmJobsAnonymousDevUser (bench /api/muse/jobs without session)', () => {
    it('denies on Vercel production even with ALLOW_JOBS_CRON_DEV', () => {
      vi.stubEnv('VERCEL_ENV', 'production')
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
      expect(allowEmJobsAnonymousDevUser()).toBe(false)
    })

    it('denies on preview unless ALLOW_JOBS_CRON_DEV=true (vercel dev can use preview)', () => {
      vi.stubEnv('VERCEL_ENV', 'preview')
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', '')
      expect(allowEmJobsAnonymousDevUser()).toBe(false)
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
      expect(allowEmJobsAnonymousDevUser()).toBe(true)
    })

    it('allows on development even when NODE_ENV=production', () => {
      vi.stubEnv('VERCEL_ENV', 'development')
      vi.stubEnv('NODE_ENV', 'production')
      expect(allowEmJobsAnonymousDevUser()).toBe(true)
    })

    it('allows when VERCEL_ENV is unset (local Node / some dev setups)', () => {
      vi.stubEnv('VERCEL_ENV', '')
      expect(allowEmJobsAnonymousDevUser()).toBe(true)
    })
  })

  describe('allowEmJobsCronDevBypass (must pair with ALLOW_JOBS_CRON_DEV in handler)', () => {
    it('denies on production', () => {
      vi.stubEnv('VERCEL_ENV', 'production')
      expect(allowEmJobsCronDevBypass()).toBe(false)
    })

    it('denies on preview without ALLOW flag semantics (helper false)', () => {
      vi.stubEnv('VERCEL_ENV', 'preview')
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', '')
      expect(allowEmJobsCronDevBypass()).toBe(false)
    })

    it('allows on preview when ALLOW would be set (handler still checks ALLOW)', () => {
      vi.stubEnv('VERCEL_ENV', 'preview')
      vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
      expect(allowEmJobsCronDevBypass()).toBe(true)
    })

    it('allows on development', () => {
      vi.stubEnv('VERCEL_ENV', 'development')
      expect(allowEmJobsCronDevBypass()).toBe(true)
    })
  })
})
