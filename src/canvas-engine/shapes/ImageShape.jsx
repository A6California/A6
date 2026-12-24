/**
 * A6 Canvas Engine — Image Shape
 *
 * Renders an image (URL or base64). Shows a placeholder while loading, and a
 * distinct error view when initial load or an upgrade fails.
 * Optional: hairline border, white matte frame.
 *
 * Normal mode: cover + pan/zoom inside frame (imageFillScale, imagePanX/Y).
 * Framing mode + page anchor: bitmap fixed on canvas (imageWorldCX/Y/W/H); moving/resizing
 * the shape only changes the crop. Dimmed overflow shows what you are cutting.
 * Option/Alt insets from the center. After crop, resize scales pan with the frame
 * so the subject does not slide. Orange handles scale about that center.
 * Rotation ≠ 0 uses legacy layout.
 *
 * Src swaps (blob: → data: → https after upload) must not flash a placeholder.
 * We keep the last painted bitmap in a bottom layer until the next src has
 * decoded into a top layer — never blank the single <img> by changing its src.
 */
import { useState, memo, useEffect, useRef } from 'react'
import { useCanvasStore } from '../core/store'
import {
  layoutFromShape,
  layoutWorldInViewport,
  canUseImageWorldAnchor,
  getImageMatteCaption,
} from '../utils/imageFill'
import { canvasNoteElevationShadow } from '../utils/canvasElevationShadow'
import { setImagePaintedSrc } from '../utils/imagePaintRegistry'
import { resolveAssetSrc } from '../../lib/asset-src.js'

const MAX_DECODED_IMAGE_CACHE = 250
const decodedImageDims = new Map()

function rememberDecodedImage(src, nw, nh) {
  if (!src) return
  if (decodedImageDims.has(src)) decodedImageDims.delete(src)
  decodedImageDims.set(src, { nw: nw || 0, nh: nh || 0 })
  if (decodedImageDims.size > MAX_DECODED_IMAGE_CACHE) {
    const oldest = decodedImageDims.keys().next().value
    if (oldest !== undefined) decodedImageDims.delete(oldest)
  }
}

function hashSlice(seed, str, start, end, prime) {
  let h = seed >>> 0
  for (let i = start; i < end; i += 1) {
    h = Math.imul(h ^ str.charCodeAt(i), prime) >>> 0
  }
  return h
}

/** Collision-resistant key fingerprint for long data URLs and CDN URLs. */
export function srcFingerprint(src) {
  if (!src) return ''
  const len = src.length
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b1
  if (len <= 4096) {
    h1 = hashSlice(h1, src, 0, len, 0x01000193)
    h2 = hashSlice(h2, src, 0, len, 0x85ebca6b)
  } else {
    h1 = hashSlice(h1, src, 0, 256, 0x01000193)
    h2 = hashSlice(h2, src, len - 256, len, 0x85ebca6b)
    const stride = (len - 512) / 16
    for (let i = 0; i < 16; i += 1) {
      const start = 256 + Math.floor(i * stride)
      const end = Math.min(len - 256, start + 128)
      h1 = hashSlice(h1, src, start, end, 0x01000193)
      h2 = hashSlice(h2, src, start, end, 0x85ebca6b)
    }
  }
  const mid = Math.floor(len / 2)
  return `${len}:${h1.toString(36)}:${h2.toString(36)}:${src.slice(0, 24)}|${src.slice(mid, mid + 24)}|${src.slice(-24)}`
}

function paintKind(url) {
  if (!url) return 'none'
  if (url.startsWith('blob:')) return 'blob'
  if (url.startsWith('data:')) return 'data'
  if (url.startsWith('a6-asset://') || url.startsWith('/a6-asset/')) return 'asset'
  if (url.startsWith('https:') || url.startsWith('http:')) return 'https'
  return 'other'
}

function isStaleLoadedSrc(shapeId, loadedSrc, liveSrc) {
  if (!loadedSrc || loadedSrc !== liveSrc) return true
  const cur = useCanvasStore.getState().shapes[shapeId]
  if (!cur) return true
  return cur.type !== 'image' || resolveAssetSrc(cur.props?.src ?? '') !== loadedSrc
}

