import Fuse from 'fuse.js'
import { createId } from './id'
import { distanceM } from './nodes'
import type {
  GroupId,
  LatLng,
  Line,
  LineGroup,
  LineType,
  MapNode,
  NodeId,
  Project,
  Segment,
  SegmentId,
  SegmentMode,
} from '../types'

export const LINE_COLOR = '#dc2626'

/** Modes whose geometry comes from a router instead of the two stops. */
export function isRouted(mode: SegmentMode): boolean {
  return mode !== 'straight'
}

export function createLine(input: {
  name: string
  description?: string
  color?: string
  typeId?: string | null
}): Line {
  const group: LineGroup = { id: createId('grp'), label: 'Branch 1' }
  return {
    id: createId('lin'),
    name: input.name,
    description: input.description ?? '',
    color: input.color ?? LINE_COLOR,
    typeId: input.typeId ?? null,
    segments: [],
    groups: [group],
    createdAt: new Date().toISOString(),
  }
}

/** Deep-copy a line with fresh line, branch and segment ids. */
export function duplicateLine(
  line: Line,
  name = `${line.name} (copy)`,
): Line {
  const groupIds = new Map<GroupId, GroupId>()
  const groups: LineGroup[] = line.groups.map((group) => {
    const id = createId('grp')
    groupIds.set(group.id, id)
    return { ...group, id }
  })
  const segments: Segment[] = line.segments.map((segment) => ({
    ...segment,
    id: createId('seg'),
    geometry: segment.geometry.map((point): LatLng => [point[0], point[1]]),
    groupId: segment.groupId ? (groupIds.get(segment.groupId) ?? groups[0]?.id) : groups[0]?.id,
  }))
  return {
    ...line,
    id: createId('lin'),
    name,
    groups,
    segments,
    createdAt: new Date().toISOString(),
  }
}

export function createLineType(name: string): LineType {
  return { id: createId('typ'), name }
}

export function createSegment(
  from: MapNode,
  to: MapNode,
  groupId: GroupId,
  mode: SegmentMode = 'straight',
): Segment {
  return {
    id: createId('seg'),
    from: from.id,
    to: to.id,
    mode,
    geometry: [
      [from.lat, from.lng],
      [to.lat, to.lng],
    ],
    groupId,
  }
}

function groupSegments(line: Line, groupId: GroupId): Segment[] {
  return line.segments.filter(
    (segment) => (segment.groupId ?? line.groups[0]?.id) === groupId,
  )
}

/** The "first stop -> last stop" name a branch carries while unnamed. */
export function autoBranchLabel(
  line: Line,
  group: LineGroup,
  nodes: Record<NodeId, MapNode>,
  index = line.groups.indexOf(group),
): string {
  const segments = groupSegments(line, group.id)
  const from = nodes[segments[0]?.from ?? '']
  const to = nodes[segments[segments.length - 1]?.to ?? '']
  if (!from || !to) return `Branch ${index + 1}`
  return `${from.name} -> ${to.name}`
}

/** Re-derive the name of every branch that was not named by hand. */
export function refreshBranchLabels(
  line: Line,
  nodes: Record<NodeId, MapNode>,
): void {
  line.groups.forEach((group, index) => {
    if (group.renamed) return
    const label = autoBranchLabel(line, group, nodes, index)
    if (group.label !== label) group.label = label
  })
}

/**
 * Decide for branches coming from a file whether their name was typed by a
 * person: one that already matches its stops keeps following them.
 */
export function adoptBranchLabels(
  line: Line,
  nodes: Record<NodeId, MapNode>,
): void {
  line.groups.forEach((group, index) => {
    if (group.renamed !== undefined) return
    group.renamed =
      group.label.trim().length > 0 &&
      group.label !== autoBranchLabel(line, group, nodes, index)
  })
}

/**
 * A run of segments that actually connect end-to-end. A branch can hold
 * several of them because segments are added manually and are allowed to be
 * disconnected (`previous.to !== next.from`).
 */
export interface Chain {
  groupId: GroupId
  label: string
  segments: Segment[]
  nodeIds: NodeId[]
}

