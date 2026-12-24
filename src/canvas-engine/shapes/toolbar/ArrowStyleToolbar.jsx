import { Check } from 'lucide-react'
import { useNativeColorPalette } from '../../hooks/useNativeColorPalette'
import { commitStyleHistory, styleCoalesceKey } from '../../rendering/applyMindnodeFillsWithHistory'
import {
  ARROW_HEAD_OPTS,
  ARROW_ROUTING_OPTS,
  ARROW_STROKE_WEIGHTS,
  ArrowEndpointGlyph,
  CompactChevron,
  StrokeDashPicker,
  StrokeWeightPicker,
  SwatchColorPicker,
  useExclusivePicker,
  weightLabelFor,
} from './ToolbarShared'

function RoutingPicker({ picker, routing, onSelect }) {
  const isOpen = picker.openKey === 'routing'
  const routingLabel = ARROW_ROUTING_OPTS.find((r) => r.id === routing)?.label ?? 'Direct'
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('routing')}>
      <button
        type="button"
        className={`nce-rtb__picker-btn nce-rtb__picker-btn--compact${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle('routing')}
        title={`Routing: ${routingLabel}`}
        aria-label={`Routing, ${routingLabel}`}
      >
        <span className="nce-rtb__routing-label">{routingLabel}</span>
        <CompactChevron />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {ARROW_ROUTING_OPTS.map(({ id, label }) => (
            <button key={id} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(id)}>
              <span>{label}</span>
              {routing === id && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function CapPicker({ side, pickerKey, activeCap, dash, picker, onSelect }) {
  const isOpen = picker.openKey === pickerKey
  const fallback = side === 'start' ? ARROW_HEAD_OPTS[0] : ARROW_HEAD_OPTS[1]
  const opt = ARROW_HEAD_OPTS.find((h) => h.id === activeCap) ?? fallback
  const prefix = side === 'start' ? 'Start cap' : 'End cap'

  return (
    <div className="nce-rtb__picker" ref={picker.bindRef(pickerKey)}>
      <button
        type="button"
        className={`nce-rtb__picker-btn nce-rtb__picker-btn--compact${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle(pickerKey)}
        title={`${prefix}: ${opt.label}`}
        aria-label={`${prefix}, ${opt.label}`}
      >
        <ArrowEndpointGlyph cap={activeCap} dash={dash} side={side} />
        <CompactChevron />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {ARROW_HEAD_OPTS.map(({ id, label }) => (
            <button key={id} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(id)}>
              <ArrowEndpointGlyph cap={id} dash={dash} side={side} />
              <span>{label}</span>
              {activeCap === id && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ArrowStyleToolbar({ shapeId, shape }) {
  const paletteColors = useNativeColorPalette()
  const picker = useExclusivePicker()

  const props = shape.props || {}
  const rawColor = props.color ?? '#2A2928'
  const colorSwatch = rawColor.startsWith('#') ? rawColor : '#2A2928'
  const sw = props.strokeWidth ?? 4
  const dash = props.dash ?? 'solid'
  const ahS = props.arrowheadStart ?? 'none'
  const ahE = props.arrowheadEnd ?? 'arrow'
  const routing = props.routing ?? 'direct'

  const updateArrowProp = (patch, shouldClose = true) => {
    const propKey = Object.keys(patch).sort().join(',')
    commitStyleHistory(
      [{ id: shapeId, props: patch, toolKey: 'arrow', toolPatch: patch }],
      { label: 'Style arrow', coalesceKey: styleCoalesceKey([shapeId], `arrow:${propKey}`) },
    )
    if (shouldClose) picker.close()
  }

  return (
    <div className="nce-rich-text-toolbar nce-rich-text-toolbar--shape-style nce-rich-text-toolbar--arrow-icons">
      <SwatchColorPicker
        picker={picker}
        pickerKey="color"
        color={colorSwatch}
        paletteColors={paletteColors}
        title={`Line color (${colorSwatch})`}
        ariaLabel="Line color"
        compact
        onSelect={(hex) => updateArrowProp({ color: hex }, false)}
      />
      <div className="nce-rtb__sep" />
      <StrokeWeightPicker
        picker={picker}
        pickerKey="weight"
        strokeWidth={sw}
        weights={ARROW_STROKE_WEIGHTS}
        weightLabel={weightLabelFor(sw, false)}
        onSelect={(w) => updateArrowProp({ strokeWidth: w })}
      />
      <StrokeDashPicker picker={picker} pickerKey="dash" dash={dash} onSelect={(d) => updateArrowProp({ dash: d })} />
      <RoutingPicker picker={picker} routing={routing} onSelect={(r) => updateArrowProp({ routing: r })} />
      <CapPicker side="start" pickerKey="start" activeCap={ahS} dash={dash} picker={picker} onSelect={(id) => updateArrowProp({ arrowheadStart: id })} />
      <CapPicker side="end" pickerKey="end" activeCap={ahE} dash={dash} picker={picker} onSelect={(id) => updateArrowProp({ arrowheadEnd: id })} />
    </div>
  )
}