function persistNaturalDims(shapeId, resolvedSrc, nw, nh) {
  if (!nw || !nh) return
  const store = useCanvasStore.getState()
  const cur = store.shapes[shapeId]
  if (!cur || cur.type !== 'image') return
  if (resolveAssetSrc(cur.props?.src ?? '') !== resolvedSrc) return
  if (cur.props.naturalW === nw && cur.props.naturalH === nh) return
  store.updateShape(shapeId, {
    props: { ...cur.props, naturalW: nw, naturalH: nh },
  })
}

function pickTopSrc(displaySrc, pendingSrc, src) {
  if (pendingSrc && pendingSrc !== displaySrc) return pendingSrc
  if (!displaySrc && src) return src
  return null
}

function buildImageRootClass({ visuallyReady, error, matteFrame, hairlineBorder, framingHere }) {
  return [
    'nce-image',
    error ? 'nce-image--error' : '',
    !visuallyReady && !error ? 'nce-image--loading' : '',
    matteFrame ? 'nce-image--matte' : '',
    hairlineBorder ? 'nce-image--hairline' : '',
    framingHere ? 'nce-image--cropping' : '',
  ].filter(Boolean).join(' ')
}

function computeCropGhostLayout(framingHere, error, hasSrc, worldLay, layout) {
  if (!framingHere || error || !hasSrc) return null
  if (worldLay) return worldLay
  if (!layout) return null
  return {
    imgLeft: layout.vw / 2 + layout.panX - layout.imgW / 2,
    imgTop: layout.vh / 2 + layout.panY - layout.imgH / 2,
    imgW: layout.imgW,
    imgH: layout.imgH,
  }
}

function ImageViewportFrame({ matteFrame, children }) {
  const cls = matteFrame ? 'nce-image__matte-body' : 'nce-image__viewport'
  return (
    <div className={cls} data-nce-image-pan>
      {children}
    </div>
  )
}

function ImageBitmapLayers({ displaySrc, topSrc, alt, imgStyle, keyPrefix = '', onLayerLoad, onLayerError }) {
  const isPrimary = !keyPrefix
  const layers = []
  if (displaySrc) {
    layers.push(
      <img
        key={`${keyPrefix}paint:${srcFingerprint(displaySrc)}`}
        src={displaySrc}
        alt={alt}
        draggable={false}
        onLoad={isPrimary ? onLayerLoad(displaySrc, true) : undefined}
        style={imgStyle}
      />,
    )
  }
  if (topSrc) {
    layers.push(
      <img
        key={`${keyPrefix}pending:${srcFingerprint(topSrc)}`}
        src={topSrc}
        alt={alt}
        draggable={false}
        onLoad={isPrimary ? onLayerLoad(topSrc, true) : undefined}
        onError={isPrimary ? () => onLayerError(topSrc) : undefined}
        style={{
          ...imgStyle,
          opacity: displaySrc ? 0 : 1,
          position: displaySrc ? 'absolute' : imgStyle.position,
          inset: displaySrc ? 0 : undefined,
          pointerEvents: 'none',
        }}
      />,
    )
  }
  return layers
}

function ImageErrorView({ alt, matteFrame }) {
  return (
    <div
      className="nce-image__error"
      role="img"
      aria-label={alt ? `Image failed to load: ${alt}` : 'Image failed to load'}
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        padding: 12,
        boxSizing: 'border-box',
        background: '#FDF6F5',
        color: '#8C2A16',
        border: matteFrame ? 'none' : '1px solid rgba(180, 54, 28, 0.28)',
      }}
    >
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#B4361C" strokeWidth="1.6" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <line x1="9" y1="9" x2="15" y2="15" />
        <line x1="15" y1="9" x2="9" y2="15" />
      </svg>
      <span
        className="nce-image__error-label"
        style={{
          fontFamily: "'Inter', var(--font-sans, system-ui, sans-serif)",
          fontSize: 12,
          fontWeight: 500,
          lineHeight: 1.3,
          textAlign: 'center',
          maxWidth: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        Image failed to load
      </span>
    </div>
  )
}