export function lineChains(line: Line): Chain[] {
  const chains: Chain[] = []
  for (const group of line.groups) {
    const segments = line.segments.filter(
      (segment) => (segment.groupId ?? line.groups[0]?.id) === group.id,
    )
    let current: Chain | null = null
    for (const segment of segments) {
      const continues =
        current && current.nodeIds[current.nodeIds.length - 1] === segment.from
      if (!current || !continues) {
        current = {
          groupId: group.id,
          label: group.label,
          segments: [],
          nodeIds: [segment.from],
        }
        chains.push(current)
      }
      current.segments.push(segment)
      current.nodeIds.push(segment.to)
    }
    if (segments.length === 0) {
      chains.push({
        groupId: group.id,
        label: group.label,
        segments: [],
        nodeIds: [],
      })
    }
  }
  return chains
}

/**
 * Move a stop earlier/later inside its chain, including in and out of the
 * first position. The connections keep their place in the chain and are
 * re-stitched to the new stop order, so the branch stays continuous.
 */
export function moveChainStop(
  line: Line,
  chainIndex: number,
  stopIndex: number,
  delta: number,
  nodes: Record<NodeId, MapNode>,
): void {
  const chain = lineChains(line)[chainIndex]
  if (!chain) return

  const target = stopIndex + delta
  if (stopIndex < 0 || stopIndex >= chain.nodeIds.length) return
  if (target < 0 || target >= chain.nodeIds.length) return

  const order = [...chain.nodeIds]
  const [moved] = order.splice(stopIndex, 1)
  order.splice(target, 0, moved)

  chain.segments.forEach((segment, index) => {
    if (segment.from === order[index] && segment.to === order[index + 1]) return
    segment.from = order[index]
    segment.to = order[index + 1]
    restitchGeometry(segment, nodes)
  })
}

/**
 * Switch a connection between a straight line, a road route and a rail route.
 * Routed modes are only marked stale here; the geometry is filled in by the
 * router.
 */
export function applySegmentMode(
  segment: Segment,
  mode: SegmentMode,
  nodes: Record<NodeId, MapNode>,
): void {
  if (segment.mode === mode) return
  segment.mode = mode
  delete segment.routeError
  if (isRouted(mode)) {
    segment.geometry = []
    segment.distanceM = undefined
    segment.durationS = undefined
    segment.stale = true
    return
  }
  const from = nodes[segment.from]
  const to = nodes[segment.to]
  if (from && to) {
    segment.geometry = [
      [from.lat, from.lng],
      [to.lat, to.lng],
    ]
  }
  segment.distanceM = undefined
  segment.durationS = undefined
  segment.stale = false
}

/**
 * Put a stop into an existing connection: `X -> Y` becomes `X -> node -> Y`
 * (`side: 'after'`) or `node -> X -> Y` (`side: 'before'`). The newly drawn
 * leg gets `mode`, the rest of the split connection keeps its own. Returns
 * the connection the next inserted stop should split, so clicking stops in
 * order keeps threading them into the chain.
 */
export function insertStop(
  line: Line,
  bridgeId: SegmentId,
  node: MapNode,
  nodes: Record<NodeId, MapNode>,
  side: 'before' | 'after',
  mode: SegmentMode,
): SegmentId | null {
  const at = line.segments.findIndex((item) => item.id === bridgeId)
  if (at < 0) return null
  const bridge = line.segments[at]
  const groupId = bridge.groupId ?? line.groups[0]?.id
  if (!groupId) return null

  if (side === 'before') {
    const head = nodes[bridge.from]
    if (!head) return null
    const added = createSegment(node, head, groupId, mode)
    if (isRouted(mode)) added.stale = true
    line.segments.splice(at, 0, added)
    return added.id
  }

  const tail = nodes[bridge.to]
  if (!tail) return null
  const added = createSegment(node, tail, groupId, bridge.mode)
  if (isRouted(bridge.mode)) added.stale = true
  bridge.to = node.id
  applySegmentMode(bridge, mode, nodes)
  restitchGeometry(bridge, nodes)
  line.segments.splice(at + 1, 0, added)
  return added.id
}

/**
 * Put the `source` branch after the `target` one: its connections move over
 * and a new leg joins the target's last stop to the source's first, unless
 * they already are the same stop. The emptied branch is dropped.
 */
