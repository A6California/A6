import { createHash } from 'node:crypto'
import { A6_MODEL_REGISTRY_VERSION } from '../agent/shared/a6ModelRegistry.js'

export const EM_V2_RUNTIME_MANIFEST_VERSION = 1

function sha256(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
}

function unknown(reason, extensionPoint) {
  return {
    status: 'unknown',
    reason,
    ...(extensionPoint ? { extensionPoint } : {}),
  }
}

/**
 * Produce non-secret, server-authoritative provenance for one Em v2 turn.
 * Dynamic memory contents and the raw composed prompt are intentionally omitted.
 */
export function buildEmV2RuntimeManifest({
  model,
  soulVersion,
  systemPrompt,
  tools = [],
  skillDirectory = '',
  skillInventory = { builtIn: [], userAuthored: [], compound: [] },
  memoryConfig = {},
  intentTelemetry,
}) {
  const toolItems = tools.map(tool => tool?.function?.name).filter(Boolean)
  return {
    schemaVersion: EM_V2_RUNTIME_MANIFEST_VERSION,
    condition: {
      evaluatedSurface: 'em-v2-canvas',
      apiPath: '/api/muse-v2',
      model: {
        provider: 'openrouter',
        identifier: model,
        snapshot: unknown(
          'OpenRouter model slugs do not always expose an immutable provider snapshot.',
          'capture upstream provider/model revision when OpenRouter exposes it',
        ),
        registryVersion: A6_MODEL_REGISTRY_VERSION,
      },
      prompt: {
        soulVersion,
        bundleSha256: unknown(
          'The prompt bundle does not yet have a build-time fingerprint independent of runtime context.',
          'build-time prompt bundle fingerprint',
        ),
      },
      tools: {
        inventoryVersion: unknown(
          'The tool inventory has no independently released version.',
          'versioned Em tool registry',
        ),
        inventorySha256: sha256(tools),
        items: toolItems,
      },
      skills: {
        inventoryVersion: unknown(
          'The skill inventory has no independently released version.',
          'versioned built-in skill registry',
        ),
        directorySha256: sha256(skillDirectory),
        ...skillInventory,
        userAuthoredBodiesStored: false,
      },
      memoryPolicy: {
        enabled: true,
        policyVersion: unknown(
          'The Em memory policy has no explicit release version.',
          'versioned memory policy',
        ),
        contextBudget: memoryConfig.budget || 'standard',
        contentsStoredInManifest: false,
      },
      retrievalPolicy: unknown(
        'Retrieval decisions and prompt exposure are not yet emitted as benchmark evidence.',
        'per-turn memory retrieval trace',
      ),
      initiativePolicy: {
        authority: 'server/agent-v2/initiative.js',
        version: unknown(
          'The initiative policy has no explicit release version.',
          'versioned initiative policy',
        ),
      },
      approvalPolicy: {
        mode: 'user-explicit-caps-and-tool-specific-approval',
        version: unknown(
          'Approval behavior is distributed across initiative and individual tool policies.',
          'central approval-policy registry',
        ),
      },
      sampling: {
        temperature: 0.7,
        maxTokensPerRound: 8000,
      },
      budgets: {
        maxAgentRoundsPerTurn: 20,
        maxRequestDurationSeconds: 300,
        tokenBudgetPerTrial: unknown(
          'The runtime reports usage per model call but the bench does not yet aggregate it per trial.',
          'usage aggregation in trajectory recorder',
        ),
        costBudgetPerTrial: unknown(
          'No cost budget is enforced or reported by the current runtime.',
          'provider cost accounting',
        ),
      },
    },
    turnContext: {
      composedPromptSha256: sha256(systemPrompt),
      composedPromptStored: false,
      memory: {
        newSession: Boolean(memoryConfig.isNewSession),
        conversationSummarySkipped: Boolean(memoryConfig.skipConversationSummary),
      },
      initiative: {
        resolvedMode: intentTelemetry?.mode || unknown(
          'No resolved initiative telemetry was returned for this turn.',
          'agent-loop intent telemetry',
        ),
        classifiedIntent: intentTelemetry?.classifiedIntent || intentTelemetry?.canvasIntent || unknown(
          'No classified intent telemetry was returned for this turn.',
          'agent-loop intent telemetry',
        ),
      },
    },
  }
}
