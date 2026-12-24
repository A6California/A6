import { describe, it, expect } from 'vitest'
import { validateCompoundSkillArgs } from './skillArgsValidation.js'
import { executeSkillTool } from './index.js'

describe('validateCompoundSkillArgs', () => {
  it('takes a study of one picture, and asks for the picture when none is named', () => {
    expect(validateCompoundSkillArgs('create_canvas_image', { prompt: 'line drawing', mode: 'study', sourceShapeIds: ['image-1'] })).toBeNull()
    expect(validateCompoundSkillArgs('create_canvas_image', { prompt: 'line drawing', mode: 'study' })).not.toBeNull()
  })

  it('rejects empty create_canvas_image prompt', () => {
    const r = validateCompoundSkillArgs('create_canvas_image', { prompt: '  ' })
    expect(r?.valid).toBe(false)
    expect(r?.errors).toContain('prompt must be a non-empty string')
  })

  it('accepts valid create_canvas_image args', () => {
    expect(validateCompoundSkillArgs('create_canvas_image', {
      prompt: 'A misty forest at dawn',
      aspectRatio: 'landscape',
    })).toBeNull()
  })

  it('rejects invalid aspectRatio', () => {
    const r = validateCompoundSkillArgs('create_canvas_image', {
      prompt: 'test',
      aspectRatio: 'panorama',
    })
    expect(r?.errors?.[0]).toMatch(/aspectRatio/)
  })

  it('accepts compose mode with sourceShapeIds', () => {
    expect(validateCompoundSkillArgs('create_canvas_image', {
      prompt: 'Card with kids faces preserved',
      mode: 'compose',
      sourceShapeIds: ['img-ava', 'img-elias'],
      preserveSubjects: true,
    })).toBeNull()
  })

  it('coerces stringified sourceShapeIds arrays from the model', () => {
    const args = {
      prompt: 'Card with kids faces preserved',
      mode: 'compose',
      sourceShapeIds: '["image-abc"]',
    }
    expect(validateCompoundSkillArgs('create_canvas_image', args)).toBeNull()
    expect(args.sourceShapeIds).toEqual(['image-abc'])
  })

  it('rejects compose mode without sourceShapeIds', () => {
    const r = validateCompoundSkillArgs('create_canvas_image', {
      prompt: 'Card with kids',
      mode: 'compose',
    })
    expect(r?.errors?.[0]).toMatch(/sourceShapeIds/)
  })

  it('rejects invalid image mode', () => {
    const r = validateCompoundSkillArgs('create_canvas_image', {
      prompt: 'test',
      mode: 'inpaint',
    })
    expect(r?.errors?.[0]).toMatch(/mode/)
  })

  it('rejects empty search_and_create_document query', () => {
    const r = validateCompoundSkillArgs('search_and_create_document', { query: '' })
    expect(r?.errors).toContain('query must be a non-empty string')
  })

  it('rejects search_and_create_document without title', () => {
    const r = validateCompoundSkillArgs('search_and_create_document', { query: 'climate trends' })
    expect(r?.errors).toContain('title must be a non-empty string')
  })

  it('rejects invalid research mode', () => {
    const r = validateCompoundSkillArgs('search_and_create_document', {
      query: 'climate trends',
      title: 'Climate Trends Report',
      mode: 'turbo',
    })
    expect(r?.errors?.[0]).toMatch(/mode/)
  })

  it('rejects load_skill without skill_id', () => {
    const r = validateCompoundSkillArgs('load_skill', {})
    expect(r?.errors).toContain('skill_id must be a non-empty string')
  })

  it('passes through unknown skill names', () => {
    expect(validateCompoundSkillArgs('not_a_skill_tool', {})).toBeNull()
  })
})

describe('executeSkillTool validation boundary', () => {
  it('returns validation error without calling image APIs', async () => {
    const r = await executeSkillTool(
      { name: 'create_canvas_image', arguments: { prompt: '' } },
      { getStoreState: () => ({ shapes: {} }) },
    )
    expect(r.status).toBe('error')
    expect(r.error).toBe('Validation failed')
    expect(r.errors).toContain('prompt must be a non-empty string')
  })
})
