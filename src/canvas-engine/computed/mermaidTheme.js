/**
 * A6 default look for computed Mermaid diagrams.
 *
 * The diagram sits straight on the canvas (no card behind it), so the theme
 * follows A6's quiet editorial discipline (boardTokens.js): borderless warm-stone
 * figure/ground cards instead of wireframe boxes around every node and cluster,
 * crisp orthogonal connectors, and ONE Brick (#B4361C) hero accent stepping across
 * a warm Ink-to-Stone tonal ramp (never a multi-hue muted rainbow). Values stay
 * plain hex so Mermaid can derive shades with khroma.
 *
 * Author and user styling always wins: `classDef`, `style`, `linkStyle` and
 * `%%{init}%%` directives in the diagram source are applied after these defaults
 * (for example switching flowchart curve from orthogonal to `basis` or setting
 * custom borders/colors).
 */
import { getComputedStatus } from './computedObject.js'
import { EDITORIAL_ACCENTS, EDITORIAL_TONAL_RAMP, NEUTRALS } from '../layout/boardTokens.js'

/** Bump when the default look changes; old diagrams re-render once to pick it up. */
export const A6_MERMAID_THEME_ID = 'a6-3'

export const A6_MERMAID_TOKENS = Object.freeze({
  canvas: '#FDFCFB', // --color-canvas-bg
  surface: '#F2EFE9', // borderless warm-stone node fill on open paper
  chrome: '#E8E4DC', // quiet deeper borderless stone cluster wash
  border: '#F2EFE9', // borderless default nodes (matches surface; zero wireframe noise)
  borderSoft: '#E8E4DC', // borderless clusters & whisper hairlines
  rule: '#DDD8D0', // quiet structural hairlines (lifelines, ticks, grid)
  text: NEUTRALS.ink, // #1A1917 primary ink
  textSecondary: NEUTRALS.muted, // #5E5955 AA muted ink (6.5:1 on paper)
  inkDeep: EDITORIAL_TONAL_RAMP[1], // #2B2927 tonal step 2
  midGrey: '#6E6963', // tonal step 3 (crisp white label contrast)
  warmGrey: EDITORIAL_TONAL_RAMP[3], // #8C867E tonal step 4
  stone: EDITORIAL_TONAL_RAMP[4], // #B8B3AC tonal step 5
  stoneLight: EDITORIAL_TONAL_RAMP[5], // #DDD8D0 tonal step 6
  stoneWhisper: EDITORIAL_TONAL_RAMP[6], // #EFECE7 tonal step 7
  accent: EDITORIAL_ACCENTS.brick, // #B4361C single editorial hero accent
  accentSoft: EDITORIAL_ACCENTS.brickTint, // #F8E1D9 soft focal tint
  noteAccent: EDITORIAL_ACCENTS.brass, // #C9971A note accent (used only on notes)
  noteSoft: EDITORIAL_ACCENTS.brassTint, // #FCEFC4 note wash
})

export const A6_MERMAID_FONT_FAMILY =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'

