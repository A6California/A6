/**
 * A6 Canvas Engine — Public API
 *
 * Everything consumers need to use the native canvas engine.
 */

// Main components
export { NativeCanvasView } from './NativeCanvasView'
export { CanvasRoot } from './rendering/CanvasRoot'

// Store
export { useCanvasStore, getGridAddress, gridAddressToPixels, gridCellCenter, CELL_SIZE, GRID_COLS, GRID_ROWS } from './core/store'

// History
export { history } from './core/history'

// Persistence
export { saveSnapshot, loadSnapshot } from './core/persistence'

// Adapters
export { createCanvasAdapter } from './adapters/canvasActionsAdapter'

// AI / Spatial tools
export { generateSpatialMap, getShapeInfo, getAllShapeInfo, captureCanvasScreenshot, computeShapeDelta, detectClusters } from './ai/spatialTools'

// Utilities
export { nanoid } from './utils/nanoid'
