/**
 * OpenRouter SDK Client Wrapper
 * 
 * Provides a unified interface for OpenRouter API calls with:
 * - Model selection and fallback logic
 * 
 * @module server/agent/shared/openRouterClient
 */

import { OpenRouter } from '@openrouter/sdk'
import { createHash } from 'node:crypto'
import { resolveA6Model, supportsVision as registrySupportsVision } from './a6ModelRegistry.js'
import { isReplayTraceCaptureEnabled, traceChild } from './trace.js'

// Environment configuration
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY

// Resolved at module load from centralized registry (env overrides supported)
export const MODELS = {
  conversation: resolveA6Model('conversation'),
  execution: resolveA6Model('execution'),
  vision: resolveA6Model('vision'),
  budget: resolveA6Model('budget'),
}

/** @deprecated Client model overrides are no longer accepted; kept for API compat. */
export function isAllowedThoughtPartnerModel() {
  return false
}

/**
 * Check if a model supports vision/image input (OpenRouter)
 * @param {string} modelId
 * @returns {boolean}
 */
export function supportsVision(modelId) {
  return registrySupportsVision(modelId)
}

// Model cost estimates (per million tokens)
export const MODEL_COSTS = {
  'anthropic/claude-sonnet-5': { input: 2, output: 10 },
  'anthropic/claude-sonnet-5.5': { input: 2, output: 10 },
  'anthropic/claude-sonnet-4.6': { input: 3, output: 15 },
  'anthropic/claude-sonnet-4.5': { input: 3, output: 15 },
  'anthropic/claude-sonnet-4': { input: 3, output: 15 },
  'openai/gpt-5.6-sol': { input: 5, output: 30 },
  'openai/gpt-5.6-terra': { input: 2.5, output: 15 },
  'openai/gpt-5.6-luna': { input: 1, output: 6 },
  'x-ai/grok-4.5': { input: 2, output: 6 },
  'google/gemini-3.6-flash': { input: 1.5, output: 7.5 },
  'google/gemini-3-flash-preview': { input: 0.50, output: 3.00 },
  'google/gemini-2.5-flash': { input: 0.30, output: 2.50 },
  'google/gemini-flash-1.5': { input: 0.075, output: 0.30 },
  'openai/gpt-4o': { input: 2.5, output: 10 },
  'openai/gpt-4o-mini': { input: 0.15, output: 0.60 },
}

export function defaultReasoningForModel(model) {
  if (model === 'anthropic/claude-sonnet-5') {
    return { effort: 'medium' }
  }
  if (model === 'openai/gpt-5.6-terra') {
    return { effort: 'low' }
  }
  return undefined
}

export function resolveReasoningForModel(model, reasoningOverride) {
  if (reasoningOverride !== undefined) return reasoningOverride
  return defaultReasoningForModel(model)
}

function sha256Json(value) {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex')
}

export function buildReplayTraceInputs({
  model,
  messages,
  tools,
  toolChoice,
  temperature,
  maxTokens,
  responseFormat,
  reasoning,
}) {
  const toolList = tools || []
  return {
    model,
    messages,
    tools: toolList.map((tool) => tool?.function?.name).filter(Boolean),
    toolSchemaSha256: sha256Json(toolList),
    ...(isReplayTraceCaptureEnabled() ? { toolSchemas: toolList } : {}),
    messagesSha256: sha256Json(messages || []),
    toolChoice: toolChoice ?? null,
    responseFormat: responseFormat ?? null,
    temperature,
    maxTokens: maxTokens ?? null,
    reasoning: resolveReasoningForModel(model, reasoning) || null,
    traceReplayVersion: 1,
  }
}

/**
 * Build the camelCase request object consumed by the OpenRouter SDK. The SDK's
 * outbound schema remaps these fields to their snake_case wire names.
 */
export function buildChatRequestParams({
  model,
  messages,
  tools,
  toolChoice,
  temperature,
  maxTokens,
  metadata,
  responseFormat,
  openRouterSessionId,
  reasoning,
}) {
  const requestParams = { model, messages, temperature }
  const resolvedReasoning = resolveReasoningForModel(model, reasoning)
  if (resolvedReasoning) requestParams.reasoning = resolvedReasoning

  if (typeof openRouterSessionId === 'string' && openRouterSessionId.trim()) {
    requestParams.sessionId = openRouterSessionId.trim()
  }
  if (tools && tools.length > 0) requestParams.tools = tools
  if (toolChoice) requestParams.toolChoice = toolChoice
  if (maxTokens) requestParams.maxTokens = maxTokens
  if (responseFormat) requestParams.responseFormat = responseFormat
  if (metadata && typeof metadata === 'object') requestParams.metadata = metadata

  return requestParams
}

/**
 * OpenRouter SDK v1 expects `{ chatRequest }` rather than a flat completion body.
 */
export function wrapChatSendRequest(requestParams, { stream = false } = {}) {
  const chatRequest = { ...requestParams }
  if (stream) chatRequest.stream = true
  return { chatRequest }
}