function buildCoreAndFlowVariables(t) {
  return {
    fontFamily: A6_MERMAID_FONT_FAMILY,
    fontSize: '14px',
    background: t.canvas,
    textColor: t.text,
    titleColor: t.text,
    lineColor: t.textSecondary,
    defaultLinkColor: t.textSecondary,

    // Borderless warm-stone nodes on paper; deeper borderless stone clusters.
    primaryColor: t.surface,
    primaryBorderColor: t.border,
    primaryTextColor: t.text,
    secondaryColor: t.chrome,
    secondaryBorderColor: t.borderSoft,
    secondaryTextColor: t.text,
    tertiaryColor: t.canvas,
    tertiaryBorderColor: t.rule,
    tertiaryTextColor: t.text,

    mainBkg: t.surface,
    nodeBorder: t.border,
    nodeTextColor: t.text,
    clusterBkg: t.chrome,
    clusterBorder: t.borderSoft,
    edgeLabelBackground: t.canvas,

    noteBkgColor: t.noteSoft,
    noteBorderColor: t.noteSoft,
    noteTextColor: t.text,

    // Borderless sequence actors with whisper vertical lifelines.
    actorBkg: t.surface,
    actorBorder: t.border,
    actorTextColor: t.text,
    actorLineColor: t.rule,
    signalColor: t.textSecondary,
    signalTextColor: t.text,
    labelBoxBkgColor: t.surface,
    labelBoxBorderColor: t.border,
    labelTextColor: t.text,
    loopTextColor: t.text,
    activationBkgColor: t.chrome,
    activationBorderColor: t.borderSoft,
    sequenceNumberColor: t.canvas,

    labelColor: t.text,
    altBackground: t.stoneWhisper,
    classText: t.text,
    attributeBackgroundColorOdd: t.canvas,
    attributeBackgroundColorEven: t.surface,
  }
}

function buildTonalChartVariables(t) {
  return {
    // Pie charts: ONE Brick hero + warm Ink-to-Stone tonal ramp, zero outer ring.
    pie1: t.accent,
    pie2: t.inkDeep,
    pie3: t.midGrey,
    pie4: t.warmGrey,
    pie5: t.stone,
    pie6: t.stoneLight,
    pie7: t.stoneWhisper,
    pie8: t.chrome,
    pie9: t.textSecondary,
    pie10: t.accentSoft,
    pie11: t.surface,
    pie12: t.rule,
    pieTitleTextColor: t.text,
    pieSectionTextColor: t.canvas,
    pieLegendTextColor: t.text,
    pieStrokeColor: t.canvas,
    pieStrokeWidth: '2px',
    pieOuterStrokeColor: t.canvas,
    pieOuterStrokeWidth: '0px',
    pieOpacity: '1',

    // Gantt schedules: Deep Ink tasks, Brick active/critical & today line, quiet stone done.
    gridColor: t.stoneWhisper,
    todayLineColor: t.accent,
    sectionBkgColor: t.stoneWhisper,
    sectionBkgColor2: t.canvas,
    altSectionBkgColor: t.canvas,
    taskBkgColor: t.inkDeep,
    taskBorderColor: t.inkDeep,
    taskTextColor: t.canvas,
    taskTextOutsideColor: t.text,
    taskTextDarkColor: t.text,
    taskTextLightColor: t.canvas,
    activeTaskBkgColor: t.accent,
    activeTaskBorderColor: t.accent,
    doneTaskBkgColor: t.stoneLight,
    doneTaskBorderColor: t.stoneLight,
    critBkgColor: t.accent,
    critBorderColor: t.accent,

    // Git graphs: Ink main, Brick focal branch, warm neutral secondary branches.
    git0: t.inkDeep,
    git1: t.accent,
    git2: t.textSecondary,
    git3: t.warmGrey,
    git4: t.stone,
    git5: t.midGrey,
    git6: t.stoneLight,
    git7: t.chrome,
    gitBranchLabel0: t.canvas,
    gitBranchLabel1: t.canvas,
    gitBranchLabel2: t.canvas,
    gitBranchLabel3: t.text,
    gitBranchLabel4: t.text,
    gitBranchLabel5: t.canvas,
    gitBranchLabel6: t.text,
    gitBranchLabel7: t.text,
    commitLabelColor: t.text,
    commitLabelBackground: t.surface,
    tagLabelColor: t.text,
    tagLabelBackground: t.accentSoft,
    tagLabelBorder: t.accentSoft,

    // Timeline / mindmap / journey section scale: calm borderless tonal steps.
    cScale0: t.accentSoft,
    cScale1: t.surface,
    cScale2: t.chrome,
    cScale3: t.stoneWhisper,
    cScale4: t.stoneLight,
    cScale5: t.surface,
    cScale6: t.chrome,
    cScale7: t.stoneWhisper,
    cScaleLabel0: t.text,
    cScaleLabel1: t.text,
    cScaleLabel2: t.text,
    cScaleLabel3: t.text,
    cScaleLabel4: t.text,
    cScaleLabel5: t.text,
    cScaleLabel6: t.text,
    cScaleLabel7: t.text,

    // Quadrant charts: quiet warm neutrals with Brick focal quadrant and points.
    quadrant1Fill: t.accentSoft,
    quadrant2Fill: t.canvas,
    quadrant3Fill: t.surface,
    quadrant4Fill: t.stoneWhisper,
    quadrant1TextFill: t.text,
    quadrant2TextFill: t.text,
    quadrant3TextFill: t.text,
    quadrant4TextFill: t.text,
    quadrantPointFill: t.accent,
    quadrantPointTextFill: t.text,
    quadrantXAxisTextFill: t.textSecondary,
    quadrantYAxisTextFill: t.textSecondary,
    quadrantInternalBorderStrokeFill: t.rule,
    quadrantExternalBorderStrokeFill: t.canvas,
    quadrantTitleFill: t.text,

    // XY charts: Brick hero series stepping across Ink-to-Stone tonal neutrals.
    xyChart: {
      backgroundColor: t.canvas,
      titleColor: t.text,
      xAxisLabelColor: t.textSecondary,
      xAxisTitleColor: t.text,
      xAxisTickColor: t.rule,
      xAxisLineColor: t.rule,
      yAxisLabelColor: t.textSecondary,
      yAxisTitleColor: t.text,
      yAxisTickColor: t.rule,
      yAxisLineColor: t.rule,
      plotColorPalette: [t.accent, t.inkDeep, t.midGrey, t.warmGrey, t.stone].join(', '),
    },
  }
}

