/**
 * Curated Lucide set for canvas icon primitives.
 *
 * Why Lucide: A6 already uses lucide-react for chrome (toolbar, sidebar,
 * project icons). Same 24px grid, 2px stroke, rounded caps — icons on the
 * board match the app. Single color is enough; we tint via `currentColor`.
 *
 * Loading: 36 named icons imported from individual lucide files (tree-shaken).
 * Do not `import * as Lucide` or use dynamicIconImports — that pulls the
 * whole catalog. Icon fonts are skipped: they block SVG export and color.
 *
 * UX: a 6×6 picker (36) is the right ceiling for a whiteboard stamp set.
 * FigJam / Miro ship a short grid first; search only pays off past ~100.
 */

import { CANVAS_ICON_IDS as ICON_ID_ORDER } from './canvasIconIds.js'
import Lightbulb, { __iconData as lightbulbData } from 'lucide-react/dist/esm/icons/lightbulb.mjs'
import Heart, { __iconData as heartData } from 'lucide-react/dist/esm/icons/heart.mjs'
import Star, { __iconData as starData } from 'lucide-react/dist/esm/icons/star.mjs'
import Flag, { __iconData as flagData } from 'lucide-react/dist/esm/icons/flag.mjs'
import Check, { __iconData as checkData } from 'lucide-react/dist/esm/icons/check.mjs'
import CircleAlert, { __iconData as circleAlertData } from 'lucide-react/dist/esm/icons/circle-alert.mjs'
import MessageCircle, { __iconData as messageCircleData } from 'lucide-react/dist/esm/icons/message-circle.mjs'
import Users, { __iconData as usersData } from 'lucide-react/dist/esm/icons/users.mjs'
import User, { __iconData as userData } from 'lucide-react/dist/esm/icons/user.mjs'
import Target, { __iconData as targetData } from 'lucide-react/dist/esm/icons/target.mjs'
import Clock, { __iconData as clockData } from 'lucide-react/dist/esm/icons/clock.mjs'
import Calendar, { __iconData as calendarData } from 'lucide-react/dist/esm/icons/calendar.mjs'
import FileText, { __iconData as fileTextData } from 'lucide-react/dist/esm/icons/file-text.mjs'
import Image, { __iconData as imageData } from 'lucide-react/dist/esm/icons/image.mjs'
import Link, { __iconData as linkData } from 'lucide-react/dist/esm/icons/link.mjs'
import Bookmark, { __iconData as bookmarkData } from 'lucide-react/dist/esm/icons/bookmark.mjs'
import Book, { __iconData as bookData } from 'lucide-react/dist/esm/icons/book.mjs'
import Folder, { __iconData as folderData } from 'lucide-react/dist/esm/icons/folder.mjs'
import ArrowRight, { __iconData as arrowRightData } from 'lucide-react/dist/esm/icons/arrow-right.mjs'
import ArrowUp, { __iconData as arrowUpData } from 'lucide-react/dist/esm/icons/arrow-up.mjs'
import Plus, { __iconData as plusData } from 'lucide-react/dist/esm/icons/plus.mjs'
import Search, { __iconData as searchData } from 'lucide-react/dist/esm/icons/search.mjs'
import Settings, { __iconData as settingsData } from 'lucide-react/dist/esm/icons/settings.mjs'
import Sparkles, { __iconData as sparklesData } from 'lucide-react/dist/esm/icons/sparkles.mjs'
import Palette, { __iconData as paletteData } from 'lucide-react/dist/esm/icons/palette.mjs'
import Pencil, { __iconData as pencilData } from 'lucide-react/dist/esm/icons/pencil.mjs'
import Camera, { __iconData as cameraData } from 'lucide-react/dist/esm/icons/camera.mjs'
import Play, { __iconData as playData } from 'lucide-react/dist/esm/icons/play.mjs'
import Home, { __iconData as homeData } from 'lucide-react/dist/esm/icons/house.mjs'
import Globe, { __iconData as globeData } from 'lucide-react/dist/esm/icons/globe.mjs'
import Zap, { __iconData as zapData } from 'lucide-react/dist/esm/icons/zap.mjs'
import Lock, { __iconData as lockData } from 'lucide-react/dist/esm/icons/lock.mjs'
import Tag, { __iconData as tagData } from 'lucide-react/dist/esm/icons/tag.mjs'
import MapPin, { __iconData as mapPinData } from 'lucide-react/dist/esm/icons/map-pin.mjs'
import Rocket, { __iconData as rocketData } from 'lucide-react/dist/esm/icons/rocket.mjs'
import Brain, { __iconData as brainData } from 'lucide-react/dist/esm/icons/brain.mjs'

/** Lucide viewBox — icons scale from this grid. */
export const CANVAS_ICON_VIEWBOX = 24

