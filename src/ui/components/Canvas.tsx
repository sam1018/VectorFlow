import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { serializeSvg, type RasterImage, type VectorDocument } from '../../engine'
import { applyEdits, useStudio } from '../store'
import { fitToView, pane, zoomBy } from '../view'

/**
 * The workspace: the source image and the vector result under one shared zoom and
 * pan, so the two can be compared at the same place and scale.
 */
export function Canvas({ onChoose }: { onChoose(): void }) {
  const source = useStudio((s) => s.source)
  const result = useStudio((s) => s.result)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  const mode = useStudio((s) => s.mode)
  const split = useStudio((s) => s.split)
  const onionOpacity = useStudio((s) => s.onionOpacity)
  const zoom = useStudio((s) => s.zoom)
  const panX = useStudio((s) => s.panX)
  const panY = useStudio((s) => s.panY)
  const fitRequest = useStudio((s) => s.fitRequest)
  const set = useStudio((s) => s.set)

  const container = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const paneWidth = mode === 'side' ? size.width / 2 : size.width

  useEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Fit when an image is opened, when the layout changes the pane, and on request.
  const imageKey = source?.image
  useEffect(() => {
    pane.width = paneWidth
    pane.height = size.height
    fitToView()
  }, [imageKey, fitRequest, paneWidth > 0, size.height > 0, mode])
  useEffect(() => {
    pane.width = paneWidth
    pane.height = size.height
  }, [paneWidth, size.height])

  // Wheel: scroll pans, pinch or Ctrl/Cmd + scroll zooms about the pointer.
  useEffect(() => {
    const element = container.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (!useStudio.getState().source) return
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) {
        const rect = element.getBoundingClientRect()
        const x = (event.clientX - rect.left) % (pane.width || 1)
        zoomBy(Math.exp(-event.deltaY * 0.01), x, event.clientY - rect.top)
      } else {
        const state = useStudio.getState()
        state.set({ panX: state.panX - event.deltaX, panY: state.panY - event.deltaY })
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  // Drag to pan.
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const onPointerDown = (event: React.PointerEvent) => {
    if (!source || event.button !== 0) return
    drag.current = { x: event.clientX, y: event.clientY, panX, panY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: React.PointerEvent) => {
    if (!drag.current) return
    set({ panX: drag.current.panX + event.clientX - drag.current.x, panY: drag.current.panY + event.clientY - drag.current.y })
  }
  const onPointerUp = () => {
    drag.current = null
  }

  const doc = useMemo(() => (result ? applyEdits(result.doc, edits, hideBackground) : null), [result, edits, hideBackground])
  // The vector is shown as the very SVG that would be downloaded, so what is seen is what is exported.
  const [svgUrl, setSvgUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!doc) {
      setSvgUrl(null)
      return
    }
    const url = URL.createObjectURL(new Blob([serializeSvg(doc)], { type: 'image/svg+xml' }))
    setSvgUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [doc])

  if (!source) {
    return (
      <div ref={container} className="flex h-full items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-[15px] font-medium">Drop an image here to vectorize it</p>
          <p className="mt-1 text-muted">PNG, JPG or WebP. It stays on this computer.</p>
          <button
            onClick={onChoose}
            className="mt-5 rounded bg-accent px-3.5 py-1.5 font-medium text-accent-ink hover:brightness-110"
          >
            Choose an image
          </button>
        </div>
      </div>
    )
  }

  const { width, height } = source.image
  const transform = `translate(${panX}px, ${panY}px) scale(${zoom})`
  const layer = (children: ReactNode) => (
    <div className="absolute left-0 top-0 origin-top-left" style={{ width, height, transform }}>
      {children}
    </div>
  )
  const raster = layer(<Raster image={source.image} pixelated={zoom >= 2} />)
  const vector = (
    <>
      {layer(svgUrl && <img src={svgUrl} width={width} height={height} alt="" draggable={false} className="block max-w-none select-none" />)}
      {doc && <XRay doc={doc} panX={panX} panY={panY} zoom={zoom} />}
    </>
  )
  const tag = (text: string, side: 'left' | 'right') => (
    <span className={`pointer-events-none absolute top-2 ${side === 'left' ? 'left-2' : 'right-2'} rounded bg-surround/80 px-1.5 py-0.5 text-[11px] text-muted`}>
      {text}
    </span>
  )

  return (
    <div
      ref={container}
      className="relative h-full cursor-grab touch-none overflow-hidden active:cursor-grabbing"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {mode === 'side' && (
        <>
          <div className="checker absolute inset-y-0 left-0 w-1/2 overflow-hidden border-r border-line">
            {raster}
            {tag('Original', 'left')}
          </div>
          <div className="checker absolute inset-y-0 right-0 w-1/2 overflow-hidden">
            {vector}
            {tag('Vector', 'right')}
          </div>
        </>
      )}
      {mode === 'slider' && (
        <>
          <div className="checker absolute inset-0 overflow-hidden">{raster}</div>
          <div className="checker absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 0 0 ${split * 100}%)` }}>
            {vector}
          </div>
          {tag('Original', 'left')}
          {tag('Vector', 'right')}
          <Divider split={split} width={size.width} onChange={(value) => set({ split: value })} />
        </>
      )}
      {mode === 'onion' && (
        <>
          <div className="checker absolute inset-0 overflow-hidden">{raster}</div>
          <div className="absolute inset-0 overflow-hidden" style={{ opacity: onionOpacity }}>
            {vector}
          </div>
        </>
      )}
    </div>
  )
}

function Raster({ image, pixelated }: { image: RasterImage; pixelated: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = ref.current?.getContext('2d')
    if (!context) return
    context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
  }, [image])
  return (
    <canvas
      ref={ref}
      width={image.width}
      height={image.height}
      className="block"
      style={{ imageRendering: pixelated ? 'pixelated' : 'auto' }}
    />
  )
}

/** The draggable line between original and vector in slider mode. */
function Divider({ split, width, onChange }: { split: number; width: number; onChange(value: number): void }) {
  const move = (event: React.PointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const rect = event.currentTarget.parentElement!.getBoundingClientRect()
    onChange(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)))
  }
  return (
    <div
      role="slider"
      aria-label="Position of the divider between original and vector"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(split * 100)}
      tabIndex={0}
      className="absolute inset-y-0 z-10 -ml-2 w-4 cursor-ew-resize"
      style={{ left: split * width }}
      onPointerDown={(event) => {
        event.stopPropagation()
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={move}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') onChange(Math.max(0, split - 0.02))
        if (event.key === 'ArrowRight') onChange(Math.min(1, split + 0.02))
      }}
    >
      <div className="absolute inset-y-0 left-1/2 w-px bg-accent" />
      <div className="absolute left-1/2 top-1/2 h-8 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-accent" />
    </div>
  )
}

