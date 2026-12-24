/**
 * Shared utility for reading transcript files dropped or picked by the user.
 * Supports .txt, .vtt, .json, .srt, and .md.
 */

const MAX_FILE_SIZE = 500 * 1024 // 500KB

const TRANSCRIPT_EXTENSIONS = new Set(['txt', 'vtt', 'json', 'srt', 'md', 'markdown'])

const TRANSCRIPT_MIME_MAP = {
  'text/plain': 'txt',
  'text/vtt': 'vtt',
  'application/json': 'json',
  'application/x-subrip': 'srt',
  'text/srt': 'srt',
  'text/markdown': 'md',
  'text/x-markdown': 'md',
}

/**
 * Check whether a File object is a supported transcript format.
 * @param {File} file
 * @returns {boolean}
 */
export function isTranscriptFile(file) {
  if (!file || !file.name) return false
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (ext && TRANSCRIPT_EXTENSIONS.has(ext)) return true
  if (file.type && TRANSCRIPT_MIME_MAP[file.type]) return true
  return false
}

/**
 * Read a transcript file and return its text content with format hint.
 * @param {File} file
 * @returns {Promise<{ text: string, fileName: string, format: string } | { error: string }>}
 */
export async function readTranscriptFile(file) {
  if (file.size > MAX_FILE_SIZE) {
    return { error: `Transcript file too large (${Math.round(file.size / 1024)}KB, max 500KB)` }
  }

  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  const rawFormat = TRANSCRIPT_EXTENSIONS.has(ext) ? ext : (TRANSCRIPT_MIME_MAP[file.type] || 'txt')
  const format = rawFormat === 'markdown' ? 'md' : rawFormat

  const text = await readFileAsText(file)

  if (format === 'srt') {
    return {
      text: convertSrtToVtt(text),
      fileName: file.name,
      format: 'vtt',
    }
  }

  return { text, fileName: file.name, format }
}

const SRT_TIMESTAMP_RE = /^\d{1,2}:\d{2}(?::\d{2})?[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[,.]\d{3}/

function isSrtCueIndexLine(lines, index) {
  if (!/^\d+$/.test(lines[index].trim())) return false
  const afterBreak = index === 0 || lines[index - 1].trim() === ''
  const nextLine = index + 1 < lines.length ? lines[index + 1].trim() : ''
  return afterBreak && SRT_TIMESTAMP_RE.test(nextLine)
}

/**
 * Convert SRT subtitle format to VTT for parsing by the VTT parser.
 * Handles: sequence numbers, comma timestamps, and text lines.
 */
export function convertSrtToVtt(srt) {
  const lines = String(srt || '').replace(/\r\n?/g, '\n').split('\n')
  const vttLines = ['WEBVTT', '']

  for (let i = 0; i < lines.length; i += 1) {
    if (isSrtCueIndexLine(lines, i)) continue
    const trimmed = lines[i].trim()
    vttLines.push(trimmed.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2'))
  }

  return vttLines.join('\n')
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error(`Failed to read file: ${file.name}`))
    reader.readAsText(file)
  })
}
