import { describe, expect, it } from 'vitest'
import { resolveConsequentialPolicy } from './consequentialPolicyGate.js'

describe('resolveConsequentialPolicy', () => {
  it('keeps the scoped policy by default', () => {
    expect(resolveConsequentialPolicy({ userId: 'user-a', globalPolicy: '', frontierUserIds: '' }))
      .toBe('scoped')
  })

  it('enables the frontier policy for an allowlisted user', () => {
    expect(resolveConsequentialPolicy({
      userId: 'user-b',
      globalPolicy: 'scoped',
      frontierUserIds: ' user-a, user-b ,user-c ',
    })).toBe('frontier')
  })

  it('does not match partial or missing user ids', () => {
    expect(resolveConsequentialPolicy({ userId: 'user', frontierUserIds: 'user-a,user-b' }))
      .toBe('scoped')
    expect(resolveConsequentialPolicy({ frontierUserIds: 'user-a' })).toBe('scoped')
  })

  it('preserves the global frontier rollout', () => {
    expect(resolveConsequentialPolicy({
      userId: 'not-listed',
      globalPolicy: 'frontier',
      frontierUserIds: '',
    })).toBe('frontier')
  })
})
