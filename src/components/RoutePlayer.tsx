import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { Marker, useMap } from 'react-leaflet'
import { buildPlaybackTimeline, samplePlayback } from '../lib/playback'
import { useStore } from '../store/useStore'
import type { Line, Project } from '../types'

const SPEEDS = [1, 2, 4, 10] as const
const FOLLOW_ZOOM = 16

function safeColor(color: string): string {
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : '#dc2626'
}

function busSvg(color: string): string {
  const fill = safeColor(color)
  // Side-view bus icon facing right; flipped with scaleX(-1) when moving west.
  return `
    <div class="bus-icon-wrap" style="width:36px;height:26px;transform:translate(-50%,-50%);transition:transform 80ms linear;filter:drop-shadow(0 1px 2px rgba(15,23,42,0.55));">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 26" width="36" height="26">
        <rect x="2" y="3" width="32" height="17" rx="4" fill="${fill}" stroke="#ffffff" stroke-width="2" />
        <rect x="5" y="6" width="6" height="6" rx="1" fill="#ffffff" fill-opacity="0.92" />
        <rect x="13" y="6" width="6" height="6" rx="1" fill="#ffffff" fill-opacity="0.92" />
        <rect x="21" y="6" width="6" height="6" rx="1" fill="#ffffff" fill-opacity="0.92" />
        <path d="M29 6h2.2a1.3 1.3 0 0 1 1.3 1.3V12H29V6z" fill="#ffffff" fill-opacity="0.95" />
        <circle cx="9.5" cy="20.5" r="3.4" fill="#0f172a" stroke="#ffffff" stroke-width="1.5" />
        <circle cx="26.5" cy="20.5" r="3.4" fill="#0f172a" stroke="#ffffff" stroke-width="1.5" />
      </svg>
    </div>
  `
}