/**
 * Create an OpenRouter client instance
 * @param {string} [apiKeyOverride] - Per-request key (BYOK); falls back to OPENROUTER_API_KEY
 * @returns {OpenRouter|null} OpenRouter client or null if not configured
 */
export function createOpenRouterClient(apiKeyOverride) {
  const apiKey =
    typeof apiKeyOverride === 'string' && apiKeyOverride.trim()
      ? apiKeyOverride.trim()
      : OPENROUTER_API_KEY
  if (!apiKey) {
    console.warn('[openRouterClient] No OpenRouter API key configured')
    return null
  }

  return new OpenRouter({
    apiKey,
  })
}

// Singleton instance
let clientInstance = null

/**
 * Get the OpenRouter client singleton
 * @returns {OpenRouter|null}
 */
export function getOpenRouterClient() {
  if (!clientInstance) {
    clientInstance = createOpenRouterClient()
  }
  return clientInstance
}

/**
 * Select the appropriate model based on task type
 * @param {'conversation'|'execution'|'vision'|'budget'} taskType 
 * @param {string} [override] - Optional model override
 * @returns {string} Model identifier
 */
export function selectModel(taskType, override) {
  if (override) {
    return override
  }
  return MODELS[taskType] || MODELS.conversation
}

/**
 * Call OpenRouter chat completion API
 * 
 * @param {Object} options
 * @param {string} options.model - Model to use
 * @param {Array<{role: string, content: string|Array}>} options.messages - Chat messages
 * @param {Array} [options.tools] - Tool definitions
 * @param {Object} [options.toolChoice] - Tool choice configuration
 * @param {number} [options.temperature=0.7] - Temperature
 * @param {number} [options.maxTokens] - Max output tokens
 * @param {boolean} [options.stream=false] - Enable streaming
 * @param {string} [options.openRouterSessionId] - OpenRouter dashboard session grouping (top-level session_id)
 * @returns {Promise<Object>} API response
 */
export async function callChat(options) {
  const {
    apiKey: apiKeyOverride,
    model,
    messages,
    tools,
    toolChoice,
    temperature = 0.7,
    maxTokens,
    stream = false,
    metadata,
    responseFormat,
    openRouterSessionId,
    traceName,
    reasoning,
  } = options

  const client =
    typeof apiKeyOverride === 'string' && apiKeyOverride.trim()
      ? createOpenRouterClient(apiKeyOverride)
      : getOpenRouterClient()
  if (!client) {
    throw new Error('OpenRouter client not configured')
  }
  
  const requestParams = buildChatRequestParams({
    model,
    messages,
    tools,
    toolChoice,
    temperature,
    maxTokens,
    metadata,
    responseFormat,
    openRouterSessionId,
    reasoning,
  })

  if (stream) {
    // Streaming calls are traced in callChatStreaming once the stream completes.
    return client.chat.send(wrapChatSendRequest(requestParams, { stream: true }))
  }

  const startTime = Date.now()
  try {
    const result = await client.chat.send(wrapChatSendRequest(requestParams))
    traceChild({
      name: traceName || `chat:${model}`,
      runType: 'llm',
      inputs: buildReplayTraceInputs({
        model,
        messages,
        tools,
        toolChoice,
        temperature,
        maxTokens,
        responseFormat,
        reasoning,
      }),
      outputs: {
        content: result?.choices?.[0]?.message?.content ?? null,
        toolCalls: result?.choices?.[0]?.message?.tool_calls || result?.choices?.[0]?.message?.toolCalls || [],
        usage: result?.usage || null,
        finishReason: result?.choices?.[0]?.finish_reason || result?.choices?.[0]?.finishReason || null,
      },
      startTime,
      endTime: Date.now(),
    })
    return result
  } catch (error) {
    traceChild({
      name: traceName || `chat:${model}`,
      runType: 'llm',
      inputs: buildReplayTraceInputs({
        model,
        messages,
        tools,
        toolChoice,
        temperature,
        maxTokens,
        responseFormat,
        reasoning,
      }),
      error: error?.message || String(error),
      startTime,
      endTime: Date.now(),
    })
    throw error
  }
}

/**
 * Call OpenRouter with streaming and handle chunks
 * 
 * @param {Object} options - Same as callChat
 * @param {Function} onChunk - Callback for each chunk: (chunk) => void
 * @returns {Promise<{content: string, toolCalls: Array, usage: Object}>}
 */
