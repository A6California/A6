import { describe, it, expect } from 'vitest'
import { validateCoreToolArgs } from './toolArgsValidation.js'

describe('validateCoreToolArgs', () => {
  it('rejects empty web_search query', () => {
    const r = validateCoreToolArgs('web_search', { query: '  ' })
    expect(r?.valid).toBe(false)
    expect(r?.errors).toContain('query must be a non-empty string')
  })

  it('accepts valid web_search args', () => {
    expect(validateCoreToolArgs('web_search', { query: 'climate trends' })).toBeNull()
  })

  it('rejects short enqueue_research_report_job topic', () => {
    const r = validateCoreToolArgs('enqueue_research_report_job', { topic: 'ab' })
    expect(r?.errors).toContain('topic is required (min 3 characters)')
  })

  it('rejects invalid outputStyle on durable research job', () => {
    const r = validateCoreToolArgs('enqueue_research_report_job', {
      topic: 'spatial computing trends',
      outputStyle: 'brief',
    })
    expect(r?.errors?.[0]).toMatch(/outputStyle/)
  })

  it('rejects out-of-range sourceCount', () => {
    const r = validateCoreToolArgs('enqueue_research_report_job', {
      topic: 'spatial computing trends',
      sourceCount: 20,
    })
    expect(r?.errors?.[0]).toMatch(/sourceCount/)
  })

  it('rejects too many focusAreas', () => {
    const r = validateCoreToolArgs('enqueue_research_report_job', {
      topic: 'spatial computing trends',
      focusAreas: ['a', 'b', 'c', 'd'],
    })
    expect(r?.errors).toContain('focusAreas may contain at most 3 items')
  })

  it('validates optional queries on durable research jobs', () => {
    expect(
      validateCoreToolArgs('enqueue_research_report_job', {
        topic: 'museum membership pricing',
        queries: [
          'museum membership tier pricing retention renewal rates',
          'why museum members stop renewing churn survey evidence',
        ],
      }),
    ).toBeNull()
    expect(
      validateCoreToolArgs('enqueue_research_report_job', {
        topic: 'museum membership pricing',
        queries: 'not an array',
      })?.errors,
    ).toContain('queries must contain between 1 and 6 search queries')
    expect(
      validateCoreToolArgs('enqueue_research_report_job', {
        topic: 'museum membership pricing',
        queries: [],
      })?.errors,
    ).toContain('queries must contain between 1 and 6 search queries')
    expect(
      validateCoreToolArgs('enqueue_research_report_job', {
        topic: 'museum membership pricing',
        queries: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'],
      })?.errors,
    ).toContain('queries must contain between 1 and 6 search queries')
    expect(
      validateCoreToolArgs('enqueue_research_report_job', {
        topic: 'museum membership pricing',
        queries: ['valid query terms', '   '],
      })?.errors,
    ).toContain('queries must contain non-empty strings')
    expect(
      validateCoreToolArgs('enqueue_research_report_job', {
        topic: 'museum membership pricing',
        queries: ['https://example.com/study'],
      })?.errors,
    ).toContain('queries must be search terms, not URLs')
  })

  it('validates legacy enqueue_canvas_job alias', () => {
    const r = validateCoreToolArgs('enqueue_canvas_job', { topic: '  ' })
    expect(r?.errors).toContain('topic is required (min 3 characters)')
  })

  it('passes through unknown tool names', () => {
    expect(validateCoreToolArgs('create_shape', {})).toBeNull()
  })

  it('rejects a reference hunt query that is a URL', () => {
    expect(validateCoreToolArgs('reference_hunt', {
      brief: 'quiet paper',
      queries: ['https://example.com/guess'],
    })?.errors).toContain('queries must be search words, not URLs')
    expect(validateCoreToolArgs('reference_hunt', {
      brief: 'quiet paper',
      queries: ['quiet paper still life'],
      count: 9,
      place: false,
    })).toBeNull()
    expect(validateCoreToolArgs('reference_hunt', {
      brief: 'quiet paper',
      queries: ['quiet paper'],
      count: 10,
      place: 'yes',
    })?.errors).toEqual([
      'count must be an integer between 1 and 9',
      'place must be a boolean',
    ])
  })

  it('validates react_to_message args against Em expressive reactions only', () => {
    for (const reaction of ['up', 'heart', 'idea', 'check']) {
      expect(validateCoreToolArgs('react_to_message', { reaction })).toBeNull()
    }
    for (const bad of ['down', 'done', 'celebrate', 'rocket', '', null]) {
      expect(validateCoreToolArgs('react_to_message', { reaction: bad })?.errors?.[0]).toMatch(/reaction must be one of/)
    }
  })

  it('validates capture_page optional maxImages, focus, and place', () => {
    expect(validateCoreToolArgs('capture_page', { urls: ['https://example.com'], maxImages: 4, focus: 'tote bag', place: false })).toBeNull()
    expect(validateCoreToolArgs('capture_page', { urls: ['https://example.com'], maxImages: 12, focus: 99, place: 'no' })?.errors).toEqual([
      'maxImages must be an integer between 1 and 8',
      'focus must be a string',
      'place must be a boolean',
    ])
  })
})