function ActiveRoutePlayer({ line, project }: { line: Line; project: Project }) {
  const stopPlayback = useStore((s) => s.stopPlayback)
  const map = useMap()

  const timeline = useMemo(
    () => buildPlaybackTimeline(line, project.nodes),
    [line, project.nodes],
  )

  const [paused, setPaused] = useState(false)
  const [finished, setFinished] = useState(false)
  const [speedIndex, setSpeedIndex] = useState(0)
  const [progress, setProgress] = useState(0)
  const [branchInfo, setBranchInfo] = useState<{
    index: number
    label: string
  }>(() => ({
    index: 0,
    label: timeline.branches[0]?.label ?? '',
  }))

  const elapsedRef = useRef(0)
  const pausedRef = useRef(paused)
  const speedRef = useRef<number>(SPEEDS[0])
  const markerRef = useRef<L.Marker | null>(null)
  const facingLeftRef = useRef(false)
  const didInitZoomRef = useRef(false)
  const controlsRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  useEffect(() => {
    speedRef.current = SPEEDS[speedIndex]
  }, [speedIndex])

  const busIcon = useMemo(
    () =>
      L.divIcon({
        className: 'busmap-bus-marker',
        html: busSvg(line.color),
        iconSize: [0, 0],
      }),
    [line.color],
  )

  // Prevent clicks/scrolls on the floating control bar from reaching the map.
  useEffect(() => {
    const el = controlsRef.current
    if (!el) return
    L.DomEvent.disableClickPropagation(el)
    L.DomEvent.disableScrollPropagation(el)
  }, [])

  // Drive the bus marker and follow it with the map camera via requestAnimationFrame.
  useEffect(() => {
    if (timeline.branches.length === 0) return
    let rafId = 0
    let lastTime: number | null = null
    let lastUiUpdate = 0

    const applySample = (elapsedS: number, forceUi: boolean) => {
      const sample = samplePlayback(timeline, elapsedS)
      if (!sample) return
      const marker = markerRef.current
      if (marker) {
        marker.setLatLng(sample.position)
        const wrap = marker.getElement()?.querySelector('.bus-icon-wrap') as
          | HTMLElement
          | null
        if (wrap && facingLeftRef.current !== sample.facingLeft) {
          facingLeftRef.current = sample.facingLeft
          wrap.style.transform = sample.facingLeft
            ? 'translate(-50%,-50%) scaleX(-1)'
            : 'translate(-50%,-50%)'
        }
      }
      const zoom = didInitZoomRef.current
        ? map.getZoom()
        : Math.max(map.getZoom(), FOLLOW_ZOOM)
      didInitZoomRef.current = true
      map.setView(sample.position, zoom, { animate: false })
      const now = performance.now()
      if (forceUi || now - lastUiUpdate > 80 || sample.finished) {
        lastUiUpdate = now
        setProgress(sample.progress)
        setBranchInfo((prev) =>
          prev.index === sample.branchIndex && prev.label === sample.branchLabel
            ? prev
            : { index: sample.branchIndex, label: sample.branchLabel },
        )
        if (sample.finished) {
          setFinished(true)
          setPaused(true)
        }
      }
    }

    const tick = (now: number) => {
      if (lastTime !== null && !pausedRef.current) {
        const dt = Math.min((now - lastTime) / 1000, 0.1)
        elapsedRef.current = Math.min(
          timeline.totalDurationS,
          elapsedRef.current + dt * speedRef.current,
        )
        applySample(elapsedRef.current, false)
      }
      lastTime = now
      rafId = requestAnimationFrame(tick)
    }

    applySample(elapsedRef.current, true)
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [map, timeline])

  const initialPos = timeline.branches[0]?.points[0]
  if (!initialPos) return null

  function seekTo(nextElapsed: number, resumeIfFinished = false) {
    const clamped = Math.max(0, Math.min(timeline.totalDurationS, nextElapsed))
    elapsedRef.current = clamped
    const sample = samplePlayback(timeline, clamped)
    if (!sample) return
    setFinished(sample.finished)
    if (resumeIfFinished && !sample.finished) {
      setPaused(false)
    }
    setProgress(sample.progress)
    setBranchInfo({ index: sample.branchIndex, label: sample.branchLabel })
    const marker = markerRef.current
    if (marker) {
      marker.setLatLng(sample.position)
      const wrap = marker.getElement()?.querySelector('.bus-icon-wrap') as
        | HTMLElement
        | null
      if (wrap && facingLeftRef.current !== sample.facingLeft) {
        facingLeftRef.current = sample.facingLeft
        wrap.style.transform = sample.facingLeft
          ? 'translate(-50%,-50%) scaleX(-1)'
          : 'translate(-50%,-50%)'
      }
    }
    map.setView(sample.position, map.getZoom(), { animate: false })
  }

  function togglePlay() {
    if (finished) {
      seekTo(0, true)
    } else {
      setPaused((value) => !value)
    }
  }

  function scrub(nextFraction: number) {
    seekTo(nextFraction * timeline.totalDurationS)
  }

  function selectBranch(index: number) {
    const branch = timeline.branches[index]
    if (!branch) return
    seekTo(branch.startS, finished)
  }

  return (
    <>
      <Marker
        ref={markerRef}
        position={initialPos}
        icon={busIcon}
        interactive={false}
        zIndexOffset={1000}
      />

      <div
        ref={controlsRef}
        className="pointer-events-auto absolute bottom-5 left-1/2 z-[1000] flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur"
      >
        <span
          className="h-3 w-3 shrink-0 rounded-sm"
          style={{ backgroundColor: line.color }}
        />
        <div className="min-w-0 max-w-[140px]">
          <div className="truncate font-semibold text-slate-900">
            {line.name}
          </div>
        </div>

        {timeline.branches.length > 1 && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() =>
                selectBranch(
                  (branchInfo.index - 1 + timeline.branches.length) %
                    timeline.branches.length,
                )
              }
              title="Previous branch"
              aria-label="Previous branch"
              className="rounded border border-slate-300 px-1.5 py-1 text-slate-700 hover:bg-slate-100"
            >
              ‹
            </button>
            <select
              value={branchInfo.index}
              onChange={(event) => selectBranch(Number(event.target.value))}
              aria-label="Select branch"
              className="max-w-[150px] truncate rounded border border-slate-300 bg-white px-1.5 py-1 text-slate-700"
            >
              {timeline.branches.map((branch, idx) => (
                <option key={`${branch.groupId}-${idx}`} value={idx}>
                  {idx + 1}/{timeline.branches.length}: {branch.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                selectBranch((branchInfo.index + 1) % timeline.branches.length)
              }
              title="Next branch"
              aria-label="Next branch"
              className="rounded border border-slate-300 px-1.5 py-1 text-slate-700 hover:bg-slate-100"
            >
              ›
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={togglePlay}
          title={finished ? 'Replay' : paused ? 'Resume' : 'Pause'}
          className="shrink-0 rounded bg-slate-900 px-2.5 py-1 text-white hover:bg-slate-800"
        >
          {finished ? '↺ Replay' : paused ? '▶' : '❚❚'}
        </button>

        <input
          type="range"
          min={0}
          max={1000}
          value={Math.round(progress * 1000)}
          onChange={(event) => scrub(Number(event.target.value) / 1000)}
          aria-label="Route playback progress"
          className="w-28 accent-slate-900"
        />

        <button
          type="button"
          onClick={() => setSpeedIndex((i) => (i + 1) % SPEEDS.length)}
          title="Change playback speed"
          className="w-10 shrink-0 rounded border border-slate-300 px-1.5 py-1 text-center font-medium text-slate-700 hover:bg-slate-100"
        >
          {SPEEDS[speedIndex]}×
        </button>

        <button
          type="button"
          onClick={stopPlayback}
          title="Exit playback (Esc)"
          className="shrink-0 rounded px-1.5 py-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        >
          ✕
        </button>
      </div>
    </>
  )
}

export function RoutePlayer({ project }: { project: Project }) {
  const playingLineId = useStore((s) => s.playingLineId)
  const line = playingLineId ? project.lines[playingLineId] : undefined
  if (!line) return null
  return <ActiveRoutePlayer key={line.id} line={line} project={project} />
}