function ImagePlaceholderView() {
  return (
    <svg className="nce-image__placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </svg>
  )
}

function renderActiveContent({
  error,
  alt,
  matteFrame,
  worldLay,
  framedWorld,
  canLegacyFrame,
  layout,
  displaySrc,
  src,
  fit,
  layerProps,
}) {
  if (error) return <ImageErrorView alt={alt} matteFrame={matteFrame} />

  const fillStyle = { width: '100%', height: '100%', objectFit: 'fill', display: 'block' }
  if (framedWorld && worldLay) {
    return (
      <div
        className="nce-image__viewport-inner"
        style={{ position: 'relative', width: worldLay.vw, height: worldLay.vh, overflow: 'hidden' }}
      >
        <div
          className="nce-image__fill"
          style={{ position: 'absolute', left: worldLay.imgLeft, top: worldLay.imgTop, width: worldLay.imgW, height: worldLay.imgH }}
        >
          <ImageBitmapLayers {...layerProps} imgStyle={fillStyle} />
        </div>
      </div>
    )
  }

  if (canLegacyFrame && layout) {
    return (
      <div
        className="nce-image__viewport-inner"
        style={{ position: 'relative', width: layout.vw, height: layout.vh, overflow: 'hidden' }}
      >
        <div
          className="nce-image__fill"
          style={{
            position: 'absolute',
            width: layout.imgW,
            height: layout.imgH,
            marginLeft: -layout.imgW / 2,
            marginTop: -layout.imgH / 2,
            left: '50%',
            top: '50%',
            transform: `translate(${layout.panX}px, ${layout.panY}px)`,
          }}
        >
          <ImageBitmapLayers {...layerProps} imgStyle={fillStyle} />
        </div>
      </div>
    )
  }

  if (displaySrc || src) {
    return (
      <div className="nce-image__fallback-stack" style={{ position: 'relative', width: '100%', height: '100%' }}>
        <ImageBitmapLayers {...layerProps} imgStyle={{ width: '100%', height: '100%', objectFit: fit, display: 'block' }} />
      </div>
    )
  }

  return null
}

function useImageDecodeLifecycle(shapeId, src) {
  const [paintSrc, setPaintSrc] = useState(() => (src && decodedImageDims.has(src) ? src : null))
  const [pendingSrc, setPendingSrc] = useState(null)
  const [errorSrc, setErrorSrc] = useState(null)
  const paintSrcRef = useRef(paintSrc)
  const liveSrcRef = useRef(src)
  liveSrcRef.current = src

  useEffect(() => {
    paintSrcRef.current = paintSrc
    setImagePaintedSrc(shapeId, paintSrc)
  }, [shapeId, paintSrc])

  useEffect(() => () => setImagePaintedSrc(shapeId, null), [shapeId])

  const markLoadError = (failedSrc) => {
    if (!failedSrc || failedSrc !== liveSrcRef.current) return
    paintSrcRef.current = null
    setPaintSrc(null)
    setPendingSrc((p) => (p === failedSrc ? null : p))
    setErrorSrc(failedSrc)
    setImagePaintedSrc(shapeId, null)
  }

  const promoteLoaded = (loadedSrc, nw, nh) => {
    rememberDecodedImage(loadedSrc, nw, nh)
    paintSrcRef.current = loadedSrc
    setPaintSrc(loadedSrc)
    setPendingSrc((p) => (p === loadedSrc ? null : p))
    setErrorSrc(null)
    persistNaturalDims(shapeId, loadedSrc, nw, nh)
  }

  useEffect(() => {
    if (!src) {
      paintSrcRef.current = null
      setPaintSrc(null)
      setPendingSrc(null)
      setErrorSrc(null)
      setImagePaintedSrc(shapeId, null)
      return
    }
    if (src === paintSrcRef.current) {
      setPendingSrc(null)
      setErrorSrc(null)
      return
    }
    if (decodedImageDims.has(src)) {
      paintSrcRef.current = src
      setPaintSrc(src)
      setPendingSrc(null)
      setErrorSrc(null)
      return
    }

    let cancelled = false
    setPendingSrc(src)
    setErrorSrc(null)

    const img = new Image()
    const commit = () => {
      if (cancelled || isStaleLoadedSrc(shapeId, src, liveSrcRef.current)) return
      promoteLoaded(src, img.naturalWidth, img.naturalHeight)
    }
    img.onload = commit
    img.onerror = () => {
      if (!cancelled) markLoadError(src)
    }
    img.src = src
    if (img.complete && img.naturalWidth > 0) commit()
    return () => { cancelled = true }
  }, [src, shapeId])

  const onLayerLoad = (loadedSrc, isPrimary = true) => (e) => {
    if (!isPrimary || isStaleLoadedSrc(shapeId, loadedSrc, liveSrcRef.current)) return
    const el = e.currentTarget
    promoteLoaded(loadedSrc, el.naturalWidth, el.naturalHeight)
  }

  return { paintSrc, pendingSrc, errorSrc, onLayerLoad, onLayerError: markLoadError }
}

