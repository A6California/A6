/**
 * Comment tool icon: Lucide's message-circle with a small four-point spark
 * inside, so the toolbar says "talk to Em here", not only "leave a note".
 *
 * Built with createLucideIcon so it takes the same size / strokeWidth props
 * and draws on the same 24px grid and stroke as the rest of the toolbar.
 */
import { createLucideIcon } from 'lucide-react'

export const MessageCircleSpark = createLucideIcon('message-circle-spark', [
  ['path', { d: 'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719', key: 'bubble' }],
  ['path', { d: 'M12 7.8c.45 2.85 1.35 3.75 4.2 4.2-2.85.45-3.75 1.35-4.2 4.2-.45-2.85-1.35-3.75-4.2-4.2 2.85-.45 3.75-1.35 4.2-4.2z', key: 'spark' }],
])
