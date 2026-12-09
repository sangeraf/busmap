import { describe, expect, it } from 'vitest'
import { generateNetwork } from './fixtures'
import {
  DEFAULT_NODE_FILTERS,
  buildNodeLineIndex,
  buildNodeLineNames,
  createNode,
  createNodeFuse,
  filterNodes,
  nearestNode,
} from './nodes'
import type { MapNode } from '../types'

function setup() {
  const project = generateNetwork(40, 2)
  const orphan = createNode('stop', 47.5, 19.05, 1)
  orphan.name = 'Depot entrance'
  project.nodes[orphan.id] = orphan
  const waypoint = createNode('waypoint', 47.5, 19.06, 2)
  waypoint.name = 'Depot curve'
  project.nodes[waypoint.id] = waypoint
  const nodes: MapNode[] = Object.values(project.nodes)
  const lineIndex = buildNodeLineIndex(project)
  return {
    project,
    nodes,
    orphan,
    waypoint,
    lineIndex,
    fuse: createNodeFuse(nodes, buildNodeLineNames(project, lineIndex)),
  }
}

describe('node filtering', () => {
  it('finds nodes by fuzzy name', () => {
    const { nodes, lineIndex, fuse } = setup()
    const result = filterNodes(
      nodes,
      { ...DEFAULT_NODE_FILTERS, query: 'depot' },
      lineIndex,
      fuse,
    )
    expect(result.map((node) => node.name)).toContain('Depot entrance')
  })

  it('leaves waypoints out of the list and of searches', () => {
    const { nodes, lineIndex, fuse, waypoint } = setup()
    const all = filterNodes(nodes, DEFAULT_NODE_FILTERS, lineIndex, fuse)
    expect(all).not.toContain(waypoint)

    const searched = filterNodes(
      nodes,
      { ...DEFAULT_NODE_FILTERS, query: 'depot curve' },
      lineIndex,
      fuse,
    )
    expect(searched).not.toContain(waypoint)
  })

  it('finds the stops a named line calls at', () => {
    const { project, nodes, lineIndex, fuse } = setup()
    const line = Object.values(project.lines)[0]
    const result = filterNodes(
      nodes,
      { ...DEFAULT_NODE_FILTERS, query: line.name },
      lineIndex,
      fuse,
    )
    const served = new Set(result.map((node) => node.id))
    expect(served.has(line.segments[0].from)).toBe(true)
  })

  it('filters by connectivity', () => {
    const { nodes, lineIndex, fuse, orphan } = setup()
    const unconnected = filterNodes(
      nodes,
      { ...DEFAULT_NODE_FILTERS, onlyUnconnected: true },
      lineIndex,
      fuse,
    )
    expect(unconnected).toContain(orphan)
    expect(unconnected.every((node) => !lineIndex.has(node.id))).toBe(true)
  })

  it('sorts names numerically', () => {
    const { nodes, lineIndex, fuse } = setup()
    const sorted = filterNodes(nodes, DEFAULT_NODE_FILTERS, lineIndex, fuse)
    const stops = sorted.filter((node) => node.name.startsWith('Stop '))
    expect(stops[0].name).toBe('Stop 0')
    expect(stops[1].name).toBe('Stop 1')
    expect(stops[2].name).toBe('Stop 2')
  })
})

describe('nearest node', () => {
  it('picks the closest node of the same kind inside the radius', () => {
    const near = createNode('stop', 47.5, 19.0, 1)
    near.name = 'Deák Ferenc tér'
    const closer = createNode('stop', 47.5001, 19.0, 2)
    closer.name = 'Deák Ferenc tér M'
    const waypoint = createNode('waypoint', 47.50005, 19.0, 3)
    const nodes = [near, closer, waypoint]

    expect(nearestNode(nodes, 'stop', 47.50011, 19.0)?.name).toBe(
      'Deák Ferenc tér M',
    )
    expect(nearestNode(nodes, 'waypoint', 47.50011, 19.0)).toBe(waypoint)
  })

  it('ignores nodes beyond the radius', () => {
    const far = createNode('stop', 47.5, 19.0, 1)
    // ~0.01° of latitude is over a kilometre.
    expect(nearestNode([far], 'stop', 47.51, 19.0)).toBeNull()
  })
})

describe('node/line index', () => {
  it('lists every line touching a node once', () => {
    const { project, lineIndex } = setup()
    const line = Object.values(project.lines)[0]
    const nodeId = line.segments[1].from
    expect(lineIndex.get(nodeId)).toContain(line.id)
    expect(new Set(lineIndex.get(nodeId)).size).toBe(
      lineIndex.get(nodeId)!.length,
    )
  })

  it('sorts line ids per node by line name ascending (numeric)', () => {
    const { project } = setup()
    const stop = createNode('stop', 47.55, 19.05, 99)
    const other = createNode('stop', 47.56, 19.06, 100)
    project.nodes[stop.id] = stop
    project.nodes[other.id] = other
    project.lines = {}
    for (const name of ['100', '7', '10', '2', 'M2', 'M1']) {
      const id = `lin_${name}`
      project.lines[id] = {
        id,
        name,
        description: '',
        color: '#000',
        typeId: null,
        groups: [{ id: `grp_${name}`, label: 'Branch 1' }],
        segments: [
          {
            id: `seg_${name}`,
            from: stop.id,
            to: other.id,
            groupId: `grp_${name}`,
            mode: 'straight',
            geometry: [],
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
      }
    }

    const index = buildNodeLineIndex(project)
    expect(
      index.get(stop.id)?.map((lineId) => project.lines[lineId].name),
    ).toEqual(['2', '7', '10', '100', 'M1', 'M2'])
  })
})
