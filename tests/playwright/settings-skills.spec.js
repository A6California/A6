/**
 * Settings → Skills: local-first Markdown skills in `<vault>/skills/` with
 * controls in `.a6/skills.json`, built-in extensions, and a clean scannable
 * layout tested at 30+ skills.
 */
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const REALISTIC_SKILLS = [
  ['architecture-review', 'Critique system boundaries, failure modes, and data flow on the open board. Triggers: "arch review"'],
  ['board-cleanup', 'Group loose stickies into labeled frames without deleting any notes. Triggers: "clean board"'],
  ['brand-voice-check', 'Audit headings and copy on the board against calm editorial tone rules.'],
  ['bug-triage', 'Sort bug cards into P0 blockers, next sprint, and backlog with owners. Triggers: "triage bugs"'],
  ['client-proposal', 'Turn rough scope notes into a 1-page client proposal document with timeline.'],
  ['competitive-grid', 'Lay out competitors in a 3-column comparison matrix with strengths and gaps.'],
  ['content-calendar', 'Arrange campaign ideas by week with channel tags and draft status.'],
  ['customer-interview', 'Extract pain points, verbatim quotes, and follow-up questions from transcripts.'],
  ['daily-shutdown', 'Summarize finished work, carry forward open tasks, and flag tomorrow’s focus.'],
  ['decision-log', 'Record options considered, trade-offs, and final call in a concise ADR card.'],
  ['design-critique', 'Evaluate hierarchy, contrast, spacing, and visual restraint on selected frames.'],
  ['email-draft', 'Draft a crisp 3-paragraph note from selected bullet points without filler.'],
  ['exec-summary', 'Distill a dense board into a 5-line executive brief for leadership.'],
  ['feature-spec', 'Draft problem statement, non-goals, user flow, and edge cases as a document.'],
  ['hiring-rubric', 'Turn role notes into interview stages, signals, and sample questions.'],
  ['incident-postmortem', 'Structure timeline, root cause, impact, and preventative actions.'],
  ['investor-update', 'Compile wins, metrics, blockers, and asks from this month’s boards.'],
  ['launch-checklist', 'Build a pre-launch checklist covering docs, QA, comms, and rollback plan.'],
  ['literature-notes', 'Convert highlighted excerpts into atomic concept cards with citations.'],
  ['narrative-arc', 'Sequence story beats across a horizontal strip with tension and payoff notes.'],
  ['okr-drafting', 'Sharpen vague goals into measurable objectives and 3 key results each.'],
  ['onboarding-plan', 'Create a 30-60-90 day ramp plan from team notes and links.'],
  ['podcast-prep', 'Turn guest research into warm opening questions and deep-dive topics.'],
  ['pricing-model', 'Lay out tiers, value metrics, and packaging trade-offs side by side.'],
  ['product-bet', 'Frame a pitch with appetite, rabbit holes, and no-gos (Shape Up style).'],
  ['reading-digest', 'Summarize long articles on the board into 3 takeaways and 1 open question.'],
  ['release-notes', 'Rewrite raw PR titles into human-friendly changelog highlights.'],
  ['retro-board', 'Group team notes into Keep, Drop, and Try frames with action items.'],
  ['roadmap-now-next-later', 'Organize initiatives into Now, Next, and Later columns with confidence tags.'],
  ['sales-discovery', 'Capture prospect goals, current stack, blockers, and next step after a call.'],
  ['sprint-planning', 'Estimate selected tasks, spot dependencies, and balance capacity.'],
  ['standup-notes', 'Turn raw notes into Yesterday, Today, and Blockers columns. Triggers: "standup", "daily sync"'],
  ['user-journey', 'Map discovery, onboarding, aha moment, and retention across swimlanes.'],
  ['weekly-review', 'Review this week’s daily boards, surface loose ends, and pick 3 priorities.'],
]

