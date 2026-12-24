import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useToast } from '../contexts/ToastContext.jsx'
import { fetchReadyBoards, subscribeEmEvents } from '../services/museRuntimeEvents.js'
import { isBoardRoute, surfaceHref } from '../../shared/surfaceRoute.js'
import { browserNotificationFor, inAppCheckInNotice } from '../services/museJobDelivery.js'
import {
  applyBoardActivityEvent,
  inAppTurnNotice,
  isTurnNotifyEvent,
  markBoardViewed,
  surfaceIdFromPath,
  turnAttentionText,
} from '../services/emBoardActivity.js'

function showBrowserNotification(note, navigate) {
  if (!note) return
  try {
    const notification = new Notification(note.title, { body: note.body, tag: note.tag })
    notification.onclick = () => {
      window.focus()
      navigate(note.route)
      notification.close()
    }
  } catch { /* some browsers only allow notifications from a service worker */ }
}

function browserTurnNotification(event, { desktop, permission, hidden, onBoard }) {
  if (!isTurnNotifyEvent(event) || desktop || permission !== 'granted') return null
  if (onBoard && !hidden) return null
  const text = turnAttentionText(event)
  if (!text) return null
  const route = event.href || surfaceHref(event.surfaceId)
  if (!isBoardRoute(route)) return null
  return { ...text, route, tag: `a6-turn-${event.surfaceId}-${event.reason || event.type}` }
}

export const TURN_DONE_COOLDOWN_MS = 5_000

function clearSurfaceTags(tags, surfaceId, reason = null) {
  if (!surfaceId) return
  if (reason) {
    tags.delete(`a6-turn-${surfaceId}-${reason}`)
    return
  }
  const prefix = `a6-turn-${surfaceId}-`
  for (const tag of [...tags.keys()]) {
    if (tag.startsWith(prefix)) tags.delete(tag)
  }
}

function shouldAnnounceTurnNotice(tags, event, turnNotice, now = Date.now()) {
  if (!turnNotice) return false
  if (event?.type === 'turn_done') {
    const eventId = event.turnId || event.eventId || event.id || null
    if (eventId) {
      const key = `${turnNotice.tag}-${eventId}`
      if (tags.has(key)) return false
      tags.set(key, now)
      return true
    }
    const lastAt = tags.get(turnNotice.tag)
    if (lastAt != null && now - lastAt < TURN_DONE_COOLDOWN_MS) return false
    tags.set(turnNotice.tag, now)
    return true
  }
  if (tags.has(turnNotice.tag)) return false
  tags.set(turnNotice.tag, now)
  return true
}

/**
 * App-wide arrival moments for background work and Em turns on other boards:
 * - keeps the unified board activity store in sync with runtime events;
 * - clears unread completion dots when the person visits a board;
 * - shows one quiet top-center notice with an Open action when another board's
 *   turn is waiting to land, needs approval, or finished;
 * - in a plain browser, fires a system notification if already allowed;
 * - in the Mac app, opens the board when the person clicks a native notification.
 */
export function useJobArrivalShell() {
  const navigate = useNavigate()
  const location = useLocation()
  const { showToast } = useToast()
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname
  const reminded = useRef(false)
  const announcedTurnTags = useRef(new Map())

  useEffect(() => {
    const surfaceId = surfaceIdFromPath(location.pathname)
    if (surfaceId) {
      markBoardViewed(surfaceId)
      clearSurfaceTags(announcedTurnTags.current, surfaceId, null)
    }
  }, [location.pathname])

  useEffect(() => {
    if (reminded.current) return
    reminded.current = true
    fetchReadyBoards({ launch: true })
      .then(({ reminder }) => {
        if (!reminder?.text) return
        showToast({
          title: reminder.text,
          variant: 'info',
          duration: 12_000,
          action: reminder.href && reminder.href !== pathRef.current
            ? { label: 'Open', onClick: () => navigate(reminder.href) }
            : null,
        })
      })
      .catch(() => {})
  }, [navigate, showToast])

  useEffect(() => subscribeEmEvents((event) => {
    const openBoard = surfaceIdFromPath(pathRef.current)
    applyBoardActivityEvent(event, { openBoard })
    if (event.type === 'turn_attention_cleared') {
      clearSurfaceTags(announcedTurnTags.current, event.surfaceId, event.reason || null)
      return
    }
    if (event.type === 'turn_done') {
      clearSurfaceTags(announcedTurnTags.current, event.surfaceId, 'board_wait')
      clearSurfaceTags(announcedTurnTags.current, event.surfaceId, 'approval')
    }
    const onBoard = pathRef.current === surfaceHref(event.surfaceId)
    const hidden = document.visibilityState === 'hidden'
    const desktop = Boolean(window.a6Desktop)
    const permission = typeof Notification === 'function' ? Notification.permission : 'unsupported'

    const checkIn = inAppCheckInNotice(event, {
      desktop,
      focused: typeof document.hasFocus === 'function' ? document.hasFocus() : true,
      onBoard,
    })
    if (checkIn && !hidden) {
      showToast({
        title: checkIn.title,
        message: checkIn.body.replace(/\n/g, ' '),
        variant: 'info',
        duration: 60_000,
        action: checkIn.route ? { label: 'Open board', onClick: () => navigate(checkIn.route) } : null,
      })
    }

    const turnNotice = inAppTurnNotice(event, { onBoard, hidden })
    if (shouldAnnounceTurnNotice(announcedTurnTags.current, event, turnNotice)) {
      showToast({
        title: turnNotice.title,
        message: turnNotice.body,
        variant: 'info',
        duration: 10_000,
        action: { label: 'Open', onClick: () => navigate(turnNotice.route) },
      })
    }

    if (event.type === 'job_ready') {
      showBrowserNotification(browserNotificationFor(event, { desktop, permission, hidden, onBoard }), navigate)
      return
    }
    showBrowserNotification(browserTurnNotification(event, { desktop, permission, hidden, onBoard }), navigate)
  }), [navigate, showToast])

  useEffect(() => window.a6Desktop?.onOpenRoute?.((route) => {
    if (isBoardRoute(route)) navigate(route)
  }), [navigate])
}
