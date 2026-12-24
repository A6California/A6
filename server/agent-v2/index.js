/**
 * Em v2 — Entry Point
 *
 * Exports infrastructure (soul, scene, memory) and the flat agent loop.
 * No capability registry, no orchestrator, no phase machine.
 *
 * Architecture:
 *   - Prompt: what Em reads every turn (prompt/em-prompt.md, prompt/emPrompt.js)
 *   - Scene: canvas-as-context, shape semantics (scene/)
 *   - Memory: surface-keyed KV store, context builder (memory/)
 *   - Tools: 9 core primitives, always available (tools/)
 *   - Skills: compound capabilities, loaded on demand (skills/)
 *   - Loop: flat agent loop — model decides everything (loop.js)
 */

// Infrastructure — keep
export { buildSceneGraph } from './scene/sceneContract.js'
export { getTypeCatalog, getShapeSemantics } from './scene/shapeSemantics.js'
export { createSurfaceStore } from './memory/surfaceStore.js'
export { buildMemoryContext, formatMemoryForPrompt } from './memory/contextBuilder.js'
export { createLivingWork } from './living-work/index.js'

// Agent loop
export { runAgentLoop } from './loop.js'

// Task registry (async background tasks)
export { createTaskRegistry } from './taskRegistry.js'

// Tools
export { CORE_TOOLS, getCoreToolsForUser, executeToolCall, mergeSkillTools } from './tools/index.js'

// Skills
export {
  SKILL_DIRECTORY,
  COMPOUND_SKILL_DIRECTORY,
  SKILL_TOOL_SCHEMAS,
  getSkillDirectoryPrompt,
  getVisibleSkillInventory,
  executeSkillTool,
  hasSkillHandler,
} from './skills/index.js'