export function buildA6MermaidThemeVariables(tokens = A6_MERMAID_TOKENS) {
  return {
    ...buildCoreAndFlowVariables(tokens),
    ...buildTonalChartVariables(tokens),
  }
}

/**
 * Quiet editorial typography & corner polish. Kept tiny and free of
 * fill/stroke/!important so author `classDef`, `style`, and `%%{init}%%`
 * directives always win.
 */
export const A6_MERMAID_THEME_CSS = [
  '.node .label text, .nodeLabel { font-weight: 500; }',
  '.node rect, .actor { rx: 5px; ry: 5px; }',
  '.cluster rect { rx: 8px; ry: 8px; }',
  '.cluster-label text, .cluster-label span { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }',
  'text { font-variant-numeric: tabular-nums; }',
].join(' ')

/** Full `mermaid.initialize` config used inside the sandboxed renderer. */
export function buildMermaidConfig() {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    themeVariables: buildA6MermaidThemeVariables(),
    themeCSS: A6_MERMAID_THEME_CSS,
    fontFamily: A6_MERMAID_FONT_FAMILY,
    htmlLabels: false,
    markdownAutoWrap: false,
    pie: { textPosition: 0.65 },
    sequence: {
      mirrorActors: false,
      actorMargin: 44,
      width: 120,
      height: 42,
      messageMargin: 36,
    },
    flowchart: {
      htmlLabels: false,
      curve: 'stepAfter',
      padding: 16,
      nodeSpacing: 44,
      rankSpacing: 52,
      diagramPadding: 16,
    },
  }
}

/**
 * A clean Mermaid diagram last drawn with an older default look (or before
 * there was one). Errors, unrendered and edited-but-unrendered diagrams are
 * left alone: re-rendering those is the author's call.
 */
export function needsA6ThemeUpgrade(props = {}) {
  if ((props.renderer || 'mermaid') !== 'mermaid') return false
  if (!props.lastGoodOutput || props.renderError) return false
  if (props.rendererTheme === A6_MERMAID_THEME_ID) return false
  return getComputedStatus(props) === 'ready'
}
