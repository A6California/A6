import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { htmlToMarkdown, findArxivHtmlLink } from '../src/runtime/html-to-markdown.js'
import { READ_PAGE_SLICE_CHARS, runReadPage } from '../src/runtime/read-page.js'
import { listBoardSources, sourcesReadTurnLine } from '../src/vault/source-cache.js'
import { toolActivityLine } from '../shared/emToolActivity.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function htmlResponse(html, { url = 'https://example.org/page', contentType = 'text/html; charset=utf-8', status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: new Headers({ 'content-type': contentType }),
    text: async () => html,
  }
}

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return text.split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)))
}

describe('htmlToMarkdown', () => {
  it('converts headings, lists, tables, and quotes while stripping nav/footer/script noise', () => {
    const html = `
      <html><head>
        <title>Ignored title</title>
        <meta name="citation_title" content="Collaborative Thinking Study" />
      </head><body>
        <nav><a href="/home">Home</a><a href="/login">Sign in</a></nav>
        <article>
          <h1>Collaborative Thinking Study</h1>
          <p>Seventy-one students completed 48 sessions.</p>
          <h2>4 Results</h2>
          <ul><li>Higher evidence use</li><li>Fewer proposals</li></ul>
          <table>
            <tr><th>Metric</th><th>AI</th><th>No AI</th></tr>
            <tr><td>Evaluation</td><td>+0.42</td><td>0.00</td></tr>
          </table>
          <blockquote>Support evaluation without taking over initiative.</blockquote>
        </article>
        <script>window.__secret = "never"</script>
        <footer>License CC BY 4.0</footer>
      </body></html>
    `
    const parsed = htmlToMarkdown(html, 'https://arxiv.org/html/2612.03526v1')
    expect(parsed.title).toBe('Collaborative Thinking Study')
    expect(parsed.markdown).toContain('# Collaborative Thinking Study')
    expect(parsed.markdown).toContain('## 4 Results')
    expect(parsed.markdown).toContain('- Higher evidence use')
    expect(parsed.markdown).toContain('| Metric | AI | No AI |')
    expect(parsed.markdown).toContain('| Evaluation | +0.42 | 0.00 |')
    expect(parsed.markdown).toContain('> Support evaluation without taking over initiative.')
    expect(parsed.markdown).not.toContain('window.__secret')
    expect(parsed.markdown).not.toContain('Sign in')
    expect(parsed.sections.map((s) => s.title)).toEqual(['Collaborative Thinking Study', '4 Results'])
  })

  it('discovers arXiv HTML full-text link from an abstract page', () => {
    const absHtml = `
      <html><head><meta name="citation_title" content="Test Paper" /></head>
      <body>
        <main>
          <h1>Test Paper</h1>
          <a href="/pdf/2612.03526">View PDF</a>
          <a href="https://arxiv.org/html/2612.03526v1">HTML (experimental)</a>
          <p>Short abstract text.</p>
        </main>
      </body></html>
    `
    const parsed = htmlToMarkdown(absHtml, 'https://arxiv.org/abs/2612.03526')
    expect(findArxivHtmlLink('https://arxiv.org/abs/2612.03526', parsed.documentLinks))
      .toBe('https://arxiv.org/html/2612.03526v1')
  })
})

