import { describe, expect, it } from 'vitest'
import { PROFILE_DEFAULT_NAME, publicProfile } from '../src/storage/profile.js'

describe('publicProfile', () => {
  it('defaults the sidebar name and hides a bad avatar href', () => {
    expect(publicProfile({})).toMatchObject({
      name: PROFILE_DEFAULT_NAME,
      avatarUrl: null,
      customName: false,
    })
    expect(publicProfile({ name: 'Espen', avatar: 'a6-asset://abc' })).toMatchObject({
      name: 'Espen',
      avatarUrl: '/a6-asset/abc',
      customName: true,
    })
    expect(publicProfile({ name: 'Espen', avatar: 'https://example.com/x.png' }).avatarUrl).toBe(null)
  })
})