const ICONS = [
  { id: 'lightbulb', label: 'Idea', Icon: Lightbulb, node: lightbulbData.node },
  { id: 'heart', label: 'Heart', Icon: Heart, node: heartData.node },
  { id: 'star', label: 'Star', Icon: Star, node: starData.node },
  { id: 'flag', label: 'Flag', Icon: Flag, node: flagData.node },
  { id: 'check', label: 'Check', Icon: Check, node: checkData.node },
  { id: 'circle-alert', label: 'Alert', Icon: CircleAlert, node: circleAlertData.node },
  { id: 'message-circle', label: 'Chat', Icon: MessageCircle, node: messageCircleData.node },
  { id: 'users', label: 'People', Icon: Users, node: usersData.node },
  { id: 'user', label: 'Person', Icon: User, node: userData.node },
  { id: 'target', label: 'Target', Icon: Target, node: targetData.node },
  { id: 'clock', label: 'Time', Icon: Clock, node: clockData.node },
  { id: 'calendar', label: 'Date', Icon: Calendar, node: calendarData.node },
  { id: 'file-text', label: 'File', Icon: FileText, node: fileTextData.node },
  { id: 'image', label: 'Image', Icon: Image, node: imageData.node },
  { id: 'link', label: 'Link', Icon: Link, node: linkData.node },
  { id: 'bookmark', label: 'Bookmark', Icon: Bookmark, node: bookmarkData.node },
  { id: 'book', label: 'Book', Icon: Book, node: bookData.node },
  { id: 'folder', label: 'Folder', Icon: Folder, node: folderData.node },
  { id: 'arrow-right', label: 'Right', Icon: ArrowRight, node: arrowRightData.node },
  { id: 'arrow-up', label: 'Up', Icon: ArrowUp, node: arrowUpData.node },
  { id: 'plus', label: 'Plus', Icon: Plus, node: plusData.node },
  { id: 'search', label: 'Search', Icon: Search, node: searchData.node },
  { id: 'settings', label: 'Settings', Icon: Settings, node: settingsData.node },
  { id: 'sparkles', label: 'Sparkle', Icon: Sparkles, node: sparklesData.node },
  { id: 'palette', label: 'Color', Icon: Palette, node: paletteData.node },
  { id: 'pencil', label: 'Draw', Icon: Pencil, node: pencilData.node },
  { id: 'camera', label: 'Photo', Icon: Camera, node: cameraData.node },
  { id: 'play', label: 'Play', Icon: Play, node: playData.node },
  { id: 'home', label: 'Home', Icon: Home, node: homeData.node },
  { id: 'globe', label: 'Globe', Icon: Globe, node: globeData.node },
  { id: 'zap', label: 'Energy', Icon: Zap, node: zapData.node },
  { id: 'lock', label: 'Lock', Icon: Lock, node: lockData.node },
  { id: 'tag', label: 'Tag', Icon: Tag, node: tagData.node },
  { id: 'map-pin', label: 'Place', Icon: MapPin, node: mapPinData.node },
  { id: 'rocket', label: 'Launch', Icon: Rocket, node: rocketData.node },
  { id: 'brain', label: 'Think', Icon: Brain, node: brainData.node },
]

const ALIASES = {
  idea: 'lightbulb',
  chat: 'message-circle',
  message: 'message-circle',
  people: 'users',
  person: 'user',
  alert: 'circle-alert',
  warning: 'circle-alert',
  file: 'file-text',
  document: 'file-text',
  date: 'calendar',
  time: 'clock',
  pin: 'map-pin',
  place: 'map-pin',
  energy: 'zap',
  think: 'brain',
  launch: 'rocket',
  color: 'palette',
  draw: 'pencil',
  photo: 'camera',
}

export const CANVAS_ICONS = ICONS
export { ICON_ID_ORDER as CANVAS_ICON_IDS }

const BY_ID = new Map(ICONS.map((icon) => [icon.id, icon]))

export function normalizeCanvasIconId(name) {
  if (!name) return 'lightbulb'
  const key = String(name).trim().toLowerCase().replace(/[_\s]+/g, '-')
  return ALIASES[key] || (BY_ID.has(key) ? key : 'lightbulb')
}

export function resolveCanvasIcon(name) {
  return BY_ID.get(normalizeCanvasIconId(name)) || BY_ID.get('lightbulb')
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
}

/**
 * Serialize a Lucide iconNode to SVG child markup (no wrapping svg).
 * @param {Array<[string, Record<string, string>]>} node
 */
export function iconNodeToSvgInner(node) {
  if (!Array.isArray(node)) return ''
  return node
    .map(([tag, attrs]) => {
      if (!tag || !attrs) return ''
      const parts = []
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'key' || value == null) continue
        parts.push(`${key}="${escapeAttr(value)}"`)
      }
      return `<${tag} ${parts.join(' ')}/>`
    })
    .filter(Boolean)
    .join('')
}

export function canvasIconSvgInner(name) {
  return iconNodeToSvgInner(resolveCanvasIcon(name).node)
}
