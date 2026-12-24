/* eslint-env node */
import { isProductionApiRuntime } from '../../../routes/api/utils/resolveRequestUserId.js'

export const RECIPE_AUTHORING_SKILL_ID = 'recipe-authoring'

export function isRecipeBetaFeatureEnabled() {
  return process.env.RECIPE_BETA_ENABLED === 'true' || process.env.RECIPE_BETA_ENABLED === '1'
}

export function getRecipeBetaEmails() {
  const configured =
    process.env.RECIPE_BETA_EMAILS
    || process.env.RECIPE_AUTHORING_BETA_EMAILS
    || process.env.EVAL_TESTER_EMAILS
    || ''
  return configured
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Whether daily canvas recipe skills and user recipe runs are allowed.
 *
 * - Production (`VERCEL_ENV=production`): requires RECIPE_BETA_ENABLED and allowlisted email.
 * - Preview/beta/local: if RECIPE_BETA_ENABLED is unset, any signed-in user with an email may use recipes (dev convenience).
 * - If RECIPE_BETA_ENABLED is set on preview, require allowlist (same as production).
 */
export function isRecipeBetaUser(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase()
  const allowlist = getRecipeBetaEmails()
  const featureEnabled = isRecipeBetaFeatureEnabled()

  if (isProductionApiRuntime()) {
    if (!featureEnabled) return false
    if (!allowlist.length) return false
    return Boolean(normalizedEmail) && allowlist.includes(normalizedEmail)
  }

  if (featureEnabled) {
    if (!allowlist.length) return Boolean(normalizedEmail)
    return Boolean(normalizedEmail) && allowlist.includes(normalizedEmail)
  }

  // Non-production deploys and local dev: open to any authenticated email unless explicitly locked down.
  return Boolean(normalizedEmail)
}

export function recipeBetaAccessError() {
  return {
    error: 'Recipe automations are in limited beta. This account is not on the tester allowlist yet.',
    code: 'RECIPE_BETA_REQUIRED',
  }
}
