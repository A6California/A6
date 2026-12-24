import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * The agent policy an outside agent gets over MCP: a playbook sent as the
 * server instructions, and guides returned by `read_guide`. Versioned folders
 * under src/runtime/mcp-policy/ (see its README). `A6_MCP_POLICY` picks one;
 * `none` is the v0 baseline (one line, no guides).
 */

export const MCP_POLICY_DEFAULT = 'v1.8'
export const MCP_POLICY_NONE = 'none'
const BASELINE_INSTRUCTIONS = 'A6 is a local canvas. These tools act on a board open in an A6 window: call list_boards first, then read with observe_canvas or see_board, change with the canvas tools, and check with see_board.'
const ROOT = fileURLToPath(new URL('./mcp-policy/', import.meta.url))
const VERSION_PATTERN = /^v\d+\.\d+$/

/** Policy versions on disk, oldest first. */
export function listMcpPolicyVersions() {
  return readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && VERSION_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

/** The version `A6_MCP_POLICY` asks for, falling back to the default when it names no folder. */
export function resolveMcpPolicyVersion(env = process.env) {
  const asked = String(env.A6_MCP_POLICY || '').trim()
  if (asked === MCP_POLICY_NONE) return MCP_POLICY_NONE
  if (VERSION_PATTERN.test(asked) && existsSync(new URL(`./mcp-policy/${asked}/playbook.md`, import.meta.url))) return asked
  return MCP_POLICY_DEFAULT
}

/**
 * Load one version: `{ version, instructions, guides: { name: markdown } }`.
 * Read once per server start; the files are small.
 */
export function loadMcpPolicy(version = MCP_POLICY_DEFAULT) {
  if (version === MCP_POLICY_NONE) return { version, instructions: BASELINE_INSTRUCTIONS, guides: {} }
  const dir = new URL(`./mcp-policy/${version}/`, import.meta.url)
  const instructions = readFileSync(new URL('playbook.md', dir), 'utf8').trim()
  const guidesDir = new URL('guides/', dir)
  const guides = {}
  if (existsSync(guidesDir)) {
    for (const file of readdirSync(guidesDir).filter((name) => name.endsWith('.md')).sort()) {
      guides[file.slice(0, -3)] = readFileSync(new URL(file, guidesDir), 'utf8').trim()
    }
  }
  return { version, instructions, guides }
}
