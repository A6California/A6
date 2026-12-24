import { z } from 'zod'
import { isCanvasSyncSurfaceId } from '../../../shared/museSurfaceIdentity.js'

export const SurfaceScopeSchema = z.object({
  userId: z.string().trim().min(1).max(200),
  surfaceId: z.string().trim().min(1).max(240).refine(
    (surfaceId) => !isCanvasSyncSurfaceId(surfaceId),
    'canvas-sync ids are not Em surface scopes',
  ),
}).strict()

export const UserScopeSchema = z.object({
  userId: z.string().trim().min(1).max(200),
}).strict()

export const ConnectScopeSchema = z.enum([
  'relationship',
  'current_surface',
  'workspace',
  'all',
  // Compatibility aliases for older traces and tool calls.
  'user',
  'surface',
])

export const WorkEventOriginSchema = z.union([
  z.literal('turn'),
  z.literal('watcher'),
  z.string().regex(/^recipe(?:-preview)?:[a-z0-9][a-z0-9._-]{0,159}$/i),
])

export function requireSurfaceScope(input) {
  return SurfaceScopeSchema.parse(input)
}

export function requireUserScope(input) {
  return UserScopeSchema.parse(input)
}

export function normalizeConnectScope(value) {
  const parsed = value == null ? 'all' : ConnectScopeSchema.parse(value)
  if (parsed === 'user') return 'relationship'
  if (parsed === 'surface') return 'current_surface'
  return parsed
}

export function requireWorkEventOrigin(value) {
  return WorkEventOriginSchema.parse(value)
}

export function includesRelationship(scope) {
  return scope === 'relationship' || scope === 'all'
}

export function includesCurrentSurface(scope) {
  return scope === 'current_surface' || scope === 'all'
}

export function includesWorkspace(scope) {
  return scope === 'workspace' || scope === 'all'
}
