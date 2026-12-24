import { LINE_STROKE_WEIGHTS } from '../../tools/connectorInteraction'
import { useNativeColorPalette } from '../../hooks/useNativeColorPalette'
import { commitStyleHistory, styleCoalesceKey } from '../../rendering/applyMindnodeFillsWithHistory'
import {
  PRIMITIVE_OUTLINE_WEIGHTS,
  StrokeDashPicker,
  StrokeWeightPicker,
  SwatchColorPicker,
  hexForPrimitiveFill,
  useExclusivePicker,
  weightLabelFor,
} from './ToolbarShared'

function resolveLegacyLineConfig(props) {
  const fillRaw = props?.fill
  const rawColor = (!fillRaw || fillRaw === 'none') ? '#2A2928' : hexForPrimitiveFill(fillRaw)
  const sw = props?.strokeWidth ?? 1.5
  return {
    colorSwatch: rawColor.startsWith('#') ? rawColor : '#2A2928',
    sw,
    weightLabel: weightLabelFor(sw, false),
    weights: PRIMITIVE_OUTLINE_WEIGHTS,
    dash: props?.dash ?? 'solid',
  }
}

function resolveNativeLineConfig(props) {
  const rawColor = props?.color ?? '#2A2928'
  const sw = props?.strokeWidth ?? 1
  return {
    colorSwatch: rawColor.startsWith('#') ? rawColor : '#2A2928',
    sw,
    weightLabel: weightLabelFor(sw, true),
    weights: LINE_STROKE_WEIGHTS,
    dash: props?.dash ?? 'solid',
  }
}

export function LineStyleToolbar({ shapeId, shape, legacy = false }) {
  const paletteColors = useNativeColorPalette()
  const picker = useExclusivePicker()

  const cfg = legacy ? resolveLegacyLineConfig(shape.props) : resolveNativeLineConfig(shape.props)
  const toolKey = legacy ? 'primitive' : 'line'

  const handleColor = (hex) => {
    const patch = legacy ? { fill: hex, stroke: 'none' } : { color: hex }
    commitStyleHistory(
      [{ id: shapeId, props: patch, toolKey, toolPatch: legacy ? { fill: hex } : { color: hex } }],
      { label: 'Color line', coalesceKey: styleCoalesceKey([shapeId], 'line:color') },
    )
  }

  const updateProp = (patch) => {
    const propKey = Object.keys(patch).sort().join(',')
    commitStyleHistory(
      [{ id: shapeId, props: patch, toolKey, toolPatch: patch }],
      { label: 'Style line', coalesceKey: styleCoalesceKey([shapeId], `line:${propKey}`) },
    )
    picker.close()
  }

  return (
    <div className="nce-rich-text-toolbar nce-rich-text-toolbar--shape-style nce-rich-text-toolbar--arrow-icons">
      <SwatchColorPicker
        picker={picker}
        pickerKey="color"
        color={cfg.colorSwatch}
        paletteColors={paletteColors}
        title={`Line color (${cfg.colorSwatch})`}
        ariaLabel="Line color"
        compact
        onSelect={handleColor}
      />
      <div className="nce-rtb__sep" />
      <StrokeWeightPicker
        picker={picker}
        pickerKey="weight"
        strokeWidth={cfg.sw}
        weights={cfg.weights}
        weightLabel={cfg.weightLabel}
        onSelect={(w) => updateProp({ strokeWidth: w })}
      />
      <StrokeDashPicker
        picker={picker}
        pickerKey="dash"
        dash={cfg.dash}
        onSelect={(dash) => updateProp({ dash })}
      />
    </div>
  )
}
