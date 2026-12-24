import { describe, expect, it } from 'vitest'
import { resolveScreenshotPath, screencaptureRectArgs } from '../src/desktop/native-screenshot.js'
import { desktopWindowOptions } from '../src/desktop/window-options.js'

describe('desktop window chrome', () => {
  it('hides the Mac title bar so content sits under the traffic lights', () => {
    const opts = desktopWindowOptions({ platform: 'darwin' })
    expect(opts.titleBarStyle).toBe('hiddenInset')
    expect(opts.trafficLightPosition).toEqual({ x: 16, y: 14 })
    expect(opts.title).toBe('')
  })

  it('does not set a hidden title bar on non-Mac hosts', () => {
    const opts = desktopWindowOptions({ platform: 'linux' })
    expect(opts.titleBarStyle).toBeUndefined()
    expect(opts.trafficLightPosition).toBeUndefined()
  })

  it('builds a display-rect screencapture so traffic lights are in the PNG', () => {
    expect(resolveScreenshotPath({ A6_SCREENSHOT: '' })).toBe('')
    expect(screencaptureRectArgs({ x: 12.4, y: 8.6, width: 1280, height: 840 }, '/tmp/a6.png')).toEqual([
      '-R', '12,9,1280,840', '-x', '/tmp/a6.png',
    ])
  })
})
