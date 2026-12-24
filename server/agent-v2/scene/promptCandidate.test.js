import { describe, expect, it } from 'vitest'
import {
  CALIBRATED_CHAPTERS_TRIAL_PROMPT,
  resolveEmV2PromptCandidateForUser,
} from './promptCandidate.js'

describe('Em v2 prompt candidate', () => {
  it('returns a known global candidate for every user', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: null,
      globalCandidateId: 'calibrated-chapters',
      candidateId: '',
      promptUserIds: '',
    })).toEqual({
      id: 'calibrated-chapters',
      prompt: CALIBRATED_CHAPTERS_TRIAL_PROMPT,
    })
  })

  it('returns the calibrated candidate for an allowlisted authenticated user', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'founder-1',
      candidateId: 'calibrated-chapters',
      promptUserIds: 'someone-else, founder-1',
    })).toEqual({
      id: 'calibrated-chapters',
      prompt: CALIBRATED_CHAPTERS_TRIAL_PROMPT,
    })
    expect(CALIBRATED_CHAPTERS_TRIAL_PROMPT).toMatch(
      /spatial imperfection or an\s+approximate fit is not intent uncertainty/,
    )
    expect(CALIBRATED_CHAPTERS_TRIAL_PROMPT).toContain('Do not only agree')
    expect(CALIBRATED_CHAPTERS_TRIAL_PROMPT).toContain('the core tension')
  })

  it('returns the lean stack-swap for every user when set globally', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: null,
      globalCandidateId: 'lean',
      candidateId: 'calibrated-chapters',
      promptUserIds: '',
    })).toEqual({
      id: 'lean',
      prompt: '',
      lean: true,
    })
  })

  it('defaults to lean when no candidate is set', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'anyone',
      globalCandidateId: '',
      candidateId: '',
      promptUserIds: '',
    })).toEqual({
      id: 'lean',
      prompt: '',
      lean: true,
    })
  })

  it('rolls back to stacked 2.5.1 when asked', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: null,
      globalCandidateId: 'stacked',
      candidateId: '',
      promptUserIds: '',
    })).toEqual({
      id: 'stacked',
      prompt: '',
      lean: false,
    })
  })

  it('returns lean for an allowlisted trial user without a global candidate', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'founder-1',
      globalCandidateId: '',
      candidateId: 'lean',
      promptUserIds: 'founder-1',
    })).toEqual({
      id: 'lean',
      prompt: '',
      lean: true,
    })
  })

  it('keeps an allowlisted stacked rollback when global is unset', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'founder-1',
      globalCandidateId: '',
      candidateId: 'stacked',
      promptUserIds: 'founder-1',
    })).toEqual({
      id: 'stacked',
      prompt: '',
      lean: false,
    })
  })

  it('gives non-allowlisted users the lean default, not a trial addendum', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'other-user',
      globalCandidateId: '',
      candidateId: 'calibrated-chapters',
      promptUserIds: 'founder-1',
    })).toEqual({
      id: 'lean',
      prompt: '',
      lean: true,
    })
  })

  it('keeps an allowlisted calibrated trial when global is unset', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'founder-1',
      globalCandidateId: '',
      candidateId: 'calibrated-chapters',
      promptUserIds: 'founder-1',
    })).toEqual({
      id: 'calibrated-chapters',
      prompt: CALIBRATED_CHAPTERS_TRIAL_PROMPT,
    })
  })

  it('fails closed for unknown global candidates', () => {
    expect(resolveEmV2PromptCandidateForUser({
      userId: 'founder-1',
      globalCandidateId: 'unreviewed-global-candidate',
      candidateId: 'unreviewed-candidate',
      promptUserIds: 'founder-1',
    })).toEqual({ id: null, prompt: '' })
  })
})