/**
 * The X-Ray overlay: the actual paths, anchor points and control handles of the
 * document, drawn at a constant size on screen whatever the zoom.
 */
function XRay({ doc, panX, panY, zoom }: { doc: VectorDocument; panX: number; panY: number; zoom: number }) {
  const xray = useStudio((s) => s.xray)
  const showOutlines = useStudio((s) => s.xrayOutlines)
  const showAnchors = useStudio((s) => s.xrayAnchors)
  const showHandles = useStudio((s) => s.xrayHandles)
  const selected = useStudio((s) => s.selected)

  const geometry = useMemo(() => {
    let outlines = ''
    let anchors = ''
    let handleLines = ''
    let handleDots = ''
    let selectedOutline = ''
    for (const shape of doc.shapes) {
      if (!shape.visible) continue
      let d = ''
      for (const sub of shape.subpaths) {
        let x = sub.start.x
        let y = sub.start.y
        d += `M${x} ${y}`
        // An open centreline has an anchor at its start as well as at each segment's end.
        if (sub.closed === false) anchors += `M${x} ${y}h0`
        for (const seg of sub.segs) {
          if (seg.t === 'L') {
            d += `L${seg.x} ${seg.y}`
          } else {
            d += `C${seg.x1} ${seg.y1} ${seg.x2} ${seg.y2} ${seg.x} ${seg.y}`
            handleLines += `M${x} ${y}L${seg.x1} ${seg.y1}M${seg.x} ${seg.y}L${seg.x2} ${seg.y2}`
            handleDots += `M${seg.x1} ${seg.y1}h0M${seg.x2} ${seg.y2}h0`
          }
          // A zero-length stroke with a square cap draws as a square of the stroke's width.
          anchors += `M${seg.x} ${seg.y}h0`
          x = seg.x
          y = seg.y
        }
        if (sub.closed !== false) d += 'Z'
      }
      outlines += d
      if (shape.id === selected) selectedOutline = d
    }
    return { outlines, anchors, handleLines, handleDots, selectedOutline }
  }, [doc, selected])

  if (!xray && !geometry.selectedOutline) return null
  const fixed = { vectorEffect: 'non-scaling-stroke' as const, fill: 'none' }
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full">
      <g transform={`translate(${panX} ${panY}) scale(${zoom})`}>
        {xray && showOutlines && (
          <>
            <path d={geometry.outlines} {...fixed} stroke="#1b1c1f" strokeOpacity={0.55} strokeWidth={2.5} />
            <path d={geometry.outlines} {...fixed} stroke="var(--color-accent)" strokeWidth={1} />
          </>
        )}
        {xray && showHandles && (
          <>
            <path d={geometry.handleLines} {...fixed} stroke="#1b1c1f" strokeOpacity={0.5} strokeWidth={2} />
            <path d={geometry.handleLines} {...fixed} stroke="#ffffff" strokeWidth={0.75} />
            <path d={geometry.handleDots} {...fixed} stroke="#1b1c1f" strokeWidth={6} strokeLinecap="round" />
            <path d={geometry.handleDots} {...fixed} stroke="#ffffff" strokeWidth={4} strokeLinecap="round" />
          </>
        )}
        {xray && showAnchors && (
          <>
            <path d={geometry.anchors} {...fixed} stroke="#1b1c1f" strokeWidth={7} strokeLinecap="square" />
            <path d={geometry.anchors} {...fixed} stroke="#ffffff" strokeWidth={4.5} strokeLinecap="square" />
          </>
        )}
        {geometry.selectedOutline && (
          <>
            <path d={geometry.selectedOutline} {...fixed} stroke="#1b1c1f" strokeWidth={4} />
            <path d={geometry.selectedOutline} {...fixed} stroke="var(--color-accent)" strokeWidth={2} />
          </>
        )}
      </g>
    </svg>
  )
}
