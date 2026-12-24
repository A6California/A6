/**
 * A6 Canvas Engine — Context Menu SVG Icons
 *
 * Pure icon components shared by ShapeContextMenu and CanvasContextMenu sections.
 */

export function ImageExportIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
}

export function SvgExportIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 3v4a1 1 0 001 1h4"/><path d="M17 21H7a2 2 0 01-2-2V5a2 2 0 012-2h7l5 5v11a2 2 0 01-2 2z"/><path d="M9 17l3-3 3 3" strokeWidth="1.5"/></svg>
}

export function TextExportIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 3v4a1 1 0 001 1h4"/><path d="M17 21H7a2 2 0 01-2-2V5a2 2 0 012-2h7l5 5v11a2 2 0 01-2 2z"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="13" y2="17"/></svg>
}

export function DownloadIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
}

export function AcceptIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 6L9 17l-5-5"/></svg>
}

export function GrowIcon({ direction }) {
  if (direction === 'flow') {
    return (
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
        <rect x="1" y="5" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="8.5" y="1" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="8.5" y="9" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="16" y="5" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <path d="M6 7l2.5-4M6 7l2.5 4M13.5 3L16 7M13.5 11L16 7" stroke="currentColor" strokeWidth="1.2"/>
      </svg>
    )
  }
  if (direction === 'down') {
    return (
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
        <rect x="8" y="1" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="1" y="9" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="15" y="9" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <path d="M11 5v2.5M11 7.5H4V9M11 7.5h7V9" stroke="currentColor" strokeWidth="1.2"/>
      </svg>
    )
  }
  if (direction === 'up') {
    return (
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
        <rect x="1" y="1" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="15" y="1" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <rect x="8" y="9" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
        <path d="M11 9V6.5M11 6.5H4V5M11 6.5h7V5" stroke="currentColor" strokeWidth="1.2"/>
      </svg>
    )
  }
  return (
    <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
      <rect x="1" y="5" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
      <rect x="15" y="1" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
      <rect x="15" y="9" width="6" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.2"/>
      <path d="M7 7h4.5M11.5 7V3h3.5M11.5 7v4H15" stroke="currentColor" strokeWidth="1.2"/>
    </svg>
  )
}

export function NotesIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg>
}

export function GroupIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2.5" y="2.5" width="19" height="19" rx="2" strokeDasharray="3 2.5"/><rect x="6.5" y="6.5" width="6" height="6" rx="1"/><rect x="11.5" y="11.5" width="6" height="6" rx="1"/></svg>
}

export function UngroupIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/><path d="M15 4h5v5M4 15v5h5" strokeOpacity="0.45"/></svg>
}

export function CopyIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
}

export function MatchSizeIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/><path d="M11 7h2M7 11v2M17 13v-2M13 17h-2"/></svg>
}

export function AlignLeftIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4v16"/><rect x="8" y="6" width="10" height="4" rx="0.5"/><rect x="8" y="14" width="7" height="4" rx="0.5"/></svg>
}

export function AlignCenterIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 4v16"/><rect x="6" y="6" width="12" height="4" rx="0.5"/><rect x="8" y="14" width="8" height="4" rx="0.5"/></svg>
}

export function AlignRightIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 4v16"/><rect x="6" y="6" width="10" height="4" rx="0.5"/><rect x="9" y="14" width="7" height="4" rx="0.5"/></svg>
}

export function AlignTopIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16"/><rect x="6" y="8" width="4" height="10" rx="0.5"/><rect x="14" y="8" width="4" height="7" rx="0.5"/></svg>
}

export function AlignMiddleIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 12h16"/><rect x="6" y="6" width="4" height="12" rx="0.5"/><rect x="14" y="8" width="4" height="8" rx="0.5"/></svg>
}

export function AlignBottomIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 20h16"/><rect x="6" y="6" width="4" height="10" rx="0.5"/><rect x="14" y="9" width="4" height="7" rx="0.5"/></svg>
}

export function DistributeHIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4v16M20 4v16"/><rect x="8" y="8" width="3" height="8" rx="0.5"/><rect x="13" y="8" width="3" height="8" rx="0.5"/></svg>
}

export function DistributeVIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16M4 20h16"/><rect x="8" y="8" width="8" height="3" rx="0.5"/><rect x="8" y="13" width="8" height="3" rx="0.5"/></svg>
}

export function ZoomIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
}

export function LockIcon({ size = 13, ...place }) {
  return <svg {...place} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>
}

export function TrashIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>
}

export function LayerFrontIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="8" y="8" width="13" height="13" rx="1.5"/><rect x="3" y="3" width="13" height="13" rx="1.5" strokeOpacity="0.4"/></svg>
}

export function LayerUpIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
}

export function LayerDownIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>
}

export function LayerBackIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="13" height="13" rx="1.5"/><rect x="8" y="8" width="13" height="13" rx="1.5" strokeOpacity="0.4"/></svg>
}

export function RotateCwIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 4v6h-6"/><path d="M20.49 15a9 9 0 11-2.12-9.36L23 10"/></svg>
}

export function ResetFramingIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12a9 9 0 1018 0 9 9 0 00-18 0"/><path d="M3 12h6"/><path d="M21 12h-6"/></svg>
}

export function AdjustInFrameIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 3v12a3 3 0 003 3h12"/><path d="M18 9V6a3 3 0 00-3-3H9a3 3 0 00-3 3v3"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/></svg>
}

export function DoneAdjustIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 6L9 17l-5-5"/></svg>
}

export function HairlineIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="4" y="4" width="16" height="16" rx="1"/></svg>
}

export function PolaroidIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="16" rx="1"/><line x1="3" y1="9" x2="21" y2="9" strokeOpacity="0.35"/></svg>
}

export function PasteIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>
}

export function NoteSmallIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="18" rx="2"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="14" x2="14" y2="14"/></svg>
}

export function TextSmallIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>
}
