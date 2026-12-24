/**
 * A6 Canvas Engine — Contextual Shape & Rich Text Toolbar
 *
 * Thin dispatcher that renders the matching toolbar slice for the selected
 * shape variant (line, primitive, arrow, document, or inline note/text).
 * Renders inside #nce-writing-toolbar-root via WritingToolbarPortal.
 */
import { useCanvasStore } from '../core/store'
import { LineStyleToolbar } from './toolbar/LineStyleToolbar'
import { PrimitiveStyleToolbar } from './toolbar/PrimitiveStyleToolbar'
import { ArrowStyleToolbar } from './toolbar/ArrowStyleToolbar'
import { TextFormatToolbar } from './toolbar/TextFormatToolbar'

function renderShapeStyleVariant(variant, shapeId, shape) {
  if (!shapeId || !shape) return null
  if (variant === 'primitive' && shape.type === 'primitive') {
    return shape.props?.geo === 'line'
      ? <LineStyleToolbar shapeId={shapeId} shape={shape} legacy />
      : <PrimitiveStyleToolbar shapeId={shapeId} shape={shape} />
  }
  if (variant === 'line' && shape.type === 'line') {
    return <LineStyleToolbar shapeId={shapeId} shape={shape} />
  }
  if (variant === 'arrow' && shape.type === 'arrow') {
    return <ArrowStyleToolbar shapeId={shapeId} shape={shape} />
  }
  return null
}

export function NativeRichTextToolbar({ editor, shapeId, variant = 'document' }) {
  const shape = useCanvasStore((s) => (shapeId ? s.shapes[shapeId] : null))
  if (variant === 'primitive' || variant === 'line' || variant === 'arrow') {
    return renderShapeStyleVariant(variant, shapeId, shape)
  }
  return <TextFormatToolbar editor={editor} shapeId={shapeId} shape={shape} isInline={variant === 'inline'} />
}
