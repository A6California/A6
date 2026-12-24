import { randomBytes } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { copyFile, mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * A scratch name no one else has. It ends in `.tmp`, so every listing that
 * skips `.tmp` files skips it.
 */
function scratchName(filePath) {
  return `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
}

/**
 * Keep the bytes being replaced as `<file>.bak`.
 *
 * A vault can come from someone else (a zip, a git clone), and it may carry a
 * `<file>.bak` that is a symlink to a file outside the vault. Copying straight
 * onto that name would write through the link. So the copy goes to a fresh
 * name that must not exist, then takes the `.bak` name by rename, which
 * replaces a link and never follows it.
 */
async function keepBackup(filePath) {
  const scratch = scratchName(`${filePath}.bak`)
  try {
    await copyFile(filePath, scratch, constants.COPYFILE_EXCL)
    await rename(scratch, `${filePath}.bak`)
  } catch (error) {
    await rm(scratch, { force: true })
    throw error
  }
}

/**
 * Write a file so a reader sees the old bytes or the new ones, never half.
 *
 * `mode` sets the file's permissions from the moment it exists (0o600 for a
 * file that holds a key). The scratch file is opened with "must not exist",
 * so a planted link under that name is refused, not written through.
 */
export async function atomicWriteFile(filePath, contents, { keepBak = true, mode } = {}) {
  await mkdir(dirname(filePath), { recursive: true })
  if (keepBak && existsSync(filePath)) await keepBackup(filePath)
  const tmp = scratchName(filePath)
  const fh = await open(tmp, 'wx', mode ?? 0o666)
  try {
    if (Buffer.isBuffer(contents)) {
      await fh.writeFile(contents)
    } else {
      await fh.writeFile(contents, 'utf8')
    }
    await fh.sync()
  } catch (error) {
    await fh.close()
    await rm(tmp, { force: true })
    throw error
  }
  await fh.close()
  try {
    await rename(tmp, filePath)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

export async function atomicWriteJson(filePath, data, options) {
  await atomicWriteFile(filePath, `${JSON.stringify(data, null, 2)}\n`, options)
}

/** Removes the fixed-name scratch file older builds could leave behind. */
export async function discardTmp(filePath) {
  await rm(`${filePath}.tmp`, { force: true })
}
