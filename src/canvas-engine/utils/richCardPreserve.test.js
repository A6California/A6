import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { compileChanges } from '../../../server/agent-v2/tools/changeBoard.js'
import { buildSceneGraph } from '../../../server/agent-v2/scene/sceneContract.js'
import { readShapeText } from '../../../server/agent-v2/tools/readShapeContent.js'
import { compactShape } from '../../runtime/canvas-bash-script.js'
import { preserveRichCardHtml } from './richRewrite.js'
import { richCardMarkdownForShape, richHtmlToMarkdown } from './richCardMarkdown.js'

const KANBAN_HTML = '<h3>Custom Cart Wrap &amp; Signage</h3><p>Finalize UV-resistant vinyl wrap and rooftop signage.</p>'
const TABLE_HTML = [
  '<h3>Expense Category Summary</h3>',
  '<table><thead><tr>',
  '<th style="text-align:left">Category</th>',
  '<th style="text-align:right">Count</th>',
  '<th style="text-align:right">Subtotal</th>',
  '<th style="text-align:right">% of Total</th>',
  '</tr></thead><tbody>',
  '<tr><td style="text-align:left">Travel</td><td style="text-align:right">3</td><td style="text-align:right">$793.00</td><td style="text-align:right">71.8%</td></tr>',
  '<tr><td style="text-align:left">Meals &amp; Dining</td><td style="text-align:right">2</td><td style="text-align:right">$311.50</td><td style="text-align:right">28.2%</td></tr>',
  '<tr><td style="text-align:left"><strong>Total</strong></td><td style="text-align:right"><strong>5</strong></td><td style="text-align:right"><strong>$1,104.50</strong></td><td style="text-align:right"><strong>100.0%</strong></td></tr>',
  '</tbody></table>',
].join('')

async function runChangeBoard(changes) {
  let seq = 0
  const compiled = compileChanges(
    { changes },
    { shapes: useCanvasStore.getState().shapes, newId: () => `em-${++seq}` },
  )
  expect(compiled.error).toBeUndefined()
  const result = await executeEmCanvasAction(createCanvasAdapter(null), 'batch', {
    batch: { id: 'tx', operations: compiled.operations },
  })
  return { compiled, result }
}

describe('rich card Markdown serialization on Em read paths', () => {
  it('serializes card headings and tables as Markdown in scene, open.json, and observe_canvas reads', () => {
    const kanban = {
      id: 'k1',
      type: 'note',
      x: 0,
      y: 0,
      w: 280,
      h: 180,
      props: { variant: 'card', content: 'Custom Cart Wrap & Signage Finalize...', htmlContent: KANBAN_HTML },
    }
    const tableCard = {
      id: 't1',
      type: 'note',
      x: 320,
      y: 0,
      w: 440,
      h: 240,
      props: { variant: 'card', content: 'Expense Category Summary Category Count...', htmlContent: TABLE_HTML },
    }
    const sticky = {
      id: 's1',
      type: 'note',
      x: 800,
      y: 0,
      w: 240,
      h: 240,
      props: { variant: 'sticky', content: 'Quick thought', htmlContent: '<p>Quick thought</p>' },
    }
    const scene = buildSceneGraph({ shapes: { k1: kanban, t1: tableCard, s1: sticky } })
    const kScene = scene.shapes.find((s) => s.id === 'k1')
    const tScene = scene.shapes.find((s) => s.id === 't1')
    const sScene = scene.shapes.find((s) => s.id === 's1')

    expect(kScene.content).toContain('### Custom Cart Wrap & Signage')
    expect(tScene.content).toContain('### Expense Category Summary')
    expect(tScene.content).toContain('| Category | Count | Subtotal | % of Total |')
    expect(tScene.content).toContain('| Travel | 3 | $793.00 | 71.8% |')
    expect(sScene.content).toBe('Quick thought')

    expect(compactShape(kanban).text).toContain('### Custom Cart Wrap & Signage')
    expect(compactShape(tableCard).text).toContain('| Category | Count | Subtotal | % of Total |')
    expect(compactShape(tableCard).text).toContain('| :--- | ---: | ---: | ---: |')
    expect(compactShape(sticky).text).toBe('Quick thought')

    expect(readShapeText(kanban, { shown: true }).content).toContain('### Custom Cart Wrap & Signage')
    expect(readShapeText(tableCard, { shown: true }).content).toContain('| Travel | 3 | $793.00 | 71.8% |')
    expect(richCardMarkdownForShape(sticky)).toBeNull()
    expect(richHtmlToMarkdown(TABLE_HTML)).toContain('| **Total** | **5** | **$1,104.50** | **100.0%** |')
  })
})

