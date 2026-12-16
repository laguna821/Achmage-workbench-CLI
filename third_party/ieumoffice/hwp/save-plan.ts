// Adapted from IeumOffice apps/hwp/src/main/save-plan.ts @ bf5ebf92a6cfe792afffcadab7fd41c8ffb44c91.
// Apache-2.0; see ../LICENSE and ../NOTICE. Changes recorded in hwp.manifest.json.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { HwpFormat } from '../../../packages/contracts/src/hwp.ts'

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_PARENT_TAG_LEN = 24
const MAX_BACKUP_FILE_NAME_LEN = 240

function splitPathParts(filePath: string): { dir: string; name: string; parentName: string } {
  const trimmed = filePath.replace(/[\\/]+$/, '')
  const sepIdx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (sepIdx < 0) {
    return { dir: '', name: trimmed, parentName: '' }
  }
  const name = trimmed.slice(sepIdx + 1)
  const rawDir = trimmed.slice(0, sepIdx)
  const dir = rawDir === '' ? '/' : /^[A-Za-z]:$/.test(rawDir) ? `${rawDir}/` : rawDir
  const dirStripped = rawDir.replace(/[\\/]+$/, '')
  const parentSepIdx = Math.max(dirStripped.lastIndexOf('/'), dirStripped.lastIndexOf('\\'))
  const rawParent = parentSepIdx >= 0 ? dirStripped.slice(parentSepIdx + 1) : dirStripped
  const parentName = /^[A-Za-z]:$/.test(rawParent) ? '' : rawParent
  return { dir, name, parentName }
}

function canonicalDirForHash(dir: string): string {
  let normalized = dir.replace(/\\/g, '/')
  if (normalized.startsWith('//')) {
    normalized = '//' + normalized.slice(2).replace(/\/+/g, '/')
  } else {
    normalized = normalized.replace(/\/+/g, '/')
  }
  if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '')
  }
  if (process.platform === 'win32' || /^[A-Za-z]:\//.test(normalized)) {
    normalized = normalized.toLowerCase()
  }
  return normalized
}

const ILLEGAL_FILENAME_CHAR = /[<>:"/\\|?*]/

function sanitizeParentTag(parentName: string): string {
  const cleaned = Array.from(parentName, (ch) =>
    ch.charCodeAt(0) < 0x20 || ILLEGAL_FILENAME_CHAR.test(ch) ? '_' : ch,
  )
    .join('')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, MAX_PARENT_TAG_LEN)
    .replace(/[.\s]+$/g, '')
  if (!cleaned || WINDOWS_RESERVED_NAME.test(cleaned)) return ''
  return cleaned
}

/**
 * Where the bytes a save is about to replace are kept.
 * By default (`backupDir` absent or empty), kept beside the document as `<path>.bak`
 * so the user can find it without the app. When a custom backup folder is configured,
 * places `<name>.<parent>.<hash8>.bak` inside that folder so documents with the same
 * file name in different folders never overwrite each other's backup.
 */
export function backupPathFor(path: string, backupDir?: string | null): string {
  const trimmedDir = typeof backupDir === 'string' ? backupDir.trim() : ''
  if (!trimmedDir) {
    return `${path}.bak`
  }
  const { dir, name, parentName } = splitPathParts(path)
  const dirHash = createHash('sha256').update(canonicalDirForHash(dir)).digest('hex').slice(0, 8)
  const tag = sanitizeParentTag(parentName)
  let fileName = tag ? `${name}.${tag}.${dirHash}.bak` : `${name}.${dirHash}.bak`
  if (fileName.length > MAX_BACKUP_FILE_NAME_LEN) {
    fileName = `${name}.${dirHash}.bak`
  }
  if (fileName.length > MAX_BACKUP_FILE_NAME_LEN) {
    const fullHash = createHash('sha256')
      .update(`${canonicalDirForHash(dir)}/${name}`)
      .digest('hex')
      .slice(0, 8)
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 ? name.slice(dot) : ''
    const stem = dot > 0 ? name.slice(0, dot) : name
    const suffix = `${ext}.${fullHash}.bak`
    const maxStem = Math.max(1, MAX_BACKUP_FILE_NAME_LEN - suffix.length)
    fileName = `${stem.slice(0, maxStem)}${suffix}`
  }
  return join(trimmedDir, fileName)
}

/**
 * A file is backed up the first time a view overwrites it. Later saves in the
 * same session replace bytes this app already wrote, and a file the save
 * creates has nothing to keep.
 */
export function needsBackup(
  target: string,
  targetExists: boolean,
  written: ReadonlySet<string>,
): boolean {
  return targetExists && !written.has(target)
}

/** HWPX is a ZIP container. */
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]
/** HWP 5 is an OLE compound file. */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

/**
 * The last check before bytes replace a user's file: they must at least be a
 * container of the format the file name promises.
 */
export function bytesMatchFormat(bytes: Uint8Array, format: HwpFormat): boolean {
  const magic = format === 'hwpx' ? ZIP_MAGIC : OLE_MAGIC
  if (bytes.length < magic.length) return false
  return magic.every((byte, index) => bytes[index] === byte)
}

/** Save As may return a name with no usable extension; keep the document's current format then. */
export function withFormatExtension(path: string, fallback: HwpFormat): string {
  return /\.(hwpx?)$/i.test(path) ? path : `${path}.${fallback}`
}
