import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore'
import { confirmDeleteBranch, confirmDeleteLine } from '../lib/confirmDelete'
import {
  formatLengthM,
  lineChains,
  lineLengthM,
  lineStopIds,
} from '../lib/lines'
import { ColorPicker } from './ColorPicker'
import { LineTypeSelect } from './LineTypeSelect'
import { NodeInfo } from './NodeInfo'
import type { Line, Project, Segment, SegmentMode } from '../types'

/** The toggle cycles through the three ways of drawing a connection. */
const NEXT_MODE: Record<SegmentMode, SegmentMode> = {
  straight: 'road',
  road: 'rail',
  rail: 'straight',
}

const MODE_GLYPH: Record<SegmentMode, string> = {
  straight: '╱',
  road: '↝',
  rail: '╫',
}

const NEXT_LABEL: Record<SegmentMode, string> = {
  straight: 'roads',
  road: 'rails',
  rail: 'a straight line',
}

/** Tooltip of the mode toggle, with the routed length if known. */
function legTitle(segment: Segment): string {
  const next = `switch to ${NEXT_LABEL[segment.mode]}`
  if (segment.mode === 'straight') return `Straight line — ${next}`
  const label = segment.mode === 'road' ? 'Via roads' : 'Via rails'
  if (segment.routeError) {
    return `${label} — not routed (${segment.routeError}), drawn straight — ${next}`
  }
  if (segment.stale || segment.distanceM === undefined) {
    return `${label} — waiting for a route`
  }
  const km = (segment.distanceM / 1000).toFixed(1)
  const duration =
    segment.durationS === undefined
      ? ''
      : `, ${Math.round(segment.durationS / 60)} min`
  return `${label} — ${km} km${duration} — ${next}`
}

/** Colour of the mode glyph: routed, waiting for a route, or failed. */
function legTone(segment: Segment): string {
  if (segment.mode === 'straight') return ''
  if (segment.routeError) return 'text-red-500'
  if (segment.stale || segment.distanceM === undefined) return 'text-amber-500'
  return 'text-emerald-600'
}

interface Props {
  line: Line
  project: Project
}

