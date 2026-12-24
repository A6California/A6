import { useState, useEffect, createElement } from 'react'
import {
  Bold, Italic, Underline, Highlighter, Heading1, Heading2,
  List, ListOrdered, CheckSquare, TextQuote, MoreHorizontal, Check, ChevronDown,
  AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd,
} from 'lucide-react'
import { resolveNoteColor } from '../NoteShape'
import { useNativeColorPalette } from '../../hooks/useNativeColorPalette'
import { commitStyleHistory, styleCoalesceKey } from '../../rendering/applyMindnodeFillsWithHistory'
import { defaultTextStyleForShape } from '../../rendering/useStylePopoverLogic'
import {
  ALL_EXCLUSIVE_BLOCKS,
  INLINE_LIST_BLOCKS,
  toggleExclusiveBlock,
} from '../../utils/tiptapBlockToggle'
import {
  FONT_SIZES,
  SwatchColorPicker,
  ToolbarButton,
  useExclusivePicker,
} from './ToolbarShared'

const PAGE_TEMPLATES = [
  { key: 'a4', name: 'A4',           width: 794,  height: 1123 },
  { key: 'a5', name: 'A5',           width: 559,  height: 794  },
  { key: 'a6', name: 'A6 Note Card', width: 397,  height: 559  },
]

const BG_OPTIONS = [
  { key: 'white', label: 'White',      value: '#FFFFFF' },
  { key: 'warm',  label: 'Warm Paper', value: '#FBF8F4' },
]

const FONT_FAMILIES = [
  { key: 'sans',  label: 'Sans',  css: "'Inter', system-ui, sans-serif" },
  { key: 'serif', label: 'Serif', css: 'Georgia, "Times New Roman", serif' },
  { key: 'mono',  label: 'Mono',  css: '"SF Mono", "Courier New", monospace' },
]

const VERTICAL_ALIGNS = [
  { id: 'top', label: 'Top', Icon: AlignVerticalJustifyStart },
  { id: 'middle', label: 'Middle', Icon: AlignVerticalJustifyCenter },
  { id: 'bottom', label: 'Bottom', Icon: AlignVerticalJustifyEnd },
]

const DOC_BLOCK_BUTTONS = [
  { name: 'bulletList', label: 'Bullet List', Icon: List },
  { name: 'orderedList', label: 'Numbered List', Icon: ListOrdered },
  { name: 'taskList', label: 'Todo List', Icon: CheckSquare },
  { name: 'blockquote', label: 'Blockquote', Icon: TextQuote },
]

// The three list types a card or text frame holds, the order documents show them in.
const INLINE_LIST_BUTTONS = DOC_BLOCK_BUTTONS.filter(({ name }) => INLINE_LIST_BLOCKS.includes(name))

function noteToolKeyFor(shape) {
  if (shape?.type === 'note') return shape.props?.variant === 'sticky' ? 'sticky' : 'note'
  return shape?.type === 'text' ? 'text' : null
}

function HeadingButtons({ editor }) {
  return (
    <>
      <ToolbarButton
        icon={<Heading1 size={18} />} label="Heading 1"
        isActive={Boolean(editor?.isActive('heading', { level: 1 }))}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
        disabled={!editor}
      />
      <ToolbarButton
        icon={<Heading2 size={18} />} label="Heading 2"
        isActive={Boolean(editor?.isActive('heading', { level: 2 }))}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        disabled={!editor}
      />
    </>
  )
}

