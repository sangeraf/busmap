import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  confirmDeleteBranch,
  confirmDeleteLine,
  confirmDeleteNode,
} from './confirmDelete'
import { createLine, createSegment } from './lines'
import { createNode } from './nodes'
import { createProject } from './project'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('confirmDelete', () => {
  it('deletes unconnected nodes and lines without prompting', () => {
    const confirmSpy = vi.fn(() => false)
    vi.stubGlobal('window', { confirm: confirmSpy })

    const project = createProject('Test')
    const stop = createNode('stop', 47.5, 19.0, 1)
    project.nodes[stop.id] = stop
    const line = createLine({ name: 'Empty' })
    project.lines[line.id] = line

    expect(confirmDeleteNode(stop, project)).toBe(true)
    expect(confirmDeleteLine(line)).toBe(true)
    expect(confirmDeleteBranch(line, line.groups[0].id, 'Branch 1')).toBe(true)
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('asks before deleting connected nodes, lines, or branches', () => {
    const confirmSpy = vi.fn(() => false)
    vi.stubGlobal('window', { confirm: confirmSpy })

    const project = createProject('Test')
    const a = createNode('stop', 47.5, 19.0, 1)
    const b = createNode('stop', 47.51, 19.01, 2)
    project.nodes[a.id] = a
    project.nodes[b.id] = b
    const line = createLine({ name: 'Connected' })
    line.segments.push(createSegment(a, b, line.groups[0].id, 'straight'))
    project.lines[line.id] = line

    expect(confirmDeleteNode(a, project)).toBe(false)
    expect(confirmDeleteLine(line)).toBe(false)
    expect(confirmDeleteBranch(line, line.groups[0].id, 'Branch 1')).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(3)
  })
})