export async function callChatStreaming(options, onChunk) {
  // A stream that keeps sending is working: stop it when it stalls (below), with a far ceiling as a last guard.
  const STREAM_TIMEOUT_MS = 600_000
  const CHUNK_STALL_MS = 30_000

  console.log('[callChatStreaming] Starting stream...')
  const streamStart = Date.now()
  let stream
  try {
    stream = await callChat({ ...options, stream: true })
  } catch (error) {
    traceChild({
      name: options.traceName || `chat:${options.model}`,
      runType: 'llm',
      inputs: buildReplayTraceInputs(options),
      error: error?.message || String(error),
      startTime: streamStart,
      endTime: Date.now(),
    })
    throw error
  }
  console.log('[callChatStreaming] Got stream, iterating...')

  let content = ''
  const toolCalls = []
  let chunkCount = 0
  let lastChunkAt = Date.now()
  let streamUsage = null
  let finishReason = null

  for await (const chunk of stream) {
    const now = Date.now()
    
    if (now - streamStart > STREAM_TIMEOUT_MS) {
      console.warn(`[callChatStreaming] Stream exceeded ${STREAM_TIMEOUT_MS}ms total — aborting`)
      break
    }
    if (now - lastChunkAt > CHUNK_STALL_MS) {
      console.warn(`[callChatStreaming] No chunk for ${CHUNK_STALL_MS}ms — aborting stalled stream`)
      break
    }
    lastChunkAt = now

    chunkCount++
    if (chunkCount <= 3) {
      console.log('[callChatStreaming] Chunk', chunkCount, ':', JSON.stringify(chunk).substring(0, 200))
    }
    // OpenRouter sends usage on the final chunk (camelCase via the SDK)
    if (chunk.usage) {
      streamUsage = chunk.usage
    }
    const delta = chunk.choices?.[0]?.delta
    
    if (delta?.content) {
      content += delta.content
      onChunk?.({ type: 'content', content: delta.content })
    }
    
    // Handle both snake_case and camelCase for compatibility
    const deltaToolCalls = delta?.tool_calls || delta?.toolCalls
    if (deltaToolCalls) {
      for (const tc of deltaToolCalls) {
        if (tc.index !== undefined) {
          // New or continuing tool call
          if (!toolCalls[tc.index]) {
            toolCalls[tc.index] = {
              id: tc.id,
              type: 'function',
              function: { name: '', arguments: '' },
            }
          }
          
          if (tc.function?.name) {
            toolCalls[tc.index].function.name = tc.function.name
          }
          if (tc.function?.arguments) {
            toolCalls[tc.index].function.arguments += tc.function.arguments
          }
        }
      }
    }
    
    // Check for finish
    if (chunk.choices?.[0]?.finish_reason) {
      finishReason = chunk.choices[0].finish_reason
      onChunk?.({ 
        type: 'finish', 
        reason: chunk.choices[0].finish_reason,
      })
    }
  }
  
  const elapsed = Date.now() - streamStart
  console.log('[callChatStreaming] Stream done.', chunkCount, `chunks (${elapsed}ms), content:`, content.substring(0, 100), 'toolCalls:', toolCalls.length)
  
  // Parse tool call arguments
  const parsedToolCalls = toolCalls.map(tc => ({
    id: tc.id,
    name: tc.function.name,
    arguments: safeJsonParse(tc.function.arguments),
  })).filter(tc => tc.name)
  
  console.log('[callChatStreaming] Parsed tool calls:', parsedToolCalls.map(tc => tc.name))

  // Normalize usage to snake_case (callers accumulate prompt_tokens /
  // completion_tokens) while keeping the SDK's camelCase fields.
  const usage = streamUsage
    ? {
        ...streamUsage,
        prompt_tokens: streamUsage.promptTokens ?? streamUsage.prompt_tokens ?? 0,
        completion_tokens: streamUsage.completionTokens ?? streamUsage.completion_tokens ?? 0,
        total_tokens: streamUsage.totalTokens ?? streamUsage.total_tokens ?? 0,
      }
    : stream.usage || null

  traceChild({
    name: options.traceName || `chat:${options.model}`,
    runType: 'llm',
    inputs: buildReplayTraceInputs(options),
    outputs: {
      content,
      toolCalls: parsedToolCalls,
      usage,
      chunkCount,
      finishReason,
    },
    startTime: streamStart,
    endTime: Date.now(),
  })

  return {
    content,
    toolCalls: parsedToolCalls,
    usage,
    finishReason,
  }
}

/**
 * Safe JSON parse with fallback
 */
function safeJsonParse(str) {
  try {
    return JSON.parse(str)
  } catch {
    return str
  }
}

/**
 * Estimate token count (rough approximation)
 * @param {string|Array} content 
 * @returns {number}
 */
export function estimateTokens(content) {
  if (Array.isArray(content)) {
    return content.reduce((sum, msg) => {
      if (typeof msg.content === 'string') {
        return sum + Math.ceil(msg.content.length / 4)
      }
      return sum + 10 // Estimate for complex content
    }, 0)
  }
  
  if (typeof content === 'string') {
    return Math.ceil(content.length / 4)
  }
  
  return 0
}

export default {
  createOpenRouterClient,
  getOpenRouterClient,
  selectModel,
  callChat,
  callChatStreaming,
  wrapChatSendRequest,
  estimateTokens,
  MODELS,
  MODEL_COSTS,
}