function FontFamilyPicker({ picker, currentFont, onSelect }) {
  const isOpen = picker.openKey === 'font'
  const label = FONT_FAMILIES.find((f) => f.key === currentFont)?.label ?? 'Sans'
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('font')}>
      <button type="button" className={`nce-rtb__picker-btn${isOpen ? ' nce-rtb__picker-btn--open' : ''}`} onClick={() => picker.toggle('font')} title="Font family">
        <span className="nce-rtb__picker-label">{label}</span>
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {FONT_FAMILIES.map((f) => (
            <button key={f.key} className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" style={{ fontFamily: f.css }} onClick={() => onSelect(f.key)}>
              <span>{f.label}</span>
              {currentFont === f.key && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function FontSizePicker({ picker, currentSize, onSelect }) {
  const isOpen = picker.openKey === 'size'
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('size')}>
      <button type="button" className={`nce-rtb__picker-btn${isOpen ? ' nce-rtb__picker-btn--open' : ''}`} onClick={() => picker.toggle('size')} title="Font size">
        <span className="nce-rtb__picker-label">{currentSize}</span>
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {FONT_SIZES.map((s) => (
            <button key={s} className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(s)}>
              <span>{s}</span>
              {currentSize === s && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function VerticalAlignPicker({ picker, currentAlign, onSelect }) {
  const isOpen = picker.openKey === 'valign'
  const opt = VERTICAL_ALIGNS.find((a) => a.id === currentAlign) ?? VERTICAL_ALIGNS[0]
  const Icon = opt.Icon
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef('valign')} data-testid="native-toolbar-valign">
      <button
        type="button"
        className={`nce-rtb__picker-btn${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle('valign')}
        title={`Vertical align: ${opt.label}`}
        aria-label={`Vertical align, ${opt.label}`}
      >
        <Icon size={16} strokeWidth={2} />
        <ChevronDown size={12} />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {VERTICAL_ALIGNS.map((item) => (
            <button key={item.id} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" data-value={item.id} onClick={() => onSelect(item.id)}>
              {createElement(item.Icon, { size: 16, strokeWidth: 2 })}
              <span>{item.label}</span>
              {currentAlign === item.id && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function InlineShapePickers({ shapeId, shape, picker }) {
  const paletteColors = useNativeColorPalette()

  const props = shape?.props || {}
  const toolKey = noteToolKeyFor(shape)
  const isNoteShape = shape?.type === 'note'
  const defaultAlign = isNoteShape && props.variant === 'sticky' ? 'middle' : 'top'
  const textDefaults = defaultTextStyleForShape(shape)

  const updateInlineProp = (patch, shouldClose = true) => {
    if (!shapeId || !shape) return
    const propKey = Object.keys(patch).sort().join(',')
    commitStyleHistory(
      [{ id: shapeId, props: patch, toolKey, toolPatch: patch }],
      { label: 'Format text', coalesceKey: styleCoalesceKey([shapeId], `inline:${propKey}`) },
    )
    if (shouldClose) picker.close()
  }

  return (
    <>
      <FontFamilyPicker picker={picker} currentFont={props.fontFamily ?? textDefaults.fontFamily} onSelect={(fontFamily) => updateInlineProp({ fontFamily })} />
      <FontSizePicker picker={picker} currentSize={props.fontSize ?? textDefaults.fontSize} onSelect={(fontSize) => updateInlineProp({ fontSize })} />
      {isNoteShape && (
        <SwatchColorPicker
          picker={picker}
          pickerKey="color"
          color={resolveNoteColor(props.color)}
          paletteColors={paletteColors}
          title="Background color"
          onSelect={(color) => updateInlineProp({ color }, false)}
        />
      )}
      {isNoteShape && (
        <VerticalAlignPicker picker={picker} currentAlign={props.verticalAlign ?? defaultAlign} onSelect={(verticalAlign) => updateInlineProp({ verticalAlign })} />
      )}
    </>
  )
}

function DocumentOptionsMenu({ shapeId, shape, picker }) {
  const isOpen = picker.openKey === 'doc-menu'
  const currentBg = (shape?.props?.background ?? '#FFFFFF').toUpperCase()

  const handleBgChange = (bg) => {
    if (!shapeId || !shape) return
    commitStyleHistory(
      [{ id: shapeId, props: { background: bg.value } }],
      { label: 'Change document background' },
    )
    picker.close()
  }

  const handlePageSizeChange = (template) => {
    if (!shapeId || !shape) return
    commitStyleHistory(
      [{ id: shapeId, shape: { w: template.width, h: template.height } }],
      { label: 'Change page size' },
    )
    picker.close()
  }

  return (
    <div className="nce-rtb__doc-menu" ref={picker.bindRef('doc-menu')}>
      <ToolbarButton icon={<MoreHorizontal size={18} />} label="Document options" isActive={isOpen} onClick={() => picker.toggle('doc-menu')} />
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          <div className="nce-rtb__dropdown-label">Background</div>
          {BG_OPTIONS.map((bg) => (
            <button key={bg.key} className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => handleBgChange(bg)}>
              <span className="nce-rtb__bg-swatch" style={{ background: bg.value }} />
              <span>{bg.label}</span>
              {currentBg === bg.value.toUpperCase() && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
          <div className="nce-rtb__dropdown-divider" />
          <div className="nce-rtb__dropdown-label">Page Size</div>
          {PAGE_TEMPLATES.map((t) => (
            <button key={t.key} className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => handlePageSizeChange(t)}>
              <span>{t.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function TextMarkButtons({ editor, isInline }) {
  const toggleMark = (cmd) => () => editor?.chain().focus()[cmd]().run()
  return (
    <>
      <ToolbarButton icon={<Bold size={18} />} label="Bold" isActive={Boolean(editor?.isActive('bold'))} onClick={toggleMark('toggleBold')} disabled={!editor} />
      {!isInline && <ToolbarButton icon={<Italic size={18} />} label="Italic" isActive={Boolean(editor?.isActive('italic'))} onClick={toggleMark('toggleItalic')} disabled={!editor} />}
      {!isInline && <ToolbarButton icon={<Underline size={18} />} label="Underline" isActive={Boolean(editor?.isActive('underline'))} onClick={toggleMark('toggleUnderline')} disabled={!editor} />}
      <ToolbarButton icon={<Highlighter size={18} />} label="Highlight" isActive={Boolean(editor?.isActive('highlight'))} onClick={toggleMark('toggleHighlight')} disabled={!editor} />
    </>
  )
}

function DocumentTrailingControls({ editor, shapeId, shape, picker }) {
  return (
    <>
      <div className="nce-rtb__sep" />
      {DOC_BLOCK_BUTTONS.map(({ name, label, Icon }) => (
        <ToolbarButton
          key={name}
          icon={<Icon size={18} />}
          label={label}
          isActive={Boolean(editor?.isActive(name))}
          disabled={!editor}
          onClick={() => toggleExclusiveBlock(editor, name, ALL_EXCLUSIVE_BLOCKS)}
        />
      ))}
      <div className="nce-rtb__sep" />
      <DocumentOptionsMenu shapeId={shapeId} shape={shape} picker={picker} />
    </>
  )
}

function InlineLeadingControls({ editor, shapeId, shape, picker, showBlockFormat }) {
  if (!shapeId) return null
  return (
    <>
      {showBlockFormat && <><HeadingButtons editor={editor} /><div className="nce-rtb__sep" /></>}
      <InlineShapePickers shapeId={shapeId} shape={shape} picker={picker} />
      <div className="nce-rtb__sep" />
    </>
  )
}

export function TextFormatToolbar({ editor, shapeId, shape, isInline }) {
  const picker = useExclusivePicker()
  const [, forceUpdate] = useState(0)

  useEffect(() => {
    if (!editor) return undefined
    const handler = () => forceUpdate((n) => n + 1)
    editor.on('selectionUpdate', handler)
    editor.on('transaction', handler)
    return () => {
      editor.off('selectionUpdate', handler)
      editor.off('transaction', handler)
    }
  }, [editor])

  if (!editor && !shapeId) return null

  const isStickyNote = shape?.type === 'note' && shape?.props?.variant === 'sticky'
  const showBlockFormat = !isInline || !isStickyNote

  return (
    <div className="nce-rich-text-toolbar">
      {isInline
        ? <InlineLeadingControls editor={editor} shapeId={shapeId} shape={shape} picker={picker} showBlockFormat={showBlockFormat} />
        : <><HeadingButtons editor={editor} /><div className="nce-rtb__sep" /></>}

      <TextMarkButtons editor={editor} isInline={isInline} />

      {isInline && showBlockFormat && (
        <>
          <div className="nce-rtb__sep" />
          {INLINE_LIST_BUTTONS.map(({ name, label, Icon }) => (
            <ToolbarButton
              key={name}
              icon={<Icon size={18} />}
              label={label}
              isActive={Boolean(editor?.isActive(name))}
              disabled={!editor}
              onClick={() => toggleExclusiveBlock(editor, name, INLINE_LIST_BLOCKS)}
            />
          ))}
        </>
      )}

      {!isInline && <DocumentTrailingControls editor={editor} shapeId={shapeId} shape={shape} picker={picker} />}
    </div>
  )
}
