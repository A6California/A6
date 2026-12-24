import { describe, expect, it } from 'vitest'
import { asksForPageImages, executeSkillTool } from './index.js'

describe('page images are not generated', () => {
  it('sends "just the images" to capture_page assets', async () => {
    expect(asksForPageImages('just the images, not screenshots')).toBe(true)
    expect(asksForPageImages('the page\'s real images')).toBe(true)
    expect(asksForPageImages('generate a picture of a chair')).toBe(false)

    const result = await executeSkillTool({
      name: 'create_canvas_image',
      arguments: { prompt: 'a folding phone on a table' },
    }, { latestUserMessage: 'just the images from that Apple page, not screenshots' })

    expect(result.code).toBe('PAGE_IMAGES')
    expect(result.error).toMatch(/target "assets"/)
    expect(result.error).toMatch(/Do not generate/)
  })
})
