import type { GroupId, Line, MapNode, NodeId, Project } from '../types'

/** Number of lines in the project that have at least one segment touching `nodeId`. */
export function nodeConnectionLineCount(
  nodeId: NodeId,
  project: Project,
): number {
  let count = 0
  for (const line of Object.values(project.lines)) {
    if (
      line.segments.some(
        (segment) => segment.from === nodeId || segment.to === nodeId,
      )
    ) {
      count += 1
    }
  }
  return count
}

/**
 * Unconnected stops/waypoints delete immediately without a confirmation dialog;
 * connected ones still ask before breaking route segments.
 */
export function confirmDeleteNode(node: MapNode, project: Project): boolean {
  const lineCount = nodeConnectionLineCount(node.id, project)
  if (lineCount === 0) return true
  return window.confirm(
    `Delete "${node.name}"? It is used by ${lineCount} line(s); those connections will be removed.`,
  )
}

/**
 * Lines with no connections delete immediately; lines with connections ask first.
 */
export function confirmDeleteLine(line: Line): boolean {
  if (line.segments.length === 0) return true
  return window.confirm(`Delete line "${line.name}"?`)
}

/**
 * Empty branches delete immediately; branches with connections ask first.
 */
export function confirmDeleteBranch(
  line: Line,
  groupId: GroupId,
  label: string,
): boolean {
  const hasSegments = line.segments.some(
    (segment) => (segment.groupId ?? line.groups[0]?.id) === groupId,
  )
  if (!hasSegments) return true
  return window.confirm(
    `Delete branch "${label}" and all its connections?`,
  )
}
