import { chmod, mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { atomicWriteFile } from './atomic-write.js'

/**
 * Write a file that holds a key or a sign-in token.
 *
 * Only this account can read it (0600, in a 0700 folder) from the moment it
 * exists. No `.bak` copy is kept: a key the person removed must be gone from
 * disk, so the copy older builds left behind is deleted too.
 */
export async function writeSecretFile(file, contents) {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})
  await atomicWriteFile(file, contents, { keepBak: false, mode: 0o600 })
  await rm(`${file}.bak`, { force: true })
}
