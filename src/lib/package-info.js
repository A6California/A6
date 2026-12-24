import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = fileURLToPath(new URL('../..', import.meta.url))

let cached = null

export function getPackageRoot() {
  return packageRoot
}

export function packageInfo() {
  if (!cached) {
    const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
    cached = { name: pkg.name, version: pkg.version, root: packageRoot, updateRepo: pkg.a6?.updateRepo || '', buildsRepo: pkg.a6?.buildsRepo || '' }
  }
  return cached
}
