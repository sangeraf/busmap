import { describe, expect, it } from 'vitest'
import { createLine, createSegment } from './lines'
import { createNode } from './nodes'
import {
  buildPlaybackTimeline,
  routeStopIds,
  samplePlayback,
} from './playback'
import type { MapNode, NodeId } from '../types'

describe('playback', () => {
  it('collects only stops and excludes waypoints for route isolation', () => {
    const stopA = createNode('stop', 47.5, 19.0, 1)
    const wp = createNode('waypoint', 47.505, 19.005, 1)
    const stopB = createNode('stop', 47.51, 19.01, 2)
    const unrelated = createNode('stop', 47.6, 19.2, 3)
    const nodes: Record<NodeId, MapNode> = {
      [stopA.id]: stopA,
      [wp.id]: wp,
      [stopB.id]: stopB,
      [unrelated.id]: unrelated,
    }
    const line = createLine({ name: '7' })
    const g = line.groups[0].id
    line.segments.push(
      createSegment(stopA, wp, g),
      createSegment(wp, stopB, g),
    )

    const ids = routeStopIds(line, nodes)
    expect(ids.has(stopA.id)).toBe(true)
    expect(ids.has(stopB.id)).toBe(true)
    expect(ids.has(wp.id)).toBe(false)
    expect(ids.has(unrelated.id)).toBe(false)
  })

  it('traverses all branches in order and interpolates smoothly', () => {
    const a = createNode('stop', 47.5, 19.0, 1)
    const b = createNode('stop', 47.5, 19.02, 2)
    const c = createNode('stop', 47.51, 19.0, 3)
    const nodes: Record<NodeId, MapNode> = {
      [a.id]: a,
      [b.id]: b,
      [c.id]: c,
    }
    const line = createLine({ name: '4' })
    const g1 = line.groups[0].id
    const g2 = 'grp_2'
    line.groups.push({ id: g2, label: 'Return' })
    line.segments.push(
      createSegment(a, b, g1),
      createSegment(b, c, g2),
    )

    const timeline = buildPlaybackTimeline(line, nodes)
    expect(timeline.branches).toHaveLength(2)
    expect(
      timeline.branches[0].endS - timeline.branches[0].startS,
    ).toBeCloseTo((timeline.branches[0].lengthM / 1000) * 4, 4)
    expect(timeline.totalDurationS).toBeGreaterThan(7)
    expect(timeline.bounds).not.toBeNull()

    const start = samplePlayback(timeline, 0)!
    expect(start.branchIndex).toBe(0)
    expect(start.position).toEqual([47.5, 19.0])
    expect(start.facingLeft).toBe(false)
    expect(start.finished).toBe(false)

    const mid1 = samplePlayback(
      timeline,
      (timeline.branches[0].startS + timeline.branches[0].endS) / 2,
    )!
    expect(mid1.branchIndex).toBe(0)
    expect(mid1.position[1]).toBeCloseTo(19.01, 4)

    const mid2 = samplePlayback(
      timeline,
      (timeline.branches[1].startS + timeline.branches[1].endS) / 2,
    )!
    expect(mid2.branchIndex).toBe(1)
    expect(mid2.facingLeft).toBe(true)

    const end = samplePlayback(timeline, timeline.totalDurationS + 1)!
    expect(end.branchIndex).toBe(1)
    expect(end.position).toEqual([47.51, 19.0])
    expect(end.progress).toBe(1)
    expect(end.finished).toBe(true)
  })
})
