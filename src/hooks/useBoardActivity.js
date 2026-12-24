import { useMemo, useSyncExternalStore } from 'react'
import { useReadyResults } from './useReadyBoards.js'
import {
  activeTurnBoardsSummary,
  subscribeTurnSummary,
  turnSummaryVersion,
} from '../services/emTurnThreads.js'
import {
  boardActivityVersion,
  buildBoardActivityMap,
  getBoardAttentionSnapshot,
  getRunningJobsSnapshot,
  hasOtherBoardAttention,
  subscribeBoardActivity,
} from '../services/emBoardActivity.js'

/**
 * Unified per-board activity for the navigation sidebar and top bar toggle:
 * merges finished background jobs, active client turns, board-away waits,
 * pending approvals, unread completions, and running background jobs.
 */
export function useBoardActivity() {
  const readyBoards = useReadyResults()
  const turnsVer = useSyncExternalStore(subscribeTurnSummary, turnSummaryVersion)
  const activityVer = useSyncExternalStore(subscribeBoardActivity, boardActivityVersion)

  return useMemo(() => {
    const activeTurns = activeTurnBoardsSummary()
    const { byBoard, attentionMap } = buildBoardActivityMap({
      readyBoards,
      activeTurns,
      attention: getBoardAttentionSnapshot(),
      runningJobs: getRunningJobsSnapshot(),
    })
    return {
      byBoard,
      attentionMap,
      hasOtherAttention: (currentSurfaceId) => hasOtherBoardAttention(byBoard, currentSurfaceId),
    }
    // turnsVer and activityVer trigger recomputation when external stores mutate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyBoards, turnsVer, activityVer])
}
