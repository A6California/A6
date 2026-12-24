import { expect } from '@playwright/test'

const MARK_ID_BY_LABEL = {
  Card: 'note',
  Sticky: 'sticky',
  Document: 'document',
  Text: 'text',
}

/** Activate the requested member of the shared Card/Sticky/Document/Text control. */
export async function activateMarkTool(page, label) {
  const button = page.getByTestId('native-toolbar-marks')
  if (await button.getAttribute('aria-label') === label && await button.getAttribute('aria-pressed') === 'true') return
  const id = MARK_ID_BY_LABEL[label]
  await page.getByTestId('native-toolbar-marks-chevron').click()
  await page.getByTestId(`native-toolbar-marks-menu-${id}`).click()
  await expect(button).toHaveAttribute('aria-label', label)
  await expect(button).toHaveAttribute('aria-pressed', 'true')
}
