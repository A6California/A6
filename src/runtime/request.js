export const MAX_JSON_BYTES = 1024 * 1024
/** Canvas snapshots, board indexes, and image uploads carry data URLs. */
export const MAX_LARGE_JSON_BYTES = 64 * 1024 * 1024

export class RequestBodyError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'RequestBodyError'
    this.status = status
  }
}

/**
 * Read a JSON request body with a size cap. An empty body is `{}`.
 * Throws RequestBodyError: 413 past `maxBytes`, 400 when the text is not JSON.
 * serve.js turns that error into the matching response for every route.
 */
export async function readJsonBody(req, { maxBytes = MAX_JSON_BYTES } = {}) {
  const declared = Number(req.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new RequestBodyError(`Request body is over ${maxBytes} bytes.`, 413)
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new RequestBodyError(`Request body is over ${maxBytes} bytes.`, 413)
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new RequestBodyError('Request body is not valid JSON.', 400)
  }
}

/** Write the response for a RequestBodyError. Returns false for other errors. */
export function sendRequestBodyError(res, error) {
  if (!(error instanceof RequestBodyError)) return false
  if (!res.headersSent) {
    res.writeHead(error.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: error.message }))
  }
  return true
}
