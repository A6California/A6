import { describe, expect, it } from 'vitest'
import { normalizeAuthoredRichHtml, normalizeRichHtml } from './normalizeRichHtml.js'
import { stripToStickyHtml } from './stickyRichness.js'
import { safeColor, sanitizeRichHtml } from './sanitizeRichHtml.js'

/** No tag or attribute that can run script, load a resource, or leave the page. */
function expectInert(html) {
  expect(html).not.toMatch(/<\s*(script|img|iframe|object|embed|svg|math|style|link|meta|base|form|video|audio|template)\b/i)
  expect(html).not.toMatch(/<[^>]*\son[a-z]+\s*=/i)
  expect(html).not.toMatch(/<[^>]*(javascript|vbscript|data):/i)
  expect(html).not.toMatch(/<[^>]*url\s*\(/i)
}

describe('sanitizeRichHtml', () => {
  it('leaves what the editor writes exactly as it is', () => {
    const written = [
      '<p>Plain <strong>bold</strong> <em>it</em> <u>u</u> <s>s</s> <code>c</code></p>',
      '<h1>One</h1><h2>Two</h2><h3>Three</h3>',
      '<ul><li><p>a</p></li><li><p>b</p></li></ul><ol start="3"><li><p>c</p></li></ol>',
      '<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>done</p></div></li></ul>',
      '<p><mark data-color="#FFE066" style="background-color: #FFE066; color: inherit">hi</mark> <span style="color: rgb(220, 38, 38)">red</span></p>',
      '<p style="text-align: center">mid</p><blockquote><p>q</p></blockquote><hr><pre><code>x &lt; y</code></pre>',
      '<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://a6.inc/x?a=1&amp;b=2">link</a> <a href="mailto:hi@a6.inc">mail</a></p>',
      '<table class="a6-table"><thead><tr><th colspan="2" style="text-align:right"><p>h</p></th></tr></thead><tbody><tr><td><p>1</p></td><td><p>2</p></td></tr></tbody></table>',
      '<p>a<br>b&nbsp;c &amp; d</p><p></p>',
    ]
    for (const html of written) {
      expect(sanitizeRichHtml(html)).toBe(html)
      expect(normalizeAuthoredRichHtml(html)).toBe(html)
    }
  })

  it('takes out everything that can run or load', () => {
    const hostile = [
      '<p>hello <img src=x onerror="fetch(`/api/muse/keys`)"></p>',
      '<p onclick="steal()">x</p><p ONMOUSEOVER=steal()>y</p>',
      '<script>steal()</script><p>after</p>',
      '<p>a</p><script>steal()',
      '<svg><script>steal()</script></svg><math><mi xlink:href="javascript:steal()">x</mi></math>',
      '<iframe srcdoc="<script>steal()</script>"></iframe><object data="x"></object><embed src="x">',
      '<a href="javascript:steal()">a</a><a href=" javascript:steal()">b</a><a href="&#106;avascript:steal()">c</a><a href="data:text/html,<script>steal()</script>">d</a>',
      '<a href="//evil.example">e</a><a href="/a6-asset/evil">f</a>',
      '<style>@import url(https://evil.example/x.css)</style><link rel="stylesheet" href="https://evil.example/x.css">',
      '<p style="background: url(https://evil.example/?d=secret)">x</p><p style="background:&#117;rl(x)">y</p><p style="position:fixed;inset:0;z-index:9">z</p>',
      '<p><!-- <img src=x onerror=steal()> --></p><![CDATA[<img src=x onerror=steal()>]]>',
      '<img src=x onerror=steal() ',
      '<<img src=x onerror=steal()>>',
      '<form action="https://evil.example"><input name="key"><button>go</button></form>',
      '<textarea><img src=x onerror=steal()></textarea><title><img src=x onerror=steal()></title>',
      '<meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/">',
    ]
    for (const html of hostile) {
      for (const cleaned of [sanitizeRichHtml(html), normalizeRichHtml(html), normalizeAuthoredRichHtml(html), stripToStickyHtml(html)]) {
        expectInert(cleaned)
      }
    }
  })

  it('keeps the words of what it drops, and a real link', () => {
    expect(sanitizeRichHtml('<p>hello <font color="red">there</font> <img src="x">friend</p>')).toBe('<p>hello there friend</p>')
    expect(sanitizeRichHtml('<a href="https://ok.example/p" onclick="x()">go</a>')).toBe('<a href="https://ok.example/p">go</a>')
    expect(sanitizeRichHtml('<a href="javascript:x()">go</a>')).toBe('<a>go</a>')
    expect(sanitizeRichHtml('<p style="color: red; position: fixed; background: url(x)">x</p>')).toBe('<p style="color: red">x</p>')
    // Text inside a quoted attribute stays text: re-quoted, it cannot close the attribute or the tag.
    expect(sanitizeRichHtml('<p title="</p><img src=x onerror=steal()>">x</p>')).toBe('<p title="&lt;/p&gt;&lt;img src=x onerror=steal()&gt;">x</p>')
    expect(sanitizeRichHtml(`<p title='a"b'>x</p>`)).toBe('<p title="a&quot;b">x</p>')
    expect(sanitizeRichHtml('2 < 3 and <3')).toBe('2 &lt; 3 and &lt;3')
    expect(sanitizeRichHtml('no tags at all & fine')).toBe('no tags at all & fine')
    expect(sanitizeRichHtml(null)).toBe('')
    // A form control other than a task checkbox is not text.
    expect(sanitizeRichHtml('<input type="text" value="x"><input type="checkbox">')).toBe('<input type="checkbox">')
  })

  it('preserves research citation fragment links and src-N ids while stripping arbitrary ids and hashes', () => {
    const html = '<p><a href="#src-1" title="Paper 1">1</a><a href="#evil">bad</a><a href="#javascript:alert(1)">js</a></p><ol><li id="src-1">Ref</li><li id="app">Other</li></ol>'
    expect(sanitizeRichHtml(html)).toBe('<p><a href="#src-1" title="Paper 1">1</a><a>bad</a><a>js</a></p><ol><li id="src-1">Ref</li><li>Other</li></ol>')
  })

  it('gives the same answer the second time (cache)', () => {
    const html = '<p onclick="x()">again</p>'
    expect(sanitizeRichHtml(html)).toBe('<p>again</p>')
    expect(sanitizeRichHtml(html)).toBe('<p>again</p>')
  })
})

describe('safeColor', () => {
  it('passes colours and replaces anything else', () => {
    for (const ok of ['#fff', '#FFE066', '#11223344', 'rgb(1, 2, 3)', 'rgba(0,0,0,0.85)', 'hsl(120deg 50% 50%)', 'red', 'transparent']) {
      expect(safeColor(ok, 'x')).toBe(ok)
    }
    for (const bad of ['#fff"><img src=x onerror=steal()>', 'url(https://evil.example)', 'red; background: url(x)', 'expression(steal())', '', null, '#fff" onload="steal()']) {
      expect(safeColor(bad, '#FFE066')).toBe('#FFE066')
    }
  })
})