async function cleanupSkills(page, slugs) {
  for (const slug of slugs) {
    await page.request.delete(`/api/skills/${encodeURIComponent(slug)}`).catch(() => {})
  }
  await page.request.patch('/api/skills/meeting-notes', { data: { enabled: true, kind: 'builtin' } }).catch(() => {})
}

async function openSkillsSettings(page) {
  await page.goto('/settings/skills')
  await expect(page.getByTestId('settings-skills-page')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Skills', level: 2 })).toBeVisible()
}

test.describe('Settings → Skills', () => {
  test('empty state, create, toggle, customize built-in, and delete persist cleanly', async ({ page }) => {
    const createdSlugs = ['standup-notes', 'my-meeting-notes']
    await cleanupSkills(page, createdSlugs)
    try {
      await openSkillsSettings(page)
      await expect(page.getByTestId('skills-empty')).toBeVisible()
      await page.screenshot({ path: proofPath('settings-skills-empty.png') })

      // Create a custom skill inline.
      await page.getByTestId('skills-new-btn').click()
      await page.getByTestId('skills-create-name').fill('standup-notes')
      await page.getByTestId('skills-create-desc').fill('Turn raw notes into Yesterday, Today, Blockers. Triggers: "standup"')
      await page.getByTestId('skills-create-submit').click()

      const row = page.getByTestId('skill-row-standup-notes')
      await expect(row).toBeVisible()
      await expect(page.getByTestId('skill-toggle-standup-notes')).toHaveAttribute('aria-checked', 'true')

      // Toggle off → persists across reload without mutating the .md file.
      await page.getByTestId('skill-toggle-standup-notes').click()
      await expect(page.getByTestId('skill-toggle-standup-notes')).toHaveAttribute('aria-checked', 'false')
      await openSkillsSettings(page)
      await expect(page.getByTestId('skill-toggle-standup-notes')).toHaveAttribute('aria-checked', 'false')

      // Customize a built-in skill from the Built-in tab.
      await page.getByTestId('skills-tab-builtin').click()
      await expect(page.getByTestId('skill-row-meeting-notes')).toBeVisible()
      await page.getByTestId('skill-customize-meeting-notes').click()

      // Switches to Yours and expands the newly created extension.
      await expect(page.getByTestId('skill-row-my-meeting-notes')).toBeVisible()
      await expect(page.getByTestId('skill-row-my-meeting-notes')).toContainText('extends meeting-notes')

      // Built-in tab now marks meeting-notes as customized and lets you toggle it off/on.
      await page.getByTestId('skills-tab-builtin').click()
      const meetingRow = page.getByTestId('skill-row-meeting-notes')
      await expect(meetingRow).toContainText('customized')
      await meetingRow.scrollIntoViewIfNeeded()
      await page.screenshot({ path: proofPath('settings-skills-builtin.png') })

      await page.getByTestId('skill-toggle-meeting-notes').click()
      await expect(page.getByTestId('skill-toggle-meeting-notes')).toHaveAttribute('aria-checked', 'false')
      await page.getByTestId('skill-toggle-meeting-notes').click()
      await expect(page.getByTestId('skill-toggle-meeting-notes')).toHaveAttribute('aria-checked', 'true')

      // Delete standup-notes via two-step confirm.
      await page.getByTestId('skills-tab-yours').click()
      await page.getByTestId('skill-row-standup-notes').locator('.skill-row__body').click()
      await page.getByTestId('skill-delete-standup-notes').click()
      await page.getByTestId('skill-delete-confirm-standup-notes').click()
      await expect(page.getByTestId('skill-row-standup-notes')).toHaveCount(0)
    } finally {
      await cleanupSkills(page, createdSlugs)
    }
  })

  test('30+ skills stay scannable with search, status pills, broken-file warning, and desktop Open hooks', async ({ page }) => {
    const health = await page.request.get('/health').then((r) => r.json())
    const vaultRoot = health.vault
    const brokenFile = join(vaultRoot, 'skills', 'broken-draft.md')
    const slugs = [...REALISTIC_SKILLS.map(([name]) => name), 'my-meeting-notes']
    await cleanupSkills(page, slugs)

    // Seed 34 custom skills, 1 built-in extension, 3 paused skills, and 1 malformed .md file.
    for (const [name, description] of REALISTIC_SKILLS) {
      await page.request.post('/api/skills', {
        data: { name, description, body: `## ${name}\nFollow these steps.` },
      })
    }
    await page.request.post('/api/skills', {
      data: { action: 'customize_builtin', builtinId: 'meeting-notes' },
    })
    for (const paused of ['board-cleanup', 'email-draft', 'hiring-rubric']) {
      await page.request.patch(`/api/skills/${paused}`, { data: { enabled: false, kind: 'user' } })
    }
    await writeFile(brokenFile, '---\nname: broken-draft\ndescription: Empty skill file\n---\n')

    // Expose desktop IPC bridge stubs before page load so Open folder / Open file render as in the Mac app.
    await page.addInitScript(() => {
      window.__skillsIpcCalls = []
      window.a6Desktop = {
        onSaveBeforeQuit: () => () => {},
        onFullScreenChange: () => () => {},
        onOpenRoute: () => () => {},
        onOpenSettings: () => () => {},
        openVault: async () => {},
        openSkillsFolder: async () => { window.__skillsIpcCalls.push({ fn: 'openSkillsFolder' }) },
        openSkillFile: async (slug) => { window.__skillsIpcCalls.push({ fn: 'openSkillFile', slug }) },
      }
    })

    try {
      await openSkillsSettings(page)

      // 34 standalone + 1 extension + 1 broken = 36 custom entries.
      await expect(page.getByTestId('skills-tab-yours')).toContainText('36')
      await expect(page.getByTestId('skills-filter-invalid')).toContainText('1 needs fix')
      await expect(page.getByTestId('skills-filter-off')).toContainText('3 paused')
      await expect(page.getByTestId('skills-open-folder')).toContainText('Open folder')
      await page.screenshot({ path: proofPath('settings-skills-30plus.png') })

      // Clicking "Open folder" invokes desktop IPC.
      await page.getByTestId('skills-open-folder').click()
      await expect.poll(() => page.evaluate(() => window.__skillsIpcCalls)).toContainEqual({ fn: 'openSkillsFolder' })

      // Filter pill narrows to broken files immediately.
      await page.getByTestId('skills-filter-invalid').click()
      await expect(page.locator('[data-testid^="skill-row-"]')).toHaveCount(1)
      await expect(page.getByTestId('skill-row-broken-draft')).toContainText('Needs fix')
      await page.getByTestId('skills-filter-invalid').click()

      // Filter pill narrows to paused skills.
      await page.getByTestId('skills-filter-off').click()
      await expect(page.locator('[data-testid^="skill-row-"]')).toHaveCount(3)
      await page.getByTestId('skills-filter-off').click()

      // Text search narrows 36 skills instantly, and expanding shows triggers + file path.
      await page.getByTestId('skills-filter-input').fill('standup')
      await expect(page.locator('[data-testid^="skill-row-"]')).toHaveCount(1)
      await expect(page.getByTestId('skills-count-label')).toHaveText('1 of 36')

      await page.getByTestId('skill-row-standup-notes').locator('.skill-row__body').click()
      await expect(page.getByTestId('skill-detail-standup-notes')).toContainText('skills/standup-notes.md')
      await expect(page.getByTestId('skill-detail-standup-notes')).toContainText('“standup”')
      await page.screenshot({ path: proofPath('settings-skills-30plus-expanded.png') })

      // Clicking Open invokes desktop IPC with the skill slug.
      await page.getByTestId('skill-open-standup-notes').click()
      await expect.poll(() => page.evaluate(() => window.__skillsIpcCalls)).toContainEqual({
        fn: 'openSkillFile',
        slug: 'standup-notes',
      })
    } finally {
      await rm(brokenFile, { force: true }).catch(() => {})
      await cleanupSkills(page, slugs)
    }
  })
})
