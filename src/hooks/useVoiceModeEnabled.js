import { useEffect, useState } from 'react'
import { fetchEmStatus } from '../services/museLocalClient.js'

/** Live-synced Settings → Beta features → Voice mode flag (off by default). */
export function useVoiceModeEnabled(initialStatus = null) {
  const [enabled, setEnabled] = useState(initialStatus?.voiceMode === true)

  useEffect(() => {
    if (typeof initialStatus?.voiceMode === 'boolean') {
      setEnabled(initialStatus.voiceMode)
    }
  }, [initialStatus?.voiceMode])

  useEffect(() => {
    let active = true
    const refresh = () => {
      fetchEmStatus()
        .then((status) => {
          if (active) setEnabled(status?.voiceMode === true)
        })
        .catch(() => {})
    }
    refresh()
    window.addEventListener('a6:em-settings-changed', refresh)
    return () => {
      active = false
      window.removeEventListener('a6:em-settings-changed', refresh)
    }
  }, [])

  return enabled
}