export function LineRow({ line, project }: Props) {
  const readOnly = useStore((s) => s.readOnly)
  const hideWaypoints = useStore((s) => s.visibility.waypoint === 'none')
  const selected = useStore((s) => s.selectedLineId === line.id)
  const playing = useStore((s) => s.playingLineId === line.id)
  const playLine = useStore((s) => s.playLine)
  const stopPlayback = useStore((s) => s.stopPlayback)
  const connect = useStore((s) => s.connect)
  const setSelectedLine = useStore((s) => s.setSelectedLine)
  const setSelectedNode = useStore((s) => s.setSelectedNode)
  const updateLine = useStore((s) => s.updateLine)
  const duplicateLine = useStore((s) => s.duplicateLine)
  const deleteLine = useStore((s) => s.deleteLine)
  const addBranch = useStore((s) => s.addBranch)
  const renameBranch = useStore((s) => s.renameBranch)
  const deleteBranch = useStore((s) => s.deleteBranch)
  const mergeBranches = useStore((s) => s.mergeBranches)
  const splitBranch = useStore((s) => s.splitBranch)
  const startConnecting = useStore((s) => s.startConnecting)
  const stopConnecting = useStore((s) => s.stopConnecting)
  const removeStop = useStore((s) => s.removeStop)
  const moveStop = useStore((s) => s.moveStop)
  const setSegmentMode = useStore((s) => s.setSegmentMode)

  // Expansion lives in the store so a click on the map can open the line.
  const expanded = useStore((s) => s.expandedLineId === line.id)
  const setExpandedLine = useStore((s) => s.setExpandedLine)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!editing) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Enter') return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        ['TEXTAREA', 'BUTTON', 'A', 'SELECT'].includes(target.tagName)
      ) {
        return
      }
      event.preventDefault()
      setEditing(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editing])

  const type = line.typeId ? project.lineTypes[line.typeId] : undefined
  // Expanding a line only shows it; its controls wait for Edit (or for a
  // connect run already targeting this line, which is an edit in progress).
  const editMode = !readOnly && (editing || connect?.lineId === line.id)
  const chains = lineChains(line)
  const stopCount = lineStopIds(line, project.nodes).length
  const length = lineLengthM(line, project.nodes)

  return (
    <div
      className={`border-b border-slate-100 px-4 py-2 ${
        selected ? 'bg-blue-50' : ''
      }`}
    >
      <div className="flex items-center gap-2">
        <span
          className="h-3 w-3 shrink-0 rounded-sm"
          style={{ backgroundColor: line.color }}
        />
        <button
          type="button"
          onClick={() => {
            setSelectedLine(line.id)
            setExpandedLine(expanded ? null : line.id)
          }}
          className="min-w-0 flex-1 truncate text-left text-sm text-slate-800"
        >
          <span className="font-medium">{line.name}</span>
          {type && (
            <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
              {type.name}
            </span>
          )}
        </button>
        <span className="shrink-0 text-[11px] text-slate-400">
          {stopCount} {stopCount === 1 ? 'stop' : 'stops'} ·{' '}
          {formatLengthM(length)}
        </span>
        {line.segments.length > 0 && (
          <button
            type="button"
            title={playing ? 'Stop route playback' : 'Play this route'}
            onClick={() => (playing ? stopPlayback() : playLine(line.id))}
            className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${
              playing
                ? 'bg-slate-900 text-white'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {playing ? '■' : '▶'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setExpandedLine(expanded ? null : line.id)}
          className="shrink-0 text-[11px] text-slate-500 hover:text-slate-900"
        >
          {expanded ? '▲' : '▼'}
        </button>
      </div>

      {expanded && (
        <div className="mt-2 space-y-3">
          {line.description && !editing && (
            <p className="text-xs text-slate-500">{line.description}</p>
          )}

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <button
              type="button"
              disabled={line.segments.length === 0}
              title={
                line.segments.length === 0
                  ? 'Add connections to play this route'
                  : playing
                    ? 'Stop route playback'
                    : 'Isolate this route and animate a bus along all branches'
              }
              onClick={() => (playing ? stopPlayback() : playLine(line.id))}
              className="text-slate-600 hover:underline disabled:text-slate-300 disabled:no-underline"
            >
              {playing ? '■ Stop' : '▶ Play'}
            </button>
            {!readOnly && (
              <>
                <button
                  type="button"
                  onClick={() => setEditing((value) => !value)}
                  className="text-slate-600 hover:underline"
                >
                  {editing ? 'Done' : 'Edit'}
                </button>
                <button
                  type="button"
                  title="Create a copy of this line"
                  onClick={() => duplicateLine(line.id)}
                  className="text-slate-600 hover:underline"
                >
                  Copy
                </button>
              </>
            )}
            {editMode && (
              <>
                <button
                  type="button"
                  onClick={() => addBranch(line.id)}
                  className="text-slate-600 hover:underline"
                >
                  + Branch
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirmDeleteLine(line)) deleteLine(line.id)
                  }}
                  className="ml-auto text-red-600 hover:underline"
                >
                  Delete line
                </button>
              </>
            )}
          </div>

          {!readOnly && editing && (
            <div className="space-y-2 rounded border border-slate-200 p-2">
              <input
                value={line.name}
                onChange={(event) =>
                  updateLine(line.id, { name: event.target.value })
                }
                placeholder="Number / name"
                className="w-full rounded border border-slate-300 px-2 py-1 text-sm"
              />
              <textarea
                value={line.description}
                onChange={(event) =>
                  updateLine(line.id, { description: event.target.value })
                }
                placeholder="Description"
                rows={2}
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
              />
              <ColorPicker
                value={line.color}
                onChange={(color) => updateLine(line.id, { color })}
              />
              <div className="flex items-center gap-2">
                <LineTypeSelect
                  project={project}
                  value={line.typeId}
                  onChange={(typeId) => updateLine(line.id, { typeId })}
                />
              </div>
            </div>
          )}

          {chains.map((chain, chainIndex) => {
            const connecting =
              connect?.lineId === line.id && connect.groupId === chain.groupId
            const first = chains.findIndex(
              (item) => item.groupId === chain.groupId,
            )
            return (
              <div
                key={`${chain.groupId}-${chainIndex}`}
                className="rounded border border-slate-200 p-2"
              >
                {first === chainIndex && !editMode ? (
                  <span className="block px-1 text-xs font-medium break-words text-slate-700">
                    {chain.label}
                  </span>
                ) : first === chainIndex ? (
                  <input
                    value={chain.label}
                    onChange={(event) =>
                      renameBranch(line.id, chain.groupId, event.target.value)
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.stopPropagation()
                        event.currentTarget.blur()
                      }
                    }}
                    placeholder="Branch name"
                    title="Named after its first and last stop until you type a name; clear it to get that back"
                    className="w-full rounded border border-transparent px-1 py-0.5 text-xs font-medium text-slate-700 hover:border-slate-300"
                  />
                ) : (
                  <span className="block px-1 text-xs break-words text-slate-400">
                    {chain.label} (detached part)
                  </span>
                )}
                <div className="flex flex-wrap items-center gap-2 empty:hidden">
                  {!editMode ? null : connecting ? (
                    <button
                      type="button"
                      onClick={() => stopConnecting()}
                      className="shrink-0 rounded bg-blue-600 px-2 py-1 text-[11px] text-white"
                    >
                      Click stops… (done)
                    </button>
                  ) : (
                    <button
                      type="button"
                      title={
                        chain.segments.length === 0
                          ? 'Click stops on the map to start this branch'
                          : 'Insert stops before the first one'
                      }
                      onClick={() =>
                        startConnecting(line.id, chain.groupId, {
                          bridgeId: chain.segments[0]?.id ?? null,
                        })
                      }
                      className="shrink-0 rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-700"
                    >
                      {chain.segments.length === 0 ? 'Add stops' : '+ at start'}
                    </button>
                  )}
                  {editMode &&
                    first === chainIndex &&
                    line.groups.length > 1 && (
                      <select
                        value=""
                        title="Append this branch to another one, connecting their ends"
                        onChange={(event) => {
                          if (event.target.value) {
                            mergeBranches(
                              line.id,
                              event.target.value,
                              chain.groupId,
                            )
                          }
                        }}
                        className="w-28 shrink-0 rounded border border-slate-300 px-1 py-1 text-[11px] text-slate-700"
                      >
                        <option value="">Merge into…</option>
                        {line.groups
                          .filter((group) => group.id !== chain.groupId)
                          .map((group) => (
                            <option key={group.id} value={group.id}>
                              {group.label || 'Branch'}
                            </option>
                          ))}
                      </select>
                    )}
                  {editMode && first === chainIndex && (
                    <button
                      type="button"
                      title="Delete this branch and all its connections"
                      onClick={() => {
                        if (
                          confirmDeleteBranch(line, chain.groupId, chain.label)
                        )
                          deleteBranch(line.id, chain.groupId)
                      }}
                      className="shrink-0 text-[11px] text-red-500 hover:text-red-700"
                    >
                      ✕
                    </button>
                  )}
                </div>

                {chain.nodeIds.length === 0 ? (
                  <p className="mt-1 px-1 text-[11px] text-slate-400">
                    No connections yet.
                  </p>
                ) : (() => {
                    const visibleEntries = chain.nodeIds
                      .map((nodeId, index) => ({ nodeId, index }))
                      .filter(
                        ({ nodeId }) =>
                          !hideWaypoints ||
                          project.nodes[nodeId]?.kind !== 'waypoint',
                      )
                    if (visibleEntries.length === 0) {
                      return (
                        <p className="mt-1 px-1 text-[11px] text-slate-400">
                          Waypoints hidden.
                        </p>
                      )
                    }
                    return (
                      <ol className="mt-1 space-y-0.5">
                        {visibleEntries.map(({ nodeId, index }, visibleIndex) => {
                          const node = project.nodes[nodeId]
                          const prevEntry = visibleEntries[visibleIndex - 1]
                          const nextEntry = visibleEntries[visibleIndex + 1]
                          const incoming = chain.segments[index - 1]
                          const outgoing = chain.segments[index]
                          const anchored =
                            connecting && connect
                              ? connect.anchorId
                                ? connect.anchorId === nodeId &&
                                  (connect.bridgeId === null ||
                                    outgoing?.id === connect.bridgeId)
                                : !incoming &&
                                  chain.segments[0]?.id === connect.bridgeId
                              : false
                          return (
                            <li
                              key={`${nodeId}-${index}`}
                              className={`flex items-center gap-2 rounded text-xs ${
                                anchored ? 'bg-blue-100 text-blue-900' : ''
                              }`}
                              title={
                                anchored
                                  ? connect?.anchorId
                                    ? 'The next clicked stop goes after this one'
                                    : 'The next clicked stop goes before this one'
                                  : undefined
                              }
                            >
                              <span
                                className={`w-4 shrink-0 text-right ${
                                  anchored ? 'text-blue-600' : 'text-slate-400'
                                }`}
                              >
                                {anchored ? '▸' : visibleIndex + 1}
                              </span>
                          <button
                            type="button"
                            onClick={() => setSelectedNode(nodeId)}
                            className={`min-w-0 flex-1 truncate text-left hover:underline ${
                              anchored
                                ? 'font-medium text-blue-900'
                                : 'text-slate-700'
                            }`}
                          >
                            {node?.name ?? 'Missing stop'}
                            <NodeInfo info={node?.info} />
                          </button>
                          <span className="flex shrink-0 items-center gap-1 text-slate-400">
                            {!editMode ? (
                              <span
                                className={`w-3 ${
                                  incoming ? legTone(incoming) : ''
                                }`}
                                title={
                                  incoming ? legTitle(incoming) : undefined
                                }
                              >
                                {incoming ? MODE_GLYPH[incoming.mode] : ''}
                              </span>
                            ) : incoming ? (
                              <button
                                type="button"
                                title={legTitle(incoming)}
                                onClick={() =>
                                  setSegmentMode(
                                    line.id,
                                    incoming.id,
                                    NEXT_MODE[incoming.mode],
                                  )
                                }
                                className={`w-3 ${
                                  legTone(incoming) || 'hover:text-slate-900'
                                }`}
                              >
                                {MODE_GLYPH[incoming.mode]}
                              </button>
                            ) : (
                              <span className="w-3" />
                            )}
                            {!editMode ? null : prevEntry ? (
                              <button
                                type="button"
                                title="Move earlier"
                                onClick={() =>
                                  moveStop(
                                    line.id,
                                    chainIndex,
                                    index,
                                    prevEntry.index - index,
                                  )
                                }
                                className="w-3 hover:text-slate-900"
                              >
                                ↑
                              </button>
                            ) : (
                              <span className="w-3" />
                            )}
                            {!editMode ? null : nextEntry ? (
                              <button
                                type="button"
                                title="Move later"
                                onClick={() =>
                                  moveStop(
                                    line.id,
                                    chainIndex,
                                    index,
                                    nextEntry.index - index,
                                  )
                                }
                                className="w-3 hover:text-slate-900"
                              >
                                ↓
                              </button>
                            ) : (
                              <span className="w-3" />
                            )}
                            {editMode && (
                              <>
                                <button
                                  type="button"
                                  title={
                                    outgoing
                                      ? 'Insert stops after this one'
                                      : 'Continue the branch from this stop'
                                  }
                                  onClick={() =>
                                    startConnecting(line.id, chain.groupId, {
                                      anchorId: nodeId,
                                      bridgeId: outgoing?.id ?? null,
                                    })
                                  }
                                  className="hover:text-blue-600"
                                >
                                  +
                                </button>
                                {incoming && outgoing ? (
                                  <button
                                    type="button"
                                    title="Split the branch here; this stop ends the first one and starts the second"
                                    onClick={() =>
                                      splitBranch(line.id, outgoing.id)
                                    }
                                    className="hover:text-blue-600"
                                  >
                                    ✂
                                  </button>
                                ) : (
                                  <span className="w-3" />
                                )}
                                <button
                                  type="button"
                                  title={
                                    incoming && outgoing
                                      ? 'Remove stop and connect its neighbours'
                                      : 'Remove stop from this branch'
                                  }
                                  onClick={() =>
                                    removeStop(
                                      line.id,
                                      incoming?.id ?? null,
                                      outgoing?.id ?? null,
                                    )
                                  }
                                  className="hover:text-red-600"
                                >
                                  ✕
                                </button>
                              </>
                            )}
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                    )
                  })()}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
