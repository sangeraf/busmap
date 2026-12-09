import { ColorPicker } from './ColorPicker'
import { NodeInfo } from './NodeInfo'
import { confirmDeleteNode } from '../lib/confirmDelete'
import { useStore } from '../store/useStore'
import type { LineId, MapNode, Project } from '../types'

interface Props {
  node: MapNode
  project: Project
  lineIds: LineId[]
}

export function NodeRow({ node, project, lineIds }: Props) {
  const readOnly = useStore((s) => s.readOnly)
  const selected = useStore((s) => s.selectedNodeId === node.id)
  const setSelectedNode = useStore((s) => s.setSelectedNode)
  const setHoveredNode = useStore((s) => s.setHoveredNode)
  const updateNode = useStore((s) => s.updateNode)
  const deleteNode = useStore((s) => s.deleteNode)
  const setActiveTab = useStore((s) => s.setActiveTab)
  const revealLine = useStore((s) => s.revealLine)
  const expanded = useStore((s) => s.expandedNodeId === node.id)
  const setExpandedNode = useStore((s) => s.setExpandedNode)
  const editing = useStore((s) => s.editingNodeId === node.id)
  const setEditingNode = useStore((s) => s.setEditingNode)
  const lineCount = lineIds.length

  return (
    <div
      onMouseEnter={() => setHoveredNode(node.id)}
      onMouseLeave={() => setHoveredNode(null)}
      className={`border-b border-slate-100 px-4 py-2 ${
        selected ? 'bg-blue-50' : 'hover:bg-slate-50'
      }`}
    >
      <div className="flex items-center gap-2">
        <span
          className="h-3 w-3 shrink-0 rounded-full border border-white ring-1 ring-slate-300"
          style={{ backgroundColor: node.color }}
        />
        <button
          type="button"
          onClick={() => {
            setSelectedNode(node.id)
            setExpandedNode(expanded ? null : node.id)
          }}
          className="min-w-0 flex-1 truncate text-left text-sm text-slate-800"
        >
          {node.name}
          <NodeInfo info={node.info} />
        </button>
        <span className="shrink-0 text-[11px] text-slate-400">
          {node.kind === 'waypoint' ? 'waypoint' : `${lineCount} lines`}
        </span>
        <button
          type="button"
          onClick={() => setExpandedNode(expanded ? null : node.id)}
          className="shrink-0 text-[11px] text-slate-500 hover:text-slate-900"
        >
          {expanded ? 'Close' : 'Details'}
        </button>
      </div>

      {expanded && (
        <div className="mt-2 space-y-2">
          {lineCount > 0 && (
            <div className="flex flex-wrap gap-1">
              {lineIds.map((lineId) => {
                const line = project.lines[lineId]
                if (!line) return null
                return (
                  <button
                    key={lineId}
                    type="button"
                    onClick={() => {
                      revealLine(lineId)
                      setActiveTab('lines')
                    }}
                    className="rounded px-1.5 py-0.5 text-[10px] text-white"
                    style={{ backgroundColor: line.color }}
                  >
                    {line.name}
                  </button>
                )
              })}
            </div>
          )}

          {/* Editing is a deliberate second step, so a map click only looks. */}
          {!editing || readOnly ? (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="truncate">
                {node.kind === 'waypoint' ? 'Waypoint' : 'Stop'}
                {node.info ? ` · ${node.info}` : ''}
              </span>
              <span className="shrink-0 text-slate-400">
                {node.lat.toFixed(5)}, {node.lng.toFixed(5)}
              </span>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => setEditingNode(node.id)}
                  className="ml-auto shrink-0 rounded border border-slate-300 px-2 py-0.5 text-slate-700 hover:bg-slate-50"
                >
                  Edit
                </button>
              )}
            </div>
          ) : (
            <>
              <input
                value={node.name}
                onChange={(event) =>
                  updateNode(node.id, { name: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    setEditingNode(null)
                  }
                }}
                className="w-full rounded border border-slate-300 px-2 py-1 text-sm"
              />
              <input
                value={node.info ?? ''}
                onChange={(event) =>
                  updateNode(node.id, {
                    // Trimming here would swallow spaces as they are typed.
                    info: event.target.value.trim()
                      ? event.target.value
                      : undefined,
                  })
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    setEditingNode(null)
                  }
                }}
                placeholder="Platform, entrance…"
                aria-label="Extra info"
                className="w-full rounded border border-slate-300 px-2 py-1 text-sm"
              />
              <ColorPicker
                value={node.color}
                onChange={(color) => updateNode(node.id, { color })}
              />
              <div className="flex items-center gap-2 text-xs">
                <select
                  value={node.kind}
                  onChange={(event) =>
                    updateNode(node.id, {
                      kind: event.target.value as MapNode['kind'],
                    })
                  }
                  className="rounded border border-slate-300 px-2 py-1"
                >
                  <option value="stop">Stop</option>
                  <option value="waypoint">Waypoint</option>
                </select>
                <span className="text-slate-400">
                  {node.lat.toFixed(5)}, {node.lng.toFixed(5)}
                </span>
                <button
                  type="button"
                  onClick={() => setEditingNode(null)}
                  className="rounded border border-slate-300 px-2 py-0.5 text-slate-700 hover:bg-slate-50"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirmDeleteNode(node, project)) deleteNode(node.id)
                  }}
                  className="ml-auto text-red-600 hover:underline"
                >
                  Delete
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
