import { createElement } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useNativeColorPalette } from '../../hooks/useNativeColorPalette'
import { isLightHex } from '../../utils/colorContrast'
import { commitStyleHistory, styleCoalesceKey } from '../../rendering/applyMindnodeFillsWithHistory'
import {
  ARROW_DASH_OPTS,
  FONT_SIZES,
  PRIMITIVE_OUTLINE_WEIGHTS,
  PRIMITIVE_SHAPE_OPTIONS,
  PaletteColorGrid,
  hexForPrimitiveFill,
  labelForDash,
  useExclusivePicker,
} from './ToolbarShared'

function primitiveShapeMenuKey(shape) {
  const geo = shape?.props?.geo ?? 'rectangle'
  const br = shape?.props?.borderRadius ?? 0
  if (geo === 'rectangle' && br >= 8) return 'rectangle-round'
  if (geo === 'circle') return 'ellipse'
  return geo
}

function shapeGeoPatchForMenuKey(menuKey) {
  if (menuKey === 'rectangle-round') return { geo: 'rectangle', borderRadius: 12 }
  if (menuKey === 'rectangle') return { geo: 'rectangle', borderRadius: 0 }
  return { geo: menuKey, borderRadius: 0 }
}

function readPrimitiveToolbarState(shape) {
  const props = shape?.props || {}
  const strokeRaw = props.stroke
  return {
    isIcon: props.geo === 'icon',
    strokeRaw,
    noOutline: !strokeRaw || strokeRaw === 'none' || strokeRaw === 'transparent',
    outlineW: props.strokeWidth ?? 1.5,
    borderDash: props.dash ?? 'solid',
    labelSize: props.labelFontSize ?? props.fontSize ?? null,
  }
}

