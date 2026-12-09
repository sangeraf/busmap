import { lineChains } from './lines'
import { distanceM } from './nodes'
import type { GroupId, LatLng, Line, MapNode, NodeId } from '../types'

const BRANCH_PAUSE_S = 0.6
/** 1× playback speed: 4 seconds per kilometre (250 m/s). */
const SECONDS_PER_KM = 4
const BASE_SPEED_MPS = 1000 / SECONDS_PER_KM
const MIN_BRANCH_DURATION_S = 0.5

export interface PlaybackBranch {
  groupId: GroupId
  label: string
  points: LatLng[]
  cumDistM: number[]
  lengthM: number
  startS: number
  endS: number
}

export interface PlaybackTimeline {
  branches: PlaybackBranch[]
  totalDurationS: number
  bounds: [LatLng, LatLng] | null
}

export interface PlaybackSample {
  position: LatLng
  facingLeft: boolean
  branchIndex: number
  branchLabel: string
  progress: number
  finished: boolean
}

function samePoint(a: LatLng, b: LatLng): boolean {
  return Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Collects only real stops (never waypoints) served by the given line.
 */
export function routeStopIds(
  line: Line,
  nodes: Record<NodeId, MapNode>,
): Set<NodeId> {
  const ids = new Set<NodeId>()
  for (const segment of line.segments) {
    if (nodes[segment.from]?.kind === 'stop') ids.add(segment.from)
    if (nodes[segment.to]?.kind === 'stop') ids.add(segment.to)
  }
  return ids
}

/**
 * Builds a sequential playback timeline covering every non-empty branch
 * (and any detached chains) of a line.
 */
export function buildPlaybackTimeline(
  line: Line,
  nodes: Record<NodeId, MapNode>,
): PlaybackTimeline {
  const chains = lineChains(line)
  const branches: PlaybackBranch[] = []
  let cursorS = 0
  let minLat = Infinity
  let maxLat = -Infinity
  let minLng = Infinity
  let maxLng = -Infinity

  for (const chain of chains) {
    if (chain.segments.length === 0) continue
    const points: LatLng[] = []

    for (const segment of chain.segments) {
      let segPoints: LatLng[]
      if (segment.geometry.length >= 2) {
        segPoints = segment.geometry
      } else {
        const from = nodes[segment.from]
        const to = nodes[segment.to]
        if (!from || !to) continue
        segPoints = [
          [from.lat, from.lng],
          [to.lat, to.lng],
        ]
      }
      for (const pt of segPoints) {
        if (points.length === 0 || !samePoint(points[points.length - 1], pt)) {
          points.push(pt)
        }
      }
    }

    if (points.length < 2) continue

    const cumDistM: number[] = [0]
    let totalM = 0
    for (let i = 0; i < points.length; i += 1) {
      const [lat, lng] = points[i]
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
      if (lng < minLng) minLng = lng
      if (lng > maxLng) maxLng = lng
      if (i > 0) {
        totalM += distanceM(points[i - 1], points[i])
        cumDistM.push(totalM)
      }
    }

    if (branches.length > 0) cursorS += BRANCH_PAUSE_S
    const durationS = Math.max(totalM / BASE_SPEED_MPS, MIN_BRANCH_DURATION_S)
    const startS = cursorS
    const endS = startS + durationS
    cursorS = endS

    branches.push({
      groupId: chain.groupId,
      label: chain.label || `Branch ${branches.length + 1}`,
      points,
      cumDistM,
      lengthM: totalM,
      startS,
      endS,
    })
  }

  const bounds: [LatLng, LatLng] | null =
    branches.length > 0
      ? [
          [minLat, minLng],
          [maxLat, maxLng],
        ]
      : null

  return {
    branches,
    totalDurationS: cursorS,
    bounds,
  }
}

function interpolateBranch(
  branch: PlaybackBranch,
  fraction: number,
): { position: LatLng; facingLeft: boolean } {
  const f = clamp(fraction, 0, 1)
  const { points, cumDistM, lengthM } = branch
  if (lengthM <= 0 || points.length < 2) {
    return { position: points[0], facingLeft: false }
  }
  const targetM = f * lengthM
  // Binary search for the segment containing targetM.
  let lo = 0
  let hi = cumDistM.length - 2
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cumDistM[mid + 1] < targetM) lo = mid + 1
    else hi = mid
  }
  const a = points[lo]
  const b = points[lo + 1]
  const segLen = cumDistM[lo + 1] - cumDistM[lo]
  const localT = segLen > 0 ? clamp((targetM - cumDistM[lo]) / segLen, 0, 1) : 0
  const lat = a[0] + (b[0] - a[0]) * localT
  const lng = a[1] + (b[1] - a[1]) * localT
  const dLng = b[1] - a[1]
  return {
    position: [lat, lng],
    facingLeft: dLng < -1e-7,
  }
}

/** Sample the bus position and active branch at `elapsedS` seconds. */
export function samplePlayback(
  timeline: PlaybackTimeline,
  elapsedS: number,
): PlaybackSample | null {
  if (timeline.branches.length === 0) return null
  const total = timeline.totalDurationS
  const t = clamp(elapsedS, 0, total)
  const progress = total > 0 ? t / total : 1
  const finished = elapsedS >= total

  for (let i = 0; i < timeline.branches.length; i += 1) {
    const branch = timeline.branches[i]
    if (t <= branch.endS) {
      const duration = branch.endS - branch.startS
      const frac = duration > 0 ? (t - branch.startS) / duration : 1
      const { position, facingLeft } = interpolateBranch(branch, frac)
      return {
        position,
        facingLeft,
        branchIndex: i,
        branchLabel: branch.label,
        progress,
        finished,
      }
    }
    // During the brief pause between branches, hold at the end of branch i.
    const next = timeline.branches[i + 1]
    if (next && t < next.startS) {
      const { position, facingLeft } = interpolateBranch(branch, 1)
      return {
        position,
        facingLeft,
        branchIndex: i,
        branchLabel: branch.label,
        progress,
        finished: false,
      }
    }
  }

  const lastIndex = timeline.branches.length - 1
  const last = timeline.branches[lastIndex]
  const { position, facingLeft } = interpolateBranch(last, 1)
  return {
    position,
    facingLeft,
    branchIndex: lastIndex,
    branchLabel: last.label,
    progress: 1,
    finished: true,
  }
}
