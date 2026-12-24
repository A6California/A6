import { useEffect } from 'react'

export const OPEN_EM_SIDEBAR_EVENT = 'a6:open-em-sidebar'
export const TOGGLE_EM_SIDEBAR_EVENT = 'a6:toggle-em-sidebar'

export function useOpenEmSidebarOnSignal(setSidebarOpen, setTab) {
  useEffect(() => {
    const onOpen = (event) => {
      setSidebarOpen?.(true)
      if (event.detail?.tab) setTab?.(event.detail.tab)
    }
    const onToggle = () => {
      setSidebarOpen?.((open) => !open)
    }
    window.addEventListener(OPEN_EM_SIDEBAR_EVENT, onOpen)
    window.addEventListener(TOGGLE_EM_SIDEBAR_EVENT, onToggle)
    return () => {
      window.removeEventListener(OPEN_EM_SIDEBAR_EVENT, onOpen)
      window.removeEventListener(TOGGLE_EM_SIDEBAR_EVENT, onToggle)
    }
  }, [setSidebarOpen, setTab])
}
