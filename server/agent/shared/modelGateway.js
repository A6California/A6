/**
 * The one place Em's helper jobs send a model request from.
 *
 * A helper decides what to ask, how long to wait and what an answer or a
 * failure means. This file decides only how the request leaves: the address,
 * the headers and the key. It hands back the raw `Response` and lets errors
 * through, so moving a helper here changes nothing the helper does. It never
 * retries, logs, traces or picks a model.
 *
 * A ChatGPT sign-in reaches helpers as a stand-in key that is caught at
 * `globalThis.fetch` (src/runtime/byok/chatgpt-gateway.js). So the default
 * `fetchImpl` is read on every call; do not save it at module load.
 *
 * The conversation itself does not come through here: it streams through
 * openRouterClient.js and src/runtime/em-turn-llm.js.
 */

const CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions'

/**
 * Send one chat completions request.
 *
 * @param {object} request
 * @param {string} request.apiKey the person's helper key; the caller checks there is one
 * @param {string} [request.title] the job's name on the OpenRouter dashboard; without one the request names neither A6 nor the job
 * @param {object} request.body the request as OpenRouter reads it, model included
 * @param {AbortSignal} [request.signal] the caller's own time limit or Stop
 * @param {typeof fetch} [request.fetchImpl]
 * @returns {Promise<Response>}
 */
export function sendChatCompletion({ apiKey, title, body, signal, fetchImpl = globalThis.fetch }) {
  return fetchImpl(CHAT_COMPLETIONS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(title ? { 'HTTP-Referer': 'https://a6.inc', 'X-Title': title } : {}),
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })
}