export const ImageShape = memo(function ImageShape({ shape }) {
  const src = resolveAssetSrc(shape.props.src ?? '')
  const fit = shape.props.fit ?? 'cover'
  const alt = shape.props.alt ?? ''
  const matteFrame = !!shape.props.matteFrame
  const hairlineBorder = !!shape.props.hairlineBorder
  const framingHere = useCanvasStore((s) => s.imageFramingShapeId === shape.id)

  const { paintSrc, pendingSrc, errorSrc, onLayerLoad, onLayerError } = useImageDecodeLifecycle(shape.id, src)

  const error = Boolean(src && errorSrc === src)
  const displaySrc = src && !error ? paintSrc : null
  const visuallyReady = Boolean(displaySrc)
  const topSrc = error ? null : pickTopSrc(displaySrc, pendingSrc, src)
  const rootClass = buildImageRootClass({ visuallyReady, error, matteFrame, hairlineBorder, framingHere })

  const { nw, nh, layout } = layoutFromShape(shape)
  const canLegacyFrame = Boolean(!error && (displaySrc || src) && nw > 0 && nh > 0 && layout)
  const worldLay = framingHere && canUseImageWorldAnchor(shape) ? layoutWorldInViewport(shape) : null
  const framedWorld = Boolean(worldLay && !error && (displaySrc || src))
  const layerProps = { displaySrc, topSrc, alt, onLayerLoad, onLayerError }
  const cropGhostLay = computeCropGhostLayout(framingHere, error, Boolean(displaySrc || src), worldLay, layout)
  const matteCaption = matteFrame ? getImageMatteCaption(shape) : ''
  const rootStyle = matteFrame ? { boxShadow: canvasNoteElevationShadow('#FFFFFF') } : undefined

  return (
    <div
      className={rootClass}
      style={rootStyle}
      data-nce-image-src={src ? '1' : '0'}
      data-nce-image-ready={visuallyReady ? '1' : '0'}
      data-nce-image-error={error ? '1' : '0'}
      data-nce-image-paint={error ? 'none' : paintKind(displaySrc)}
    >
      <ImageViewportFrame matteFrame={matteFrame}>
        {cropGhostLay && (
          <div className="nce-image__crop-ghost" data-testid="image-crop-ghost" aria-hidden="true">
            <div
              className="nce-image__fill"
              style={{ position: 'absolute', left: cropGhostLay.imgLeft, top: cropGhostLay.imgTop, width: cropGhostLay.imgW, height: cropGhostLay.imgH }}
            >
              <ImageBitmapLayers
                {...layerProps}
                imgStyle={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }}
                keyPrefix="ghost:"
              />
            </div>
          </div>
        )}
        {renderActiveContent({
          error, alt, matteFrame, worldLay, framedWorld, canLegacyFrame, layout, displaySrc, src, fit, layerProps,
        })}
        {!error && !displaySrc && <ImagePlaceholderView />}
      </ImageViewportFrame>
      {matteFrame && matteCaption ? (
        <div className="nce-image__matte-caption" title={matteCaption}>
          <span className="nce-image__matte-caption-text">{matteCaption}</span>
        </div>
      ) : null}
    </div>
  )
})
