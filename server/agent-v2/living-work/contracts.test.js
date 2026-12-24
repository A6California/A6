import { describe, expect, it } from 'vitest'
import {
  normalizeConnectScope,
  requireSurfaceScope,
  requireUserScope,
  requireWorkEventOrigin,
} from './contracts.js'

describe('Living Work contracts', () => {
  it('requires exact user and surface scope', () => {
    expect(requireSurfaceScope({ userId: 'u1', surfaceId: 'project:harbor:page-1' })).toEqual({
      userId: 'u1',
      surfaceId: 'project:harbor:page-1',
    })
    expect(() => requireSurfaceScope({ userId: 'u1' })).toThrow()
    expect(() => requireSurfaceScope({ userId: 'u1', surfaceId: '' })).toThrow()
    expect(() => requireSurfaceScope({
      userId: 'u1',
      surfaceId: 'project-11111111-2222-4333-8444-555555555555',
    })).toThrow('canvas-sync ids')
    expect(() => requireSurfaceScope({ userId: 'u1', surfaceId: 's1', projectId: 'p1' })).toThrow()
    expect(requireUserScope({ userId: 'u1' })).toEqual({ userId: 'u1' })
    expect(() => requireUserScope({ userId: '', surfaceId: 's1' })).toThrow()
  })

  it('normalizes legacy recall names without weakening the new scopes', () => {
    expect(normalizeConnectScope('user')).toBe('relationship')
    expect(normalizeConnectScope('surface')).toBe('current_surface')
    expect(normalizeConnectScope('workspace')).toBe('workspace')
    expect(normalizeConnectScope()).toBe('all')
    expect(() => normalizeConnectScope('not-real')).toThrow()
  })

  it('accepts only known work-event origins', () => {
    expect(requireWorkEventOrigin('turn')).toBe('turn')
    expect(requireWorkEventOrigin('watcher')).toBe('watcher')
    expect(requireWorkEventOrigin('recipe:user-morning-briefing')).toBe('recipe:user-morning-briefing')
    expect(() => requireWorkEventOrigin('background-maybe')).toThrow()
  })
})
