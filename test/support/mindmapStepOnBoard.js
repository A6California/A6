/**
 * One of Em's mind map actions as the window runs it for her tool: a one-step
 * list with a `mindmap` step, on the real board. Answers as her tool reads it
 * (commitMindmapStep in server/agent-v2/tools/boardStep.js): the action's own
 * answer, or the reason the step was refused.
 */
import { executeEmCanvasAction } from '../../src/services/museCanvasActionExecutor.js'

export async function mindmapStepOnBoard(editor, action, params) {
  const operations = [{ id: 'mindmap', actionType: 'mindmap', params: { ...params, action } }]
  const { operationResults: [line] } = await executeEmCanvasAction(editor, 'batch', { goal: `Em: ${action}`, operations })
  return { action, success: line.success, ...(line.mindmap ?? { error: line.error }) }
}
