import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { atomicWriteFile, atomicWriteJson } from '../lib/atomic-write.js'
import { writeSecretFile } from '../lib/secret-file.js'
import { appDataPaths, defaultVaultPath, VAULT_FORMAT_VERSION, vaultPaths } from '../lib/paths.js'
import { stringifyToml } from '../lib/toml.js'
import { SKILLS_README } from '../vault/skills.js'

const VAULT_README = `# This is an A6 vault

This folder is the source of truth. You can \`ls\` it, zip it, and \`git init\` it.

\`\`\`
canvases/     daily, home, and project boards (JSON)
assets/       images, content-addressed
threads/      Em conversations (a comment pin's thread is <board>.pin-<id>.jsonl)
comments/     comment pins you drop on a board, one file per board
notes/        each board's notepad (markdown), one file per board
skills/       custom Markdown skills and built-in extensions Em loads
memory/       facts and episodes Em remembers
.a6/          vault format (model names only — never keys), schedules.json, and skills.json
\`\`\`

Start the app from the A6-local checkout:

\`\`\`
npx a6 serve --vault .
\`\`\`

Do not put API keys here. Keys live in OS app-data (\`secrets.toml\`).
SQLite is a rebuildable index outside this folder. If it disappears, \`a6 doctor --rebuild\` restores canvases and memory from these files.
`

export async function initVault(vaultRoot = defaultVaultPath(), ctx = {}) {
  const paths = vaultPaths(vaultRoot)
  const created = !existsSync(paths.config)
  const dirs = [
    paths.daily,
    paths.projects,
    paths.assets,
    paths.threads,
    paths.skillsDir,
    paths.memory,
    appDataPaths(vaultRoot, ctx.env, ctx.platform).view,
    appDataPaths(vaultRoot, ctx.env, ctx.platform).pending,
  ]
  for (const dir of dirs) await mkdir(dir, { recursive: true })

  if (!existsSync(paths.config)) {
    await atomicWriteFile(paths.config, stringifyToml({
      format_version: VAULT_FORMAT_VERSION,
      preferred_model: '',
    }, '# Vault format. Model NAMES only — never keys.'))
  }
  if (!existsSync(paths.readme)) {
    await atomicWriteFile(paths.readme, VAULT_README)
  }
  const skillsReadme = `${paths.skillsDir}/README.md`
  if (!existsSync(skillsReadme)) {
    await atomicWriteFile(skillsReadme, SKILLS_README)
  }
  if (!existsSync(paths.facts)) await atomicWriteFile(paths.facts, '')
  if (!existsSync(paths.episodes)) await atomicWriteFile(paths.episodes, '')
  if (!existsSync(paths.summaries)) await atomicWriteFile(paths.summaries, '')
  if (!existsSync(paths.skills)) await atomicWriteFile(paths.skills, '')
  if (!existsSync(paths.identity)) await atomicWriteJson(paths.identity, {})

  const secrets = appDataPaths(vaultRoot, ctx.env, ctx.platform).secrets
  if (!existsSync(secrets)) {
    await writeSecretFile(secrets, stringifyToml({
      openrouter_api_key: '',
      base_url: '',
    }, '# Keys stay in OS app-data. Never copy this file into the vault.'))
  }

  return { vaultRoot: paths.root, appData: appDataPaths(vaultRoot, ctx.env, ctx.platform).root, created }
}