export function mergeBranches(
  line: Line,
  targetGroupId: GroupId,
  sourceGroupId: GroupId,
  nodes: Record<NodeId, MapNode>,
  mode: SegmentMode = 'straight',
): void {
  if (targetGroupId === sourceGroupId) return
  const target = line.groups.find((group) => group.id === targetGroupId)
  if (!target || !line.groups.some((group) => group.id === sourceGroupId)) {
    return
  }

  const belongs = (segment: Segment, groupId: GroupId) =>
    (segment.groupId ?? line.groups[0]?.id) === groupId
  const targetSegments = line.segments.filter((s) => belongs(s, targetGroupId))
  const sourceSegments = line.segments.filter((s) => belongs(s, sourceGroupId))

  const tail = nodes[targetSegments[targetSegments.length - 1]?.to ?? '']
  const head = nodes[sourceSegments[0]?.from ?? '']
  const joint =
    tail && head && tail.id !== head.id
      ? createSegment(tail, head, targetGroupId, mode)
      : null
  if (joint && isRouted(mode)) joint.stale = true

  for (const segment of sourceSegments) segment.groupId = targetGroupId
  const rest = line.segments.filter(
    (segment) => !sourceSegments.includes(segment),
  )
  const at = targetSegments.length
    ? rest.indexOf(targetSegments[targetSegments.length - 1]) + 1
    : rest.length
  rest.splice(at, 0, ...(joint ? [joint] : []), ...sourceSegments)
  line.segments = rest
  line.groups = line.groups.filter((group) => group.id !== sourceGroupId)
}

/**
 * Cut a branch in two at the stop the given connection starts from: that stop
 * stays the last one of the original branch and becomes the first one of the
 * new branch, which takes over the connections from there on.
 */
export function splitBranch(
  line: Line,
  atSegmentId: SegmentId,
  label?: string,
): GroupId | null {
  const segment = line.segments.find((item) => item.id === atSegmentId)
  if (!segment) return null
  const groupId = segment.groupId ?? line.groups[0]?.id
  const groupIndex = line.groups.findIndex((group) => group.id === groupId)
  if (groupIndex < 0) return null

  const group = line.groups[groupIndex]
  const owned = line.segments.filter(
    (item) => (item.groupId ?? line.groups[0]?.id) === groupId,
  )
  const at = owned.indexOf(segment)
  // Splitting at the very first stop would leave an empty branch behind.
  if (at <= 0) return null

  const moved = owned.slice(at)
  const named = label ?? (group.renamed ? `${group.label} (2)` : null)
  const created: LineGroup = {
    id: createId('grp'),
    label: named ?? '',
    ...(named === null ? {} : { renamed: true }),
  }
  for (const item of moved) item.groupId = created.id
  line.groups.splice(groupIndex + 1, 0, created)
  return created.id
}

/**
 * Drop one stop from a chain and heal the gap: an inner stop's two
 * connections collapse into a single `previous -> next` one, an end stop just
 * takes its only connection with it. `incomingId`/`outgoingId` identify the
 * connections around the visited stop (either may be null at a chain end).
 */
export function removeChainStop(
  line: Line,
  incomingId: SegmentId | null,
  outgoingId: SegmentId | null,
  nodes: Record<NodeId, MapNode>,
): void {
  const incoming = line.segments.find((item) => item.id === incomingId)
  const outgoing = line.segments.find((item) => item.id === outgoingId)
  const dropped = incoming && outgoing ? outgoing : (incoming ?? outgoing)
  if (!dropped) return

  if (incoming && outgoing) {
    incoming.to = outgoing.to
    if (isRouted(outgoing.mode)) incoming.mode = outgoing.mode
    restitchGeometry(incoming, nodes)
  }
  line.segments = line.segments.filter((item) => item.id !== dropped.id)
}

/** Remove every visit of a node from a line, healing each chain. */
export function removeNodeFromLine(
  line: Line,
  nodeId: NodeId,
  nodes: Record<NodeId, MapNode>,
): void {
  const touches = () =>
    line.segments.some(
      (segment) => segment.from === nodeId || segment.to === nodeId,
    )
  for (let guard = line.segments.length; touches() && guard >= 0; guard -= 1) {
    const chain = lineChains(line).find((item) => item.nodeIds.includes(nodeId))
    if (!chain) break
    const index = chain.nodeIds.indexOf(nodeId)
    removeChainStop(
      line,
      chain.segments[index - 1]?.id ?? null,
      chain.segments[index]?.id ?? null,
      nodes,
    )
  }
  line.segments = line.segments.filter(
    (segment) => segment.from !== nodeId && segment.to !== nodeId,
  )
}