describe('runReadPage & board source cache', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('auto-follows arXiv /abs/ to /html/, caches full text, and jumps by section without refetching', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const longIntro = 'Intro detail about collaborative dialogue. '.repeat(520) // > 20,000 chars
    const absHtml = `<html><head><title>Paper Abs</title></head><body><main>
      <h1>Tracing Collaborative Knowledge</h1>
      <a href="https://arxiv.org/html/2612.03526v1">HTML (experimental)</a>
      <p>Short abstract only.</p>
    </main></body></html>`
    const fullHtml = `<html><head><meta name="citation_title" content="Tracing Collaborative Knowledge" /></head><body><article>
      <h1>Tracing Collaborative Knowledge</h1>
      <h2>1 Introduction</h2>
      <p>${longIntro}</p>
      <h2>4 Results</h2>
      <p>AI facilitation raised evidence use and evaluation while reducing learner proposals.</p>
      <h2>5 Limitations</h2>
      <p>Single-institution sample of 71 students; findings are associative, not causal.</p>
    </article></body></html>`

    const fetchedUrls = []
    const fetchImpl = async (url) => {
      fetchedUrls.push(url)
      if (url.includes('/abs/')) return htmlResponse(absHtml, { url })
      return htmlResponse(fullHtml, { url })
    }

    const first = await runReadPage(
      { url: 'https://arxiv.org/abs/2612.03526' },
      { vaultRoot: t.vault, surfaceId: 'daily-2026-12-04', fetchImpl, allowLoopback: true },
    )
    expect(first.ok).toBe(true)
    expect(first.followedFrom).toBe('https://arxiv.org/abs/2612.03526')
    expect(first.finalUrl).toBe('https://arxiv.org/html/2612.03526v1')
    expect(first.cached).toBe(false)
    expect(first.hasMore).toBe(true)
    expect(first.returnedChars).toBe(READ_PAGE_SLICE_CHARS)
    expect(first.bashPath).toBe('/canvases/sources/arxiv-org-html-2612-03526v1.md')
    expect(first.sections).toContain('## 4 Results')
    expect(first.sections).toContain('## 5 Limitations')
    expect(fetchedUrls).toEqual(['https://arxiv.org/abs/2612.03526', 'https://arxiv.org/html/2612.03526v1'])

    // Jumping straight to Limitations uses the cached file (0 new network calls).
    const sec = await runReadPage(
      { url: 'https://arxiv.org/html/2612.03526v1', section: 'Limitations' },
      { vaultRoot: t.vault, surfaceId: 'daily-2026-12-04', fetchImpl, allowLoopback: true },
    )
    expect(sec.ok).toBe(true)
    expect(sec.cached).toBe(true)
    expect(sec.matchedSection).toBe('5 Limitations')
    expect(sec.content).toContain('Single-institution sample of 71 students')
    expect(fetchedUrls).toHaveLength(2)

    const sources = await listBoardSources(t.vault, 'daily-2026-12-04')
    expect(sources).toHaveLength(1)
    expect(sources[0].raw).toContain('Untrusted web page text')
    const hint = await sourcesReadTurnLine(t.vault, 'daily-2026-12-04')
    expect(hint).toContain('/canvases/sources/arxiv-org-html-2612-03526v1.md')
  })

  it('refuses private/loopback URLs and explains PDF URLs cleanly', async () => {
    const blocked = await runReadPage({ url: 'http://127.0.0.1:7340/health' })
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toMatch(/Cannot read that URL/i)

    const pdf = await runReadPage(
      { url: 'https://arxiv.org/pdf/2612.03526' },
      {
        allowLoopback: true,
        fetchImpl: async (url) => htmlResponse('', { url, contentType: 'application/pdf' }),
      },
    )
    expect(pdf.ok).toBe(false)
    expect(pdf.error).toMatch(/PDF/i)
  })

  it('formats human trace lines for read_page', () => {
    expect(toolActivityLine('read_page', { url: 'https://arxiv.org/html/2612.03526v1' })).toBe('Reading arxiv.org.')
    expect(toolActivityLine('read_page', { url: 'https://www.arxiv.org/html/2612.03526v1', section: '4 Results' }))
      .toBe('Reading “4 Results” on arxiv.org.')
  })
})

describe('read_page end-to-end in local Em runtime', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('works without Capture pages enabled, mounts full Markdown in canvas_bash, and hints across turns', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)

    const longBody = 'Detailed study background. '.repeat(850)
    const paperHtml = `<html><head><meta name="citation_title" content="Paper Deep Read" /></head><body><article>
      <h1>Paper Deep Read</h1>
      <h2>1 Intro</h2>
      <p>${longBody}</p>
      <h2>5 Limitations</h2>
      <p>Limitation alpha: crossover order effects were small but nonzero (p = 0.08).</p>
    </article></body></html>`

    let fetchCount = 0
    const readPageFetch = async (url) => {
      fetchCount += 1
      return htmlResponse(paperHtml, { url })
    }

    let round = 0
    let turn2UserMsg = ''
    let bashStdout = ''
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      allowLoopback: true,
      readPageFetch,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages, tools }) => {
        round += 1
        const names = tools.map((item) => item.function.name)
        expect(names).toContain('read_page')
        // Capture pages setting is OFF by default — read_page still works out of the box!
        expect(names).not.toContain('capture_page')

        if (round === 1) {
          return {
            content: '',
            toolCalls: [{ id: 'rp-1', name: 'read_page', arguments: { url: 'https://arxiv.org/html/2612.03526v1' } }],
          }
        }
        if (round === 2) {
          return {
            content: '',
            toolCalls: [{
              id: 'cb-1',
              name: 'canvas_bash',
              arguments: { command: 'grep -n "Limitation alpha" /canvases/sources/arxiv-org-html-2612-03526v1.md' },
            }],
          }
        }
        if (round === 3) {
          const toolMsg = messages.findLast((m) => m.role === 'tool')
          bashStdout = JSON.parse(toolMsg.content).stdout || ''
          return { content: 'Read the full paper including Limitations.', toolCalls: [] }
        }
        turn2UserMsg = messages.findLast((m) => m.role === 'user')?.content || ''
        return { content: 'Still have the paper cached right here.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())

    const turn1 = await readSse(started.port, {
      userMessage: 'Read https://arxiv.org/html/2612.03526v1 and check Limitations',
      surfaceId: 'project-paper',
      canvasContext: { shapes: [] },
    })
    expect(fetchCount).toBe(1)
    expect(bashStdout).toContain('Limitation alpha: crossover order effects')
    // Zero canvas actions / screenshots placed on the board!
    expect(turn1.some((e) => e.type === 'action_request')).toBe(false)

    await readSse(started.port, {
      userMessage: 'What else did it say?',
      surfaceId: 'project-paper',
      canvasContext: { shapes: [] },
    })
    expect(turn2UserMsg).toContain('[Sources already read on this board')
    expect(turn2UserMsg).toContain('/canvases/sources/arxiv-org-html-2612-03526v1.md')
  })
})