describe('change_board updates preserve rich card headings and tables', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('preserves <h3> titles on single and bulk Owner updates sent as plain text or partial Markdown (A1-1)', async () => {
    const store = useCanvasStore.getState()
    store.addShape({
      id: 'card-1',
      type: 'note',
      x: 0,
      y: 0,
      w: 280,
      h: 180,
      props: { variant: 'card', content: 'Custom Cart Wrap & Signage', htmlContent: KANBAN_HTML },
    })
    store.addShape({
      id: 'card-2',
      type: 'note',
      x: 320,
      y: 0,
      w: 280,
      h: 180,
      props: { variant: 'card', content: 'Permit Filing', htmlContent: '<h3>Permit Filing</h3><p>Submit health department application.</p>' },
    })

    const { compiled } = await runChangeBoard([
      {
        op: 'update',
        id: 'card-1',
        text: 'Custom Cart Wrap & Signage\nFinalize UV-resistant vinyl wrap and rooftop signage.\n\nOwner: Luca (Brand)',
      },
      {
        op: 'update',
        id: 'card-2',
        text: 'Permit Filing\nSubmit health department application.\n\n**Owner:** Maya (Ops)',
      },
    ])

    expect(compiled.operations[0].params.config.htmlContent).toContain('<h3>Custom Cart Wrap &amp; Signage</h3>')
    expect(compiled.operations[1].params.config.htmlContent).toContain('<h3>Permit Filing</h3>')

    const c1 = useCanvasStore.getState().shapes['card-1'].props
    const c2 = useCanvasStore.getState().shapes['card-2'].props
    expect(c1.htmlContent).toBe(
      '<h3>Custom Cart Wrap &amp; Signage</h3><p>Finalize UV-resistant vinyl wrap and rooftop signage.</p><p>Owner: Luca (Brand)</p>',
    )
    expect(c1.content).toContain('Owner: Luca (Brand)')
    expect(c2.htmlContent).toBe(
      '<h3>Permit Filing</h3><p>Submit health department application.</p><p><strong>Owner:</strong> Maya (Ops)</p>',
    )
  })

  it('preserves a real <table> when updating numbers via Markdown pipe table (A5-2)', async () => {
    useCanvasStore.getState().addShape({
      id: 'tbl-1',
      type: 'note',
      x: 0,
      y: 0,
      w: 440,
      h: 240,
      props: { variant: 'card', content: 'Expense Category Summary', htmlContent: TABLE_HTML },
    })

    await runChangeBoard([{
      op: 'update',
      id: 'tbl-1',
      text: [
        'Expense Category Summary',
        '',
        '| Category | Count | Subtotal | % of Total |',
        '| :--- | ---: | ---: | ---: |',
        '| Travel | 3 | $843.00 | 73.0% |',
        '| Meals & Dining | 2 | $311.50 | 27.0% |',
      ].join('\n'),
    }])

    const props = useCanvasStore.getState().shapes['tbl-1'].props
    expect(props.htmlContent).toContain('<h3>Expense Category Summary</h3>')
    expect(props.htmlContent).toContain('<table><thead><tr>')
    expect(props.htmlContent).toContain('$843.00')
    expect(props.htmlContent).toContain('73.0%')
  })

  it('reconstructs a real <table> when updating numbers via plain space-separated rows matching the header (A5-2)', async () => {
    useCanvasStore.getState().addShape({
      id: 'tbl-2',
      type: 'note',
      x: 0,
      y: 0,
      w: 440,
      h: 240,
      props: { variant: 'card', content: 'Expense Category Summary', htmlContent: TABLE_HTML },
    })

    await runChangeBoard([{
      op: 'update',
      id: 'tbl-2',
      text: [
        'Expense Category Summary',
        'Category Count Subtotal % of Total',
        'Travel 3 $843.00 73.0%',
        'Meals & Dining 2 $311.50 27.0%',
        'Total 5 $1,154.50 100.0%',
        'Updated after hotel rebooking.',
      ].join('\n'),
    }])

    const props = useCanvasStore.getState().shapes['tbl-2'].props
    expect(props.htmlContent).toContain('<h3>Expense Category Summary</h3>')
    expect(props.htmlContent).toContain('<table><thead><tr><th style="text-align:left">Category</th>')
    expect(props.htmlContent).toContain('<td style="text-align:left">Meals &amp; Dining</td><td style="text-align:right">2</td><td style="text-align:right">$311.50</td><td style="text-align:right">27.0%</td>')
    expect(props.htmlContent).toContain('<strong>Total</strong>')
    expect(props.htmlContent).toContain('<strong>$1,154.50</strong>')
    expect(props.htmlContent).toContain('</table><p>Updated after hotel rebooking.</p>')
  })

  it('still clears stale htmlContent on a genuinely different plain-text rewrite (A6-324 / A6-355)', async () => {
    const store = useCanvasStore.getState()
    store.addShape({
      id: 'sticky-1',
      type: 'note',
      x: 0,
      y: 0,
      w: 240,
      h: 240,
      props: {
        variant: 'sticky',
        content: 'Old bullet',
        htmlContent: '<p><strong>Old bullet</strong></p>',
      },
    })
    store.addShape({
      id: 'card-3',
      type: 'note',
      x: 300,
      y: 0,
      w: 280,
      h: 180,
      props: {
        variant: 'card',
        content: 'Old heading',
        htmlContent: KANBAN_HTML,
      },
    })

    await runChangeBoard([
      { op: 'update', id: 'sticky-1', text: 'Completely different sticky thought.' },
      { op: 'update', id: 'card-3', text: 'Brand new unrelated single-line note.' },
    ])

    expect(useCanvasStore.getState().shapes['sticky-1'].props).toMatchObject({
      content: 'Completely different sticky thought.',
      htmlContent: '',
    })
    expect(useCanvasStore.getState().shapes['card-3'].props).toMatchObject({
      content: 'Brand new unrelated single-line note.',
      htmlContent: '',
    })
    expect(preserveRichCardHtml(TABLE_HTML, 'Scratchpad note about lunch')).toBeNull()
  })
})
