/**
 * The "Apply these changes?" card for an outside agent (A6-631). The runtime
 * holds an MCP call that would delete several of your items
 * (src/runtime/bulk-approval.js, the same rule as Em) and sends the card to
 * this window as an `mcp_approval` event (src/services/boardLink.js). Apply or
 * Cancel answers the runtime the same way Em's card does.
 */
import { create } from 'zustand'
import { answerApproval } from './museLocalClient.js'

export const MCP_APPROVAL_EVENT = 'mcp_approval'

export const useMcpApproval = create(() => ({ approval: null }))

/** One `mcp_approval` event for this window: a new card, or the end of one. */
export function takeMcpApprovalEvent(event) {
  if (event?.step === 'approval_request') {
    const { type: _type, step: _step, windowId: _windowId, ...approval } = event
    useMcpApproval.setState({ approval })
    return
  }
  if (event?.step === 'approval_settled' && useMcpApproval.getState().approval?.approvalId === event.approvalId) {
    useMcpApproval.setState({ approval: null })
  }
}

export async function answerMcpApproval(approved) {
  const current = useMcpApproval.getState().approval
  if (!current) return
  useMcpApproval.setState({ approval: null })
  await answerApproval(current.approvalId, approved === true).catch(() => {})
}

/** The board went away: a card for it can no longer be answered here. */
export function clearMcpApproval(surfaceId) {
  if (useMcpApproval.getState().approval?.surfaceId === surfaceId) useMcpApproval.setState({ approval: null })
}
