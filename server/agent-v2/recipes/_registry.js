import { morningBriefingRecipe, MORNING_BRIEFING_RECIPE_ID } from './morningBriefing.js'

const RECIPES = {
  [MORNING_BRIEFING_RECIPE_ID]: morningBriefingRecipe,
}

export function listRecipes() {
  return Object.values(RECIPES).map((recipe) => ({
    id: recipe.id,
    name: recipe.name,
    description: recipe.description,
    defaultSchedule: recipe.defaultSchedule,
    version: recipe.version,
    defaultParams: recipe.defaultParams || {},
  }))
}

export function getRecipe(recipeId) {
  return RECIPES[recipeId] || null
}

export function normalizeRecipeEnrollment(recipeId, input = {}) {
  const recipe = getRecipe(recipeId)
  if (!recipe) {
    throw new Error(`Unknown recipe: ${recipeId}`)
  }
  return {
    recipeId,
    schedule: input.schedule || recipe.defaultSchedule,
    timezone: input.timezone || 'UTC',
    params: { ...(recipe.defaultParams || {}), ...(input.params || {}) },
    version: recipe.version || 1,
    enabled: input.enabled !== false,
  }
}