function restitchGeometry(segment: Segment, nodes: Record<NodeId, MapNode>) {
  if (isRouted(segment.mode)) {
    segment.stale = true
    delete segment.routeError
    return
  }
  const from = nodes[segment.from]
  const to = nodes[segment.to]
  if (!from || !to) return
  segment.geometry = [
    [from.lat, from.lng],
    [to.lat, to.lng],
  ]
}

/**
 * Distinct stops a line calls at, in the order they first appear.
 * Excludes chain startpoints and, when `nodes` is supplied, waypoints — so
 * A → B → waypoint → C counts as 2 stops (B and C).
 */
export function lineStopIds(
  line: Line,
  nodes?: Record<NodeId, MapNode>,
): NodeId[] {
  const seen = new Set<NodeId>()
  const ordered: NodeId[] = []
  for (const chain of lineChains(line)) {
    for (let index = 1; index < chain.nodeIds.length; index += 1) {
      const nodeId = chain.nodeIds[index]
      if (seen.has(nodeId)) continue
      if (nodes && nodes[nodeId]?.kind !== 'stop') continue
      seen.add(nodeId)
      ordered.push(nodeId)
    }
  }
  return ordered
}

/** Length of one connection: its drawn geometry, straight otherwise. */
function segmentLengthM(
  segment: Segment,
  nodes: Record<NodeId, MapNode>,
): number {
  const from = nodes[segment.from]
  const to = nodes[segment.to]
  const straight: LatLng[] =
    from && to
      ? [
          [from.lat, from.lng],
          [to.lat, to.lng],
        ]
      : []
  const points = segment.geometry.length > 1 ? segment.geometry : straight
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    total += distanceM(points[index - 1], points[index])
  }
  return total
}

/** Total length of every connection of a line, across all branches. */
export function lineLengthM(
  line: Line,
  nodes: Record<NodeId, MapNode>,
): number {
  return line.segments.reduce(
    (total, segment) => total + segmentLengthM(segment, nodes),
    0,
  )
}

export function formatLengthM(meters: number): string {
  if (meters < 2000) return `${Math.round(meters)} m`
  return `${(meters / 1000).toFixed(1)} km`
}

/** nodeId -> lines serving it, for the Stops tab and node deletion. */
export function linesForNode(project: Project, nodeId: NodeId): Line[] {
  return Object.values(project.lines).filter((line) =>
    line.segments.some(
      (segment) => segment.from === nodeId || segment.to === nodeId,
    ),
  )
}

export type LineSort = 'name' | 'created' | 'stops'

export interface LineFilters {
  query: string
  /** 'all', 'none' for untyped lines, or a type id. */
  typeId: string
  sort: LineSort
}

export const DEFAULT_LINE_FILTERS: LineFilters = {
  query: '',
  typeId: 'all',
  sort: 'name',
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})

export function createLineFuse(lines: Line[]): Fuse<Line> {
  return new Fuse(lines, {
    keys: ['name', 'description'],
    threshold: 0.35,
    ignoreLocation: true,
  })
}

export function filterLines(
  lines: Line[],
  filters: LineFilters,
  fuse: Fuse<Line>,
  nodes?: Record<NodeId, MapNode>,
): Line[] {
  const query = filters.query.trim()
  let result = query ? fuse.search(query).map((hit) => hit.item) : lines

  if (filters.typeId === 'none') {
    result = result.filter((line) => !line.typeId)
  } else if (filters.typeId !== 'all') {
    result = result.filter((line) => line.typeId === filters.typeId)
  }
  if (query) return result

  const sorted = [...result]
  switch (filters.sort) {
    case 'name':
      sorted.sort((a, b) => collator.compare(a.name, b.name))
      break
    case 'created':
      sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      break
    case 'stops':
      sorted.sort(
        (a, b) => lineStopIds(b, nodes).length - lineStopIds(a, nodes).length,
      )
      break
  }
  return sorted
}
