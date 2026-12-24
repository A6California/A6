/**
 * Saves sent with sendBeacon when the window is hidden (A6-629).
 *
 * A beacon gets no answer, so the window never learns the board's new rev
 * when one lands. On a Mac the window counts as hidden whenever another app
 * covers it, so this happens many times a day. Without this record, the next
 * ordinary save saw the vault one rev ahead, took the window's own save for
 * another window's edit, and stopped saving: every edit after that lived only
 * in memory and was gone on the next reload.
 *
 * The window remembers what each beacon sent and from which rev. When the
 * vault is exactly one rev past that base and holds exactly those shapes and
 * pages, the rev is the window's own save and it carries on from there. Any
 * other newer rev is still a real conflict. A board with no file yet has no
 * rev to start from, so there only the exact content decides.
 */

/** What one beacon sent, in the form the vault file will hold it. */
export function beaconRecord(snapshot, baseRev) {
  if (!snapshot) return null
  // base null: the window knew no rev (a board with no file yet), so the beacon had no CAS base.
  return { base: revNumber(baseRev), body: contentKey(snapshot) }
}

/** A vault rev ('47' or 47) as a number, or null. Null and '' are no rev, not rev 0. */
function revNumber(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) ? n : null
}

function contentKey(snapshot) {
  return JSON.stringify({ shapes: snapshot?.shapes ?? {}, pages: snapshot?.pages ?? null })
}

/** Remember a sent beacon. Only beacons from the same base can land, so a new base starts a new list. */
export function rememberBeacon(list, record) {
  if (!record) return list
  const same = list.filter((sent) => sent.base === record.base)
  return [...same, record].slice(-4)
}

/** True when `remoteRev` may be one of this window's own beacons, so the vault is worth reading. */
export function mayBeOwnBeacon(list, remoteRev, knownRev) {
  const remote = revNumber(remoteRev)
  const known = revNumber(knownRev)
  if (remote == null) return false
  // With no known rev the beacon wrote without a base, so only its content can say it is ours.
  if (known == null) return list.some((sent) => sent.base == null)
  return remote === known + 1 && list.some((sent) => sent.base === known)
}

/** True when the vault's snapshot at `remoteRev` is exactly what one of these beacons sent. */
export function isOwnBeacon(list, remoteRev, knownRev, vaultSnapshot) {
  if (!mayBeOwnBeacon(list, remoteRev, knownRev) || !vaultSnapshot) return false
  const body = contentKey(vaultSnapshot)
  return list.some((sent) => sent.base === revNumber(knownRev) && sent.body === body)
}