function ShapeGeometryPicker({ picker, shapeMenuKey, onSelect }) {
  const isOpen = picker.openKey === 'shape'
  const opt = PRIMITIVE_SHAPE_OPTIONS.find((o) => o.menuKey === shapeMenuKey) ?? PRIMITIVE_SHAPE_OPTIONS[1]
  const ShapeIcon = opt.icon
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('shape')}>
      <button
        type="button"
        className={`nce-rtb__picker-btn nce-rtb__picker-btn--shape${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle('shape')}
        title="Shape type"
      >
        <ShapeIcon size={18} strokeWidth={2} />
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown nce-rtb__dropdown--shape-list" role="menu">
          {PRIMITIVE_SHAPE_OPTIONS.map(({ menuKey, label, icon }) => (
            <button key={menuKey} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(menuKey)}>
              {createElement(icon, { size: 16, strokeWidth: 2 })}
              <span>{label}</span>
              {shapeMenuKey === menuKey && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function LabelSizePicker({ picker, labelSize, onSelect }) {
  const isOpen = picker.openKey === 'size'
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('size')}>
      <button
        type="button"
        className={`nce-rtb__picker-btn${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle('size')}
        title="Label size"
        aria-label="Label font size"
        data-testid="nce-primitive-label-size"
      >
        <span className="nce-rtb__picker-label">{labelSize ?? 'Auto'}</span>
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {FONT_SIZES.map((s) => (
            <button key={s} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(s)}>
              <span>{s}</span>
              {labelSize === s && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function PrimitiveFillPicker({ picker, shape, paletteColors, onSelect }) {
  const isOpen = picker.openKey === 'fill'
  const fillRaw = shape.props?.fill
  const noFill = !fillRaw || fillRaw === 'none' || fillRaw === 'transparent'
  const fillDisplay = noFill ? 'transparent' : hexForPrimitiveFill(fillRaw)
  const swatchCls = noFill
    ? 'nce-rtb__color-swatch nce-rtb__color-swatch--none'
    : `nce-rtb__color-swatch${isLightHex(fillDisplay) ? ' nce-rtb__color-swatch--light' : ''}`

  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('fill')}>
      <button
        type="button"
        className={`nce-rtb__color-swatch-btn${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle('fill')}
        title="Fill color"
      >
        <span className={swatchCls} style={noFill ? undefined : { background: fillDisplay }} />
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown nce-rtb__dropdown--colors" role="menu">
          <PaletteColorGrid
            paletteColors={paletteColors}
            activeHex={noFill ? '' : fillDisplay}
            allowNone={shape.props?.geo !== 'icon'}
            isNone={noFill}
            noneLabel="Transparent"
            onSelect={onSelect}
            onSelectNone={() => onSelect('none')}
            onDone={picker.close}
          />
        </div>
      )}
    </div>
  )
}

function PrimitiveStrokePicker({ picker, strokeRaw, noOutline, paletteColors, onSelect }) {
  const isOpen = picker.openKey === 'stroke'
  const lightMod = !noOutline && isLightHex(String(strokeRaw)) ? ' nce-rtb__color-swatch--light' : ''
  const swatchCls = `nce-rtb__color-swatch nce-rtb__color-swatch--outline${noOutline ? ' nce-rtb__color-swatch--none' : ''}${lightMod}`
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('stroke')}>
      <button
        type="button"
        className={`nce-rtb__color-swatch-btn${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle('stroke')}
        title="Outline color"
      >
        <span className={swatchCls} style={noOutline ? undefined : { background: strokeRaw }} />
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown nce-rtb__dropdown--colors" role="menu">
          <PaletteColorGrid
            paletteColors={paletteColors}
            activeHex={noOutline ? '' : strokeRaw}
            allowNone
            isNone={noOutline}
            noneLabel="No outline"
            onSelect={onSelect}
            onSelectNone={() => onSelect('none')}
            onDone={picker.close}
          />
        </div>
      )}
    </div>
  )
}

function OutlineExtraPickers({ picker, outlineW, borderDash, onWeight, onDash }) {
  const weightOpen = picker.openKey === 'weight'
  const dashOpen = picker.openKey === 'dash'
  return (
    <>
      <div className="nce-rtb__sep" />
      <div className="nce-rtb__picker" ref={picker.bindRef('weight')}>
        <button type="button" className={`nce-rtb__picker-btn${weightOpen ? ' nce-rtb__picker-btn--open' : ''}`} onClick={() => picker.toggle('weight')} title="Outline width">
          <span className="nce-rtb__picker-label">{outlineW}px</span>
          <ChevronDown size={12} />
        </button>
        {weightOpen && (
          <div className="nce-rtb__dropdown" role="menu">
            {PRIMITIVE_OUTLINE_WEIGHTS.map((w) => (
              <button key={w} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onWeight(w)}>
                <span>{w}px</span>
                {outlineW === w && <Check size={14} className="nce-rtb__check" />}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="nce-rtb__picker" ref={picker.bindRef('dash')}>
        <button type="button" className={`nce-rtb__picker-btn${dashOpen ? ' nce-rtb__picker-btn--open' : ''}`} onClick={() => picker.toggle('dash')} title="Outline style">
          <span className="nce-rtb__picker-label">{labelForDash(borderDash)}</span>
          <ChevronDown size={12} />
        </button>
        {dashOpen && (
          <div className="nce-rtb__dropdown" role="menu">
            {ARROW_DASH_OPTS.map((d) => (
              <button key={d.id} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onDash(d.id)}>
                <span>{d.label}</span>
                {borderDash === d.id && <Check size={14} className="nce-rtb__check" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

export function PrimitiveStyleToolbar({ shapeId, shape }) {
  const paletteColors = useNativeColorPalette()
  const picker = useExclusivePicker()

  const { isIcon, strokeRaw, noOutline, outlineW, borderDash, labelSize } = readPrimitiveToolbarState(shape)

  const updatePrim = (patch, shouldClose = true) => {
    const clearsPaint = patch.fill === 'none' || patch.stroke === 'none'
    const coalesceKey = clearsPaint ? null : styleCoalesceKey([shapeId], `prim:${Object.keys(patch).sort().join(',')}`)
    commitStyleHistory(
      [{ id: shapeId, props: patch, toolKey: 'primitive', toolPatch: patch }],
      { label: 'Style shape', coalesceKey },
    )
    if (shouldClose) picker.close()
  }

  const handleShapeSelect = (menuKey) => {
    commitStyleHistory(
      [{ id: shapeId, props: shapeGeoPatchForMenuKey(menuKey) }],
      { label: 'Change shape' },
    )
    picker.close()
  }

  return (
    <div className="nce-rich-text-toolbar nce-rich-text-toolbar--shape-style">
      {!isIcon && (
        <>
          <ShapeGeometryPicker picker={picker} shapeMenuKey={primitiveShapeMenuKey(shape)} onSelect={handleShapeSelect} />
          <div className="nce-rtb__sep" />
          <LabelSizePicker picker={picker} labelSize={labelSize} onSelect={(size) => updatePrim({ labelFontSize: size })} />
          <div className="nce-rtb__sep" />
        </>
      )}
      <PrimitiveFillPicker picker={picker} shape={shape} paletteColors={paletteColors} onSelect={(hex) => updatePrim({ fill: hex }, false)} />
      <div className="nce-rtb__sep" />
      <PrimitiveStrokePicker picker={picker} strokeRaw={strokeRaw} noOutline={noOutline} paletteColors={paletteColors} onSelect={(v) => updatePrim({ stroke: v === 'none' ? 'none' : v }, false)} />
      {!noOutline && (
        <OutlineExtraPickers
          picker={picker}
          outlineW={outlineW}
          borderDash={borderDash}
          onWeight={(w) => updatePrim({ stroke: noOutline ? '#2A2928' : strokeRaw, strokeWidth: w })}
          onDash={(dash) => updatePrim({ dash })}
        />
      )}
    </div>
  )
}
