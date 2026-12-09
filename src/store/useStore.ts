import { create } from 'zustand'
import { produce } from 'immer'
import type {
  GroupId,
  LatLng,
  Line,
  LineId,
  MapNode,
  NodeId,
  NodeKind,
  Project,
  ProjectId,
  Segment,
  SegmentId,
  SegmentMode,
  TypeId,
} from '../types'
import { createProject, duplicateProject } from '../lib/project'
import { mergeProjects } from '../lib/exchange'
import {
  ensureFolderAccess,
  forgetSyncFolder,
  loadSyncFolder,
  pickSyncFolder,
  readProjects,
  writeProjects,
  type SyncDirectoryHandle,
} from '../lib/folderSync'
import {
  EMPTY_GITHUB_CONFIG,
  clearGitHubConfig,
  fetchRepoInfo,
  loadGitHubConfig,
  parseShareUrl,
  pullProjectsFromGitHub,
  pushProjectsToGitHub,
  saveGitHubConfig,
  type GitHubConfig,
  type SharedRepoRef,
} from '../lib/githubSync'
import { STOP_COLOR, createNode, nearestNode } from '../lib/nodes'
import {
  applySegmentMode,
  isRouted,
  createLine,
  createLineType,
  createSegment,
  duplicateLine,
  insertStop,
  mergeBranches,
  removeChainStop,
  removeNodeFromLine,
  moveChainStop,
  refreshBranchLabels,
  splitBranch,
} from '../lib/lines'
import { createId } from '../lib/id'
import {
  hydrateRouteCache,
  mapWithConcurrency,
  routeBetween,
  withEndpoints,
  type RouteResult,
} from '../lib/routing'
import {
  emptyWorkspace,
  indexedDbBackend,
  railOverlayStorage,
  recentColorsStorage,
  visibilityStorage,
  type Workspace,
  type WorkspaceStorage,
} from './storage'
import { withRecentColor } from '../lib/palette'
import {
  DEFAULT_VISIBILITY,
  typeKey,
  type NodeVisibility,
  type VisibilityState,
} from '../lib/visibility'

export type TabId = 'stops' | 'lines' | 'data'

export type SaveState = 'idle' | 'saving' | 'saved'

/** How an imported project lands: new entry, folded in, or overwriting. */
export type ImportMode = 'new' | 'merge' | 'replace'

/** State of the optional link to a folder on disk (Chrome/Edge only). */
export interface FolderSyncState {
  connected: boolean
  name: string | null
  lastSyncAt: string | null
  busy: boolean
  error: string | null
}

/** State of the optional GitHub repository sync. */
export interface GitHubSyncState {
  config: GitHubConfig
  isPrivate: boolean | null
  canWrite: boolean | null
  lastSyncAt: string | null
  busy: boolean
  error: string | null
  notice: string | null
}

export const INITIAL_GITHUB_STATE: GitHubSyncState = {
  config: EMPTY_GITHUB_CONFIG,
  isPrivate: null,
  canWrite: null,
  lastSyncAt: null,
  busy: false,
  error: null,
  notice: null,
}

/** Undoable snapshots; routing results and view changes are not recorded. */
export interface HistoryState {
  past: number
  future: number
}

/** Progress of the background routing requests. */
export interface RoutingState {
  pending: number
  /** Connections queued since the router was last idle, and how many are done. */
  total: number
  done: number
  failed: number
  error: string | null
  /** What the router is doing right now, e.g. which server it waits for. */
  status: string | null
  startedAt: number | null
}

export const IDLE_ROUTING: RoutingState = {
  pending: 0,
  total: 0,
  done: 0,
  failed: 0,
  error: null,
  status: null,
  startedAt: null,
}

/**
 * Active "click stops on the map to chain them" session. When `bridgeId` is
 * set the clicked stops are threaded into that connection instead of being
 * appended, so the chain never breaks apart.
 */
export interface ConnectState {
  lineId: LineId
  groupId: GroupId
  anchorId: NodeId | null
  bridgeId: SegmentId | null
}

interface StoreState {
  workspace: Workspace
  hydrated: boolean
  activeTab: TabId
  saveState: SaveState
  placementKind: NodeKind | null
  selectedNodeId: NodeId | null
  hoveredNodeId: NodeId | null
  selectedLineId: LineId | null
  connect: ConnectState | null
  /** Stop whose quick name/colour editor is open right after placing it. */
  namingNodeId: NodeId | null
  /** Stop whose row in the Stops tab shows its details. */
  expandedNodeId: NodeId | null
  /** Stop whose details are open for editing; it is expanded as well. */
  editingNodeId: NodeId | null
  /** Line whose row in the Lines tab is expanded. */
  expandedLineId: LineId | null
  /** Line currently being played back on the map (hides everything else). */
  playingLineId: LineId | null
  /** What the map draws, by node kind and line type. */
  visibility: VisibilityState
  /** Colour given to the next stop; waypoints stay grey. */
  lastStopColor: string
  /** Colours picked lately, offered as swatches. Most recent first. */
  recentColors: string[]
  /** Mode used for connections created from now on. */
  defaultSegmentMode: SegmentMode
  /** OpenRailwayMap tracks drawn over the base map. */
  railOverlay: boolean
  routing: RoutingState
  history: HistoryState
  folder: FolderSyncState
  github: GitHubSyncState
  /** True when opened from a shared GitHub link; edits are blocked. */
  readOnly: boolean
  sharedSource: SharedRepoRef | null
  sharedError: string | null
  hydrate: () => Promise<void>
  undo: () => void
  redo: () => void
  connectFolder: () => Promise<void>
  disconnectFolder: () => Promise<void>
  syncToFolder: () => Promise<void>
  loadFromFolder: () => Promise<string[]>
  setGitHubConfig: (patch: Partial<GitHubConfig>) => void
  testGitHubConnection: () => Promise<void>
  pushToGitHub: () => Promise<void>
  pullFromGitHub: () => Promise<string[]>
  disconnectGitHub: () => Promise<void>
  loadSharedFromGitHub: (ref: SharedRepoRef) => Promise<void>
  saveSharedToLocal: () => Promise<void>
  exitReadOnly: () => Promise<void>
  setActiveTab: (tab: TabId) => void
  setPlacementKind: (kind: NodeKind | null) => void
  setSelectedNode: (id: NodeId | null) => void
  setHoveredNode: (id: NodeId | null) => void
  setNamingNode: (id: NodeId | null) => void
  setExpandedNode: (id: NodeId | null) => void
  setEditingNode: (id: NodeId | null) => void
  setExpandedLine: (id: LineId | null) => void
  playLine: (id: LineId) => void
  stopPlayback: () => void
  /** Opens a node's details in the Stops tab, wherever it was clicked from. */
  revealNode: (id: NodeId) => void
  /** Opens a line in the Lines tab, wherever it was clicked from. */
  revealLine: (id: LineId) => void
  /** Drops whatever is armed or selected, as Escape does. */
  clearFocus: () => void
  setNodeVisibility: (kind: NodeKind, value: NodeVisibility) => void
  toggleTypeVisibility: (typeId: TypeId | null) => void
  rememberColor: (color: string) => void
  addNode: (kind: NodeKind, lat: number, lng: number) => MapNode
  updateNode: (id: NodeId, patch: Partial<Omit<MapNode, 'id'>>) => void
  deleteNode: (id: NodeId) => void
  setSelectedLine: (id: LineId | null) => void
  addLine: (input: {
    name: string
    description?: string
    color?: string
    typeId?: TypeId | null
  }) => Line
  updateLine: (
    id: LineId,
    patch: Partial<Omit<Line, 'id' | 'segments'>>,
  ) => void
  duplicateLine: (id: LineId) => Line | null
  deleteLine: (id: LineId) => void
  addLineType: (name: string) => TypeId | null
  renameLineType: (id: TypeId, name: string) => void
  deleteLineType: (id: TypeId) => void
  addBranch: (lineId: LineId) => void
  renameBranch: (lineId: LineId, groupId: GroupId, label: string) => void
  deleteBranch: (lineId: LineId, groupId: GroupId) => void
  /** Append the source branch to the target one, joining their ends. */
  mergeBranches: (
    lineId: LineId,
    targetGroupId: GroupId,
    sourceGroupId: GroupId,
  ) => void
  /** Cut a branch at the stop the given connection leaves from. */
  splitBranch: (lineId: LineId, atSegmentId: SegmentId) => void
  startConnecting: (
    lineId: LineId,
    groupId: GroupId,
    at?: { anchorId?: NodeId | null; bridgeId?: SegmentId | null },
  ) => void
  stopConnecting: () => void
  connectTo: (nodeId: NodeId) => void
  connectAt: (lat: number, lng: number) => void
  removeSegment: (lineId: LineId, segmentId: SegmentId) => void
  removeStop: (
    lineId: LineId,
    incomingSegmentId: SegmentId | null,
    outgoingSegmentId: SegmentId | null,
  ) => void
  moveStop: (
    lineId: LineId,
    chainIndex: number,
    stopIndex: number,
    delta: number,
  ) => void
  setDefaultSegmentMode: (mode: SegmentMode) => void
  setRailOverlay: (visible: boolean) => void
  setSegmentMode: (
    lineId: LineId,
    segmentId: SegmentId,
    mode: SegmentMode,
  ) => void
  setLineMode: (lineId: LineId, mode: SegmentMode) => void
  /** `retryFailed` also retries the connections whose last attempt failed. */
  routeStaleSegments: (options?: { retryFailed?: boolean }) => Promise<void>
  /** Stops the running routing; unfinished connections stay unrouted. */
  cancelRouting: () => void
  createNewProject: (name: string) => void
  importProject: (project: Project, mode: ImportMode) => void
  switchProject: (id: ProjectId) => void
  renameProject: (id: ProjectId, name: string) => void
  duplicateActiveProject: () => void
  deleteProject: (id: ProjectId) => void
  setMapView: (center: LatLng, zoom: number) => void
  updateActiveProject: (recipe: (project: Project) => void) => void
}

let storage: WorkspaceStorage = indexedDbBackend

/** Swap the persistence backend (used by tests, and later by folder sync). */
export function setStorageBackend(backend: WorkspaceStorage) {
  storage = backend
}

function withFallbackProject(workspace: Workspace): Workspace {
  const ids = Object.keys(workspace.projects)
  if (ids.length === 0) {
    const project = createProject('Untitled network')
    return {
      ...workspace,
      activeProjectId: project.id,
      projects: { [project.id]: project },
    }
  }
  const activeId =
    workspace.activeProjectId && workspace.projects[workspace.activeProjectId]
      ? workspace.activeProjectId
      : ids[0]
  return { ...workspace, activeProjectId: activeId }
}

function activeProject(workspace: Workspace): Project | undefined {
  const id = workspace.activeProjectId
  return id ? workspace.projects[id] : undefined
}

/** Segments with a routing request in flight, so they are not queued twice. */
const routingSegments = new Set<SegmentId>()

/** Routing runs are chained, so awaiting one also awaits the queued ones. */
let routingRun: Promise<void> | null = null
let routingAbort: AbortController | null = null
/** Bumped by a cancel, so runs queued before it are dropped too. */
let routingEpoch = 0

let saveTimer: ReturnType<typeof setTimeout> | undefined

const HISTORY_LIMIT = 50
let past: Workspace[] = []
let future: Workspace[] = []
let folderHandle: SyncDirectoryHandle | null = null

export const useStore = create<StoreState>((set, get) => {
  function persist(workspace: Workspace) {
    if (get().readOnly) return
    set({ saveState: 'saving' })
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      void storage.save(workspace).then(() => set({ saveState: 'saved' }))
      if (folderHandle) void syncFolder(false)
    }, 400)
  }

  /**
   * Edits are undoable by default; background results (routing) and view
   * changes pass `history: false` so they never eat an undo step. Immer keeps
   * the snapshots structurally shared, so the stack stays cheap at 10k stops.
   */
  function commit(
    recipe: (workspace: Workspace) => void,
    options: { history?: boolean; allowReadOnly?: boolean } = {},
  ) {
    if (get().readOnly && !options.allowReadOnly) return
    const previous = get().workspace
    const workspace = produce(previous, (draft) => {
      recipe(draft)
      const project = activeProject(draft)
      if (!project) return
      for (const line of Object.values(project.lines)) {
        refreshBranchLabels(line, project.nodes)
      }
    })
    if (workspace === previous) return
    if (options.history !== false && !get().readOnly) {
      past.push(previous)
      if (past.length > HISTORY_LIMIT) past.shift()
      future = []
    }
    set({ workspace, history: { past: past.length, future: future.length } })
    persist(workspace)
  }

  /**
   * Undo only rewinds the data: where the map is currently looking is kept,
   * otherwise panning around would jump back with every step.
   */
  function restore(snapshot: Workspace) {
    const current = get().workspace
    const workspace = produce(snapshot, (draft) => {
      for (const project of Object.values(draft.projects)) {
        const live = current.projects[project.id]
        if (!live) continue
        project.center = live.center
        project.zoom = live.zoom
      }
    })
    set({
      workspace,
      history: { past: past.length, future: future.length },
      connect: null,
      placementKind: null,
    })
    persist(workspace)
    void get().routeStaleSegments()
  }

  async function syncFolder(prompt: boolean) {
    if (!folderHandle) return
    set((state) => ({ folder: { ...state.folder, busy: true, error: null } }))
    try {
      if (!(await ensureFolderAccess(folderHandle, prompt))) {
        set((state) => ({
          folder: {
            ...state.folder,
            busy: false,
            error: 'The folder needs permission again — press Sync now.',
          },
        }))
        return
      }
      await writeProjects(
        folderHandle,
        Object.values(get().workspace.projects),
      )
      set((state) => ({
        folder: {
          ...state.folder,
          busy: false,
          error: null,
          lastSyncAt: new Date().toISOString(),
        },
      }))
    } catch (error) {
      set((state) => ({
        folder: {
          ...state.folder,
          busy: false,
          error: error instanceof Error ? error.message : 'Folder sync failed.',
        },
      }))
    }
  }

  /**
   * Adds a node to the branch being connected. `create` marks a node that is
   * not in the project yet, so placing it and wiring it up is one undo step.
   */
  function threadIntoConnection(node: MapNode, create: boolean) {
    const { connect } = get()
    if (!connect) return
    const { anchorId, bridgeId } = connect
    const anchorOnly = !bridgeId && (!anchorId || anchorId === node.id)

    let nextBridgeId: SegmentId | null = null
    if (create || !anchorOnly) {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[connect.lineId]
        if (!project || !line) return
        if (create) project.nodes[node.id] = node
        if (!anchorOnly) {
          if (bridgeId) {
            nextBridgeId = insertStop(
              line,
              bridgeId,
              node,
              project.nodes,
              anchorId ? 'after' : 'before',
              get().defaultSegmentMode,
            )
          } else {
            const from = anchorId ? project.nodes[anchorId] : undefined
            if (!from) return
            line.segments.push(
              createSegment(
                from,
                node,
                connect.groupId,
                get().defaultSegmentMode,
              ),
            )
          }
        }
        project.updatedAt = new Date().toISOString()
      })
    }

    set({
      connect: {
        ...connect,
        anchorId: node.id,
        bridgeId: anchorOnly || !bridgeId ? connect.bridgeId : nextBridgeId,
      },
      ...(create ? { selectedNodeId: node.id } : {}),
    })
    if (!anchorOnly) void get().routeStaleSegments()
  }

  async function routePending(retryFailed: boolean, epoch: number) {
    const project = activeProject(get().workspace)
    if (!project || epoch !== routingEpoch) return

    const targets: {
      lineId: LineId
      segmentId: SegmentId
      mode: SegmentMode
      ends: LatLng[]
    }[] = []
    for (const line of Object.values(project.lines)) {
      for (const segment of line.segments) {
        if (!isRouted(segment.mode)) continue
        if (!segment.stale && segment.distanceM !== undefined) continue
        // A failed leg is not retried on every edit, only when asked to.
        if (segment.routeError && !retryFailed) continue
        if (routingSegments.has(segment.id)) continue
        const from = project.nodes[segment.from]
        const to = project.nodes[segment.to]
        if (!from || !to) continue
        routingSegments.add(segment.id)
        targets.push({
          lineId: line.id,
          segmentId: segment.id,
          mode: segment.mode,
          ends: [
            [from.lat, from.lng],
            [to.lat, to.lng],
          ],
        })
      }
    }
    if (targets.length === 0) return

    const abort = new AbortController()
    routingAbort = abort
    set((state) => ({
      routing: {
        ...state.routing,
        pending: state.routing.pending + targets.length,
        total: state.routing.total + targets.length,
        error: null,
        startedAt: state.routing.startedAt ?? Date.now(),
      },
    }))
    const report = (status: string) =>
      set((state) => ({ routing: { ...state.routing, status } }))

    const updateSegment = (
      target: (typeof targets)[number],
      recipe: (segment: Segment) => void,
    ) =>
      commit(
        (workspace) => {
          const line = activeProject(workspace)?.lines[target.lineId]
          const segment = line?.segments.find(
            (item) => item.id === target.segmentId,
          )
          if (!segment || segment.mode !== target.mode) return
          recipe(segment)
        },
        { history: false },
      )

    // A quick rail route is replaced by the one along the downloaded tracks,
    // unless the leg changed in the meantime.
    const applyRefined = (
      target: (typeof targets)[number],
      route: RouteResult,
    ) =>
      commit(
        (workspace) => {
          const project = activeProject(workspace)
          const segment = project?.lines[target.lineId]?.segments.find(
            (item) => item.id === target.segmentId,
          )
          if (!segment || segment.mode !== target.mode || segment.stale) return
          const ends = [project!.nodes[segment.from], project!.nodes[segment.to]]
          const moved = ends.some(
            (node, index) =>
              !node ||
              node.lat !== target.ends[index][0] ||
              node.lng !== target.ends[index][1],
          )
          if (moved) return
          segment.geometry = withEndpoints(
            route.geometry,
            target.ends[0],
            target.ends[1],
          )
          segment.distanceM = route.distanceM
        },
        { history: false },
      )

    const results = await mapWithConcurrency(
      targets.map((target) => async () => {
        try {
          abort.signal.throwIfAborted()
          const route = await routeBetween(
            target.ends[0],
            target.ends[1],
            target.mode,
            { signal: abort.signal, onProgress: report },
          )
          updateSegment(target, (segment) => {
            segment.geometry = withEndpoints(
              route.geometry,
              target.ends[0],
              target.ends[1],
            )
            segment.distanceM = route.distanceM
            segment.durationS = route.durationS
            segment.stale = false
            delete segment.routeError
          })
          void route.refined?.then((better) => {
            if (better) applyRefined(target, better)
          })
        } catch (error) {
          if (abort.signal.aborted) throw error
          // Drawn as a straight line until a retry finds the route.
          updateSegment(target, (segment) => {
            segment.geometry = []
            segment.distanceM = undefined
            segment.durationS = undefined
            segment.routeError =
              error instanceof Error ? error.message : String(error)
          })
          throw error
        } finally {
          set((state) => ({
            routing: { ...state.routing, done: state.routing.done + 1 },
          }))
        }
      }),
    )

    if (routingAbort === abort) routingAbort = null
    for (const target of targets) routingSegments.delete(target.segmentId)
    const failures = abort.signal.aborted
      ? []
      : results.filter(
          (item): item is PromiseRejectedResult => item.status === 'rejected',
        )
    const firstReason = failures[0]?.reason
    set((state) => {
      const pending = Math.max(0, state.routing.pending - targets.length)
      const idle = pending === 0
      return {
        routing: {
          pending,
          total: idle ? 0 : state.routing.total,
          done: idle ? 0 : state.routing.done,
          startedAt: idle ? null : state.routing.startedAt,
          status: idle ? null : state.routing.status,
          failed: failures.length,
          error: abort.signal.aborted
            ? 'Routing was cancelled'
            : failures.length > 0
              ? `${failures.length} connection(s) could not be routed${
                  firstReason instanceof Error ? `: ${firstReason.message}` : ''
                }`
              : null,
        },
      }
    })
  }

  return {
    workspace: emptyWorkspace(),
    hydrated: false,
    activeTab: 'stops',
    saveState: 'idle',
    placementKind: null,
    selectedNodeId: null,
    expandedNodeId: null,
    editingNodeId: null,
    hoveredNodeId: null,
    selectedLineId: null,
    expandedLineId: null,
    playingLineId: null,
    visibility: DEFAULT_VISIBILITY,
    connect: null,
    namingNodeId: null,
    lastStopColor: STOP_COLOR,
    recentColors: [],
    defaultSegmentMode: 'straight',
    railOverlay: false,
    routing: IDLE_ROUTING,
    history: { past: 0, future: 0 },
    folder: {
      connected: false,
      name: null,
      lastSyncAt: null,
      busy: false,
      error: null,
    },
    github: INITIAL_GITHUB_STATE,
    readOnly: false,
    sharedSource: null,
    sharedError: null,

    hydrate: async () => {
      if (get().hydrated) return
      await hydrateRouteCache()
      const sharedRef =
        typeof window !== 'undefined'
          ? parseShareUrl(window.location.search)
          : null
      if (sharedRef) {
        const [railOverlay, visibility] = await Promise.all([
          railOverlayStorage.load(),
          visibilityStorage.load(),
        ])
        set({ railOverlay, visibility })
        await get().loadSharedFromGitHub(sharedRef)
        return
      }
      const [loaded, recentColors, railOverlay, visibility, ghConfig] =
        await Promise.all([
          storage.load(),
          recentColorsStorage.load(),
          railOverlayStorage.load(),
          visibilityStorage.load(),
          loadGitHubConfig(),
        ])
      set({
        recentColors,
        railOverlay,
        visibility,
        github: { ...INITIAL_GITHUB_STATE, config: ghConfig },
      })
      past = []
      future = []
      set({
        workspace: withFallbackProject(loaded ?? emptyWorkspace()),
        hydrated: true,
        readOnly: false,
        sharedSource: null,
        sharedError: null,
        history: { past: 0, future: 0 },
      })
      folderHandle = await loadSyncFolder()
      if (folderHandle) {
        set((state) => ({
          folder: {
            ...state.folder,
            connected: true,
            name: folderHandle?.name ?? null,
          },
        }))
      }
      void get().routeStaleSegments()
    },

    rememberColor: (color) => {
      const recentColors = withRecentColor(get().recentColors, color)
      if (recentColors === get().recentColors) return
      set({ recentColors })
      void recentColorsStorage.save(recentColors)
    },

    undo: () => {
      if (get().readOnly) return
      const previous = past.pop()
      if (!previous) return
      future.push(get().workspace)
      restore(previous)
    },

    redo: () => {
      if (get().readOnly) return
      const next = future.pop()
      if (!next) return
      past.push(get().workspace)
      restore(next)
    },

    connectFolder: async () => {
      try {
        folderHandle = await pickSyncFolder()
      } catch {
        return
      }
      set((state) => ({
        folder: {
          ...state.folder,
          connected: true,
          name: folderHandle?.name ?? null,
          error: null,
        },
      }))
      await syncFolder(true)
    },

    disconnectFolder: async () => {
      folderHandle = null
      await forgetSyncFolder()
      set({
        folder: {
          connected: false,
          name: null,
          lastSyncAt: null,
          busy: false,
          error: null,
        },
      })
    },

    syncToFolder: () => syncFolder(true),

    /** Pull every *.busmap.json back in, replacing same-id projects. */
    loadFromFolder: async () => {
      if (!folderHandle) return []
      set((state) => ({ folder: { ...state.folder, busy: true, error: null } }))
      try {
        if (!(await ensureFolderAccess(folderHandle, true))) {
          set((state) => ({
            folder: {
              ...state.folder,
              busy: false,
              error: 'The folder needs permission again.',
            },
          }))
          return []
        }
        const { projects, warnings } = await readProjects(folderHandle)
        commit((workspace) => {
          for (const project of projects) {
            workspace.projects[project.id] = project
          }
          if (!workspace.activeProjectId && projects[0]) {
            workspace.activeProjectId = projects[0].id
          }
        })
        set((state) => ({ folder: { ...state.folder, busy: false } }))
        void get().routeStaleSegments()
        return warnings
      } catch (error) {
        set((state) => ({
          folder: {
            ...state.folder,
            busy: false,
            error:
              error instanceof Error ? error.message : 'Reading the folder failed.',
          },
        }))
        return []
      }
    },

    setGitHubConfig: (patch) => {
      const next: GitHubConfig = { ...get().github.config, ...patch }
      set((state) => ({
        github: {
          ...state.github,
          config: next,
          error: null,
          notice: null,
        },
      }))
      void saveGitHubConfig(next)
    },

    testGitHubConnection: async () => {
      const { config } = get().github
      set((state) => ({
        github: { ...state.github, busy: true, error: null, notice: null },
      }))
      try {
        const info = await fetchRepoInfo(config)
        const notice = !info.canWrite
          ? 'Connected, but this token does not have write access to push.'
          : info.private
            ? 'Connected (private repo — only you can sync; make it public to share view-only).'
            : 'Connected (public repo — you can sync and share a view-only link).'
        set((state) => ({
          github: {
            ...state.github,
            busy: false,
            isPrivate: info.private,
            canWrite: info.canWrite,
            error: info.canWrite ? null : notice,
            notice: info.canWrite ? notice : null,
          },
        }))
      } catch (error) {
        set((state) => ({
          github: {
            ...state.github,
            busy: false,
            error:
              error instanceof Error ? error.message : 'GitHub check failed.',
          },
        }))
      }
    },

    pushToGitHub: async () => {
      if (get().readOnly) return
      const { config } = get().github
      set((state) => ({
        github: { ...state.github, busy: true, error: null, notice: null },
      }))
      try {
        const info = await fetchRepoInfo(config)
        if (!info.canWrite) {
          throw new Error(
            'This token does not have write permission on the repository.',
          )
        }
        const projects = Object.values(get().workspace.projects)
        const result = await pushProjectsToGitHub(config, projects)
        const notice =
          result.pushed === 0
            ? 'Already up to date on GitHub.'
            : `Pushed ${result.pushed} project(s) to GitHub${
                result.unchanged > 0 ? ` (${result.unchanged} unchanged)` : ''
              }.`
        set((state) => ({
          github: {
            ...state.github,
            busy: false,
            isPrivate: info.private,
            canWrite: info.canWrite,
            lastSyncAt: new Date().toISOString(),
            error: null,
            notice,
          },
        }))
      } catch (error) {
        set((state) => ({
          github: {
            ...state.github,
            busy: false,
            error:
              error instanceof Error ? error.message : 'GitHub push failed.',
          },
        }))
      }
    },

    pullFromGitHub: async () => {
      if (get().readOnly) return []
      const { config } = get().github
      set((state) => ({
        github: { ...state.github, busy: true, error: null, notice: null },
      }))
      try {
        const { projects, warnings } = await pullProjectsFromGitHub(config)
        if (projects.length === 0) {
          set((state) => ({
            github: {
              ...state.github,
              busy: false,
              notice: 'No .busmap.json files found in that repository.',
            },
          }))
          return warnings
        }
        commit((workspace) => {
          for (const project of projects) {
            workspace.projects[project.id] = project
          }
          if (
            !workspace.activeProjectId ||
            !workspace.projects[workspace.activeProjectId]
          ) {
            workspace.activeProjectId = projects[0].id
          }
        })
        set((state) => ({
          github: {
            ...state.github,
            busy: false,
            lastSyncAt: new Date().toISOString(),
            notice: `Pulled ${projects.length} project(s) from GitHub.`,
          },
        }))
        void get().routeStaleSegments()
        return warnings
      } catch (error) {
        set((state) => ({
          github: {
            ...state.github,
            busy: false,
            error:
              error instanceof Error ? error.message : 'GitHub pull failed.',
          },
        }))
        return []
      }
    },

    disconnectGitHub: async () => {
      await clearGitHubConfig()
      set({ github: INITIAL_GITHUB_STATE })
    },

    loadSharedFromGitHub: async (ref) => {
      past = []
      future = []
      set({
        readOnly: true,
        sharedSource: ref,
        sharedError: null,
        placementKind: null,
        connect: null,
        playingLineId: null,
        namingNodeId: null,
        editingNodeId: null,
        history: { past: 0, future: 0 },
      })
      try {
        const { projects } = await pullProjectsFromGitHub(ref)
        if (projects.length === 0) {
          set({
            hydrated: true,
            sharedError: `No .busmap.json projects found in ${ref.owner}/${ref.repo}.`,
          })
          return
        }
        const byId: Record<ProjectId, Project> = {}
        for (const project of projects) byId[project.id] = project
        if (ref.projectId && !byId[ref.projectId]) {
          set({
            hydrated: true,
            sharedError: `Project "${ref.projectId}" was not found in ${ref.owner}/${ref.repo}. Push it to GitHub first or open the repository link instead.`,
          })
          return
        }
        const activeProjectId = ref.projectId ?? projects[0].id
        set({
          workspace: {
            schemaVersion: 1,
            activeProjectId,
            projects: byId,
          },
          hydrated: true,
          sharedError: null,
        })
      } catch (error) {
        set({
          hydrated: true,
          sharedError:
            error instanceof Error
              ? error.message
              : `Could not load ${ref.owner}/${ref.repo} from GitHub.`,
        })
      }
    },

    saveSharedToLocal: async () => {
      const current = activeProject(get().workspace)
      if (!current) return
      const local = withFallbackProject((await storage.load()) ?? emptyWorkspace())
      const copy = duplicateProject(current, `${current.name} (local copy)`)
      const next: Workspace = {
        ...local,
        activeProjectId: copy.id,
        projects: { ...local.projects, [copy.id]: copy },
      }
      await storage.save(next)
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        url.searchParams.delete('gh')
        url.searchParams.delete('ref')
        url.searchParams.delete('path')
        url.searchParams.delete('project')
        window.history.replaceState({}, '', url.toString())
      }
      const ghConfig = await loadGitHubConfig()
      folderHandle = await loadSyncFolder()
      past = []
      future = []
      set((state) => ({
        workspace: next,
        readOnly: false,
        playingLineId: null,
        sharedSource: null,
        sharedError: null,
        github: { ...INITIAL_GITHUB_STATE, config: ghConfig },
        folder: folderHandle
          ? {
              ...state.folder,
              connected: true,
              name: folderHandle.name ?? null,
            }
          : state.folder,
        history: { past: 0, future: 0 },
      }))
      if (folderHandle) void syncFolder(false)
    },

    exitReadOnly: async () => {
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        url.searchParams.delete('gh')
        url.searchParams.delete('ref')
        url.searchParams.delete('path')
        url.searchParams.delete('project')
        window.history.replaceState({}, '', url.toString())
      }
      set({
        hydrated: false,
        readOnly: false,
        playingLineId: null,
        sharedSource: null,
        sharedError: null,
      })
      await get().hydrate()
    },

    setActiveTab: (tab) => set({ activeTab: tab }),

    setPlacementKind: (kind) => {
      if (get().readOnly && kind !== null) return
      set({
        placementKind: kind,
        connect: kind ? null : get().connect,
        playingLineId: kind ? null : get().playingLineId,
      })
    },

    setSelectedNode: (id) => set({ selectedNodeId: id }),

    setExpandedNode: (id) =>
      set({
        expandedNodeId: id,
        editingNodeId: id === null ? null : get().editingNodeId,
      }),

    setEditingNode: (id) => {
      if (get().readOnly && id !== null) return
      set({ editingNodeId: id, expandedNodeId: id ?? get().expandedNodeId })
    },

    setExpandedLine: (id) => set({ expandedLineId: id }),

    playLine: (id) => {
      const line = activeProject(get().workspace)?.lines[id]
      if (!line || line.segments.length === 0) return
      set({
        playingLineId: id,
        selectedLineId: id,
        expandedLineId: id,
        placementKind: null,
        connect: null,
        namingNodeId: null,
        editingNodeId: null,
      })
    },

    stopPlayback: () => set({ playingLineId: null }),

    /** Clicking a stop on the map shows its details, but not its editor. */
    revealNode: (id) =>
      set({
        selectedNodeId: id,
        expandedNodeId: id,
        editingNodeId: null,
        activeTab: 'stops',
      }),

    revealLine: (id) =>
      set({ selectedLineId: id, expandedLineId: id, activeTab: 'lines' }),

    clearFocus: () => {
      if (get().playingLineId) {
        set({ playingLineId: null })
        return
      }
      // The quick editor closes first, leaving placement armed.
      if (get().namingNodeId) {
        set({ namingNodeId: null })
        return
      }
      get().setPlacementKind(null)
      get().stopConnecting()
      set({
        selectedNodeId: null,
        selectedLineId: null,
        expandedNodeId: null,
        editingNodeId: null,
        expandedLineId: null,
      })
    },

    setNodeVisibility: (kind, value) => {
      const visibility = { ...get().visibility, [kind]: value }
      set({ visibility })
      void visibilityStorage.save(visibility)
    },

    toggleTypeVisibility: (typeId) => {
      const key = typeKey(typeId)
      const current = get().visibility
      const visibility = {
        ...current,
        hiddenTypes: current.hiddenTypes.includes(key)
          ? current.hiddenTypes.filter((item) => item !== key)
          : [...current.hiddenTypes, key],
      }
      set({ visibility })
      void visibilityStorage.save(visibility)
    },

    setHoveredNode: (id) => set({ hoveredNodeId: id }),

    setNamingNode: (id) => set({ namingNodeId: id }),

    /**
     * A new stop starts from the last colour used and, when another stop sits
     * within 200 m, borrows its name, so the quick editor usually only needs
     * an Enter. Waypoints stay plain and skip the editor entirely.
     */
    addNode: (kind, lat, lng) => {
      const project = get().workspace.activeProjectId
        ? get().workspace.projects[get().workspace.activeProjectId!]
        : undefined
      const existing = project
        ? Object.values(project.nodes).filter((node) => node.kind === kind)
            .length
        : 0
      const node = createNode(kind, lat, lng, existing + 1)
      if (kind === 'stop') {
        node.color = get().lastStopColor
        const neighbour = project
          ? nearestNode(Object.values(project.nodes), 'stop', lat, lng)
          : null
        if (neighbour) node.name = neighbour.name
      }
      commit((workspace) => {
        const id = workspace.activeProjectId
        const target = id ? workspace.projects[id] : undefined
        if (!target) return
        target.nodes[node.id] = node
        target.updatedAt = new Date().toISOString()
      })
      set({
        selectedNodeId: node.id,
        namingNodeId: kind === 'stop' ? node.id : null,
      })
      return node
    },

    updateNode: (id, patch) => {
      const current = activeProject(get().workspace)?.nodes[id]
      if (!current) return
      // `updatedAt` alone would make a no-op edit look like a change and cost
      // an undo step, so patches that change nothing are dropped here.
      const entries = Object.entries(patch) as [keyof MapNode, unknown][]
      if (entries.every(([key, value]) => current[key] === value)) return
      const kind = patch.kind ?? current.kind
      if (patch.color && kind === 'stop') set({ lastStopColor: patch.color })
      commit((workspace) => {
        const projectId = workspace.activeProjectId
        const project = projectId ? workspace.projects[projectId] : undefined
        const node = project?.nodes[id]
        if (!project || !node) return
        Object.assign(node, patch)
        if (patch.lat !== undefined || patch.lng !== undefined) {
          for (const line of Object.values(project.lines)) {
            for (const segment of line.segments) {
              if (segment.from !== id && segment.to !== id) continue
              if (isRouted(segment.mode)) {
                segment.stale = true
                delete segment.routeError
              } else {
                const from = project.nodes[segment.from]
                const to = project.nodes[segment.to]
                if (from && to) {
                  segment.geometry = [
                    [from.lat, from.lng],
                    [to.lat, to.lng],
                  ]
                }
              }
            }
          }
        }
        project.updatedAt = new Date().toISOString()
      })
      if (patch.lat !== undefined || patch.lng !== undefined) {
        void get().routeStaleSegments()
      }
    },

    deleteNode: (id) => {
      const prevConnect = get().connect
      let fallbackAnchor: NodeId | null = null
      if (prevConnect?.anchorId === id) {
        const line = activeProject(get().workspace)?.lines[prevConnect.lineId]
        const segments = line?.segments ?? []
        for (let i = segments.length - 1; i >= 0; i -= 1) {
          const segment = segments[i]
          if (
            segment.to === id &&
            segment.from !== id &&
            (!prevConnect.groupId ||
              (segment.groupId ?? line?.groups[0]?.id) === prevConnect.groupId)
          ) {
            fallbackAnchor = segment.from
            break
          }
        }
      }
      commit((workspace) => {
        const projectId = workspace.activeProjectId
        const project = projectId ? workspace.projects[projectId] : undefined
        if (!project) return
        delete project.nodes[id]
        for (const line of Object.values(project.lines)) {
          removeNodeFromLine(line, id, project.nodes)
        }
        project.updatedAt = new Date().toISOString()
      })
      if (get().selectedNodeId === id) set({ selectedNodeId: null })
      if (get().expandedNodeId === id) set({ expandedNodeId: null })
      if (get().editingNodeId === id) set({ editingNodeId: null })
      if (get().namingNodeId === id) set({ namingNodeId: null })
      const { connect } = get()
      if (connect?.anchorId === id)
        set({ connect: { ...connect, anchorId: fallbackAnchor } })
    },

    setSelectedLine: (id) => set({ selectedLineId: id }),

    /**
     * A fresh line is opened with its first branch already connecting, so the
     * stops can be clicked out right away.
     */
    addLine: (input) => {
      const line = createLine(input)
      commit((workspace) => {
        const project = activeProject(workspace)
        if (!project) return
        project.lines[line.id] = line
        project.updatedAt = new Date().toISOString()
      })
      set({ selectedLineId: line.id, expandedLineId: line.id })
      get().startConnecting(line.id, line.groups[0].id)
      return line
    },

    updateLine: (id, patch) =>
      commit((workspace) => {
        const line = activeProject(workspace)?.lines[id]
        if (line) Object.assign(line, patch)
      }),

    duplicateLine: (id) => {
      const source = activeProject(get().workspace)?.lines[id]
      if (!source) return null
      const copy = duplicateLine(source)
      commit((workspace) => {
        const project = activeProject(workspace)
        if (!project) return
        project.lines[copy.id] = copy
        project.updatedAt = new Date().toISOString()
      })
      set({
        selectedLineId: copy.id,
        expandedLineId: copy.id,
        connect: null,
      })
      return copy
    },

    deleteLine: (id) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        if (project) delete project.lines[id]
      })
      set((state) => ({
        selectedLineId:
          state.selectedLineId === id ? null : state.selectedLineId,
        expandedLineId:
          state.expandedLineId === id ? null : state.expandedLineId,
        playingLineId:
          state.playingLineId === id ? null : state.playingLineId,
        connect: state.connect?.lineId === id ? null : state.connect,
      }))
    },

    addLineType: (name) => {
      const trimmed = name.trim()
      if (!trimmed) return null
      const project = activeProject(get().workspace)
      const existing = project
        ? Object.values(project.lineTypes).find(
            (type) => type.name.toLowerCase() === trimmed.toLowerCase(),
          )
        : undefined
      if (existing) return existing.id
      const type = createLineType(trimmed)
      commit((workspace) => {
        const target = activeProject(workspace)
        if (target) target.lineTypes[type.id] = type
      })
      return type.id
    },

    renameLineType: (id, name) =>
      commit((workspace) => {
        const type = activeProject(workspace)?.lineTypes[id]
        if (type && name.trim()) type.name = name.trim()
      }),

    deleteLineType: (id) =>
      commit((workspace) => {
        const project = activeProject(workspace)
        if (!project) return
        delete project.lineTypes[id]
        for (const line of Object.values(project.lines)) {
          if (line.typeId === id) line.typeId = null
        }
      }),

    addBranch: (lineId) => {
      const groupId = createId('grp')
      let added = false
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        line.groups.push({ id: groupId, label: '' })
        project.updatedAt = new Date().toISOString()
        added = true
      })
      if (added) get().startConnecting(lineId, groupId)
    },

    /** Drops a branch together with every connection that belongs to it. */
    deleteBranch: (lineId, groupId) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        line.groups = line.groups.filter((group) => group.id !== groupId)
        line.segments = line.segments.filter(
          (segment) => segment.groupId !== groupId,
        )
        project.updatedAt = new Date().toISOString()
      })
      const { connect } = get()
      if (connect?.lineId === lineId && connect.groupId === groupId) {
        set({ connect: null })
      }
    },

    mergeBranches: (lineId, targetGroupId, sourceGroupId) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        mergeBranches(
          line,
          targetGroupId,
          sourceGroupId,
          project.nodes,
          get().defaultSegmentMode,
        )
        project.updatedAt = new Date().toISOString()
      })
      const { connect } = get()
      if (connect?.lineId === lineId && connect.groupId === sourceGroupId) {
        set({ connect: null })
      }
      void get().routeStaleSegments()
    },

    splitBranch: (lineId, atSegmentId) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        splitBranch(line, atSegmentId)
        project.updatedAt = new Date().toISOString()
      })
      if (get().connect?.lineId === lineId) set({ connect: null })
    },

    renameBranch: (lineId, groupId, label) =>
      commit((workspace) => {
        const group = activeProject(workspace)?.lines[lineId]?.groups.find(
          (item) => item.id === groupId,
        )
        // Trimming here would swallow spaces as the label is typed.
        if (!group) return
        group.label = label
        // An emptied name hands the branch back to the automatic one.
        group.renamed = label.trim().length > 0
      }),

    startConnecting: (lineId, groupId, at) => {
      if (get().readOnly) return
      set({
        connect: {
          lineId,
          groupId,
          anchorId: at?.anchorId ?? null,
          bridgeId: at?.bridgeId ?? null,
        },
        placementKind: null,
        playingLineId: null,
        selectedLineId: lineId,
      })
    },

    stopConnecting: () => set({ connect: null }),

    /**
     * Threads clicked nodes into the chain: with a `bridgeId` each click
     * splits that connection in two, otherwise clicks append to the end (the
     * very first click of an empty branch only anchors).
     */
    connectTo: (nodeId) => {
      const node = activeProject(get().workspace)?.nodes[nodeId]
      if (!node) return
      threadIntoConnection(node, false)
    },

    /**
     * Clicking the map away from a node while connecting drops a waypoint
     * there and threads it in, so a detour needs no separate placement round.
     */
    connectAt: (lat, lng) => {
      const project = activeProject(get().workspace)
      if (!project || !get().connect) return
      const existing = Object.values(project.nodes).filter(
        (node) => node.kind === 'waypoint',
      ).length
      threadIntoConnection(createNode('waypoint', lat, lng, existing + 1), true)
    },

    removeSegment: (lineId, segmentId) => {
      const prevConnect = get().connect
      const prevLine = activeProject(get().workspace)?.lines[lineId]
      const removed = prevLine?.segments.find(
        (segment) => segment.id === segmentId,
      )
      commit((workspace) => {
        const line = activeProject(workspace)?.lines[lineId]
        if (!line) return
        line.segments = line.segments.filter(
          (segment) => segment.id !== segmentId,
        )
      })
      const sameGroup =
        !prevConnect?.groupId ||
        (removed?.groupId ?? prevLine?.groups[0]?.id) === prevConnect.groupId
      if (prevConnect && prevConnect.lineId === lineId && removed && sameGroup) {
        const nextAnchor =
          prevConnect.anchorId === removed.to
            ? removed.from
            : prevConnect.anchorId
        const nextBridge =
          prevConnect.bridgeId === segmentId ? null : prevConnect.bridgeId
        if (
          nextAnchor !== prevConnect.anchorId ||
          nextBridge !== prevConnect.bridgeId
        ) {
          set({
            connect: {
              ...prevConnect,
              anchorId: nextAnchor,
              bridgeId: nextBridge,
            },
          })
        }
      }
    },

    /** Drop a stop from a line, splicing its neighbours back together. */
    removeStop: (lineId, incomingSegmentId, outgoingSegmentId) => {
      const prevConnect = get().connect
      const prevLine = activeProject(get().workspace)?.lines[lineId]
      const incoming = prevLine?.segments.find(
        (segment) => segment.id === incomingSegmentId,
      )
      const outgoing = prevLine?.segments.find(
        (segment) => segment.id === outgoingSegmentId,
      )
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        removeChainStop(
          line,
          incomingSegmentId,
          outgoingSegmentId,
          project.nodes,
        )
        project.updatedAt = new Date().toISOString()
      })
      const touched = incoming ?? outgoing
      const sameGroup =
        !prevConnect?.groupId ||
        (touched?.groupId ?? prevLine?.groups[0]?.id) === prevConnect.groupId
      if (prevConnect && prevConnect.lineId === lineId && sameGroup) {
        let nextAnchor = prevConnect.anchorId
        if (incoming && !outgoing && prevConnect.anchorId === incoming.to) {
          nextAnchor = incoming.from
        } else if (
          !incoming &&
          outgoing &&
          prevConnect.anchorId === outgoing.from
        ) {
          nextAnchor = null
        }
        let nextBridge = prevConnect.bridgeId
        if (nextBridge) {
          if (incoming && outgoing) {
            if (nextBridge === outgoingSegmentId) nextBridge = incoming.id
          } else if (
            nextBridge === incomingSegmentId ||
            nextBridge === outgoingSegmentId
          ) {
            nextBridge = null
          }
        }
        if (
          nextAnchor !== prevConnect.anchorId ||
          nextBridge !== prevConnect.bridgeId
        ) {
          set({
            connect: {
              ...prevConnect,
              anchorId: nextAnchor,
              bridgeId: nextBridge,
            },
          })
        }
      }
      void get().routeStaleSegments()
    },

    /** Move a stop within its own chain, keeping the chain connected. */
    moveStop: (lineId, chainIndex, stopIndex, delta) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        moveChainStop(line, chainIndex, stopIndex, delta, project.nodes)
        project.updatedAt = new Date().toISOString()
      })
      void get().routeStaleSegments()
    },

    setDefaultSegmentMode: (mode) => set({ defaultSegmentMode: mode }),

    setRailOverlay: (visible) => {
      set({ railOverlay: visible })
      void railOverlayStorage.save(visible)
    },

    /**
     * Switching a connection to `road` or `rail` only marks it stale; the
     * geometry is filled in by the background router. Switching back to
     * `straight` drops the routed geometry and its distance right away.
     */
    setSegmentMode: (lineId, segmentId, mode) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        const segment = line?.segments.find((item) => item.id === segmentId)
        if (!project || !segment) return
        applySegmentMode(segment, mode, project.nodes)
        project.updatedAt = new Date().toISOString()
      })
      void get().routeStaleSegments()
    },

    setLineMode: (lineId, mode) => {
      commit((workspace) => {
        const project = activeProject(workspace)
        const line = project?.lines[lineId]
        if (!project || !line) return
        for (const segment of line.segments) {
          applySegmentMode(segment, mode, project.nodes)
        }
        project.updatedAt = new Date().toISOString()
      })
      void get().routeStaleSegments()
    },

    /**
     * Fetches the route of every road or rail connection that has none yet or
     * whose stops moved. Requests are cached, de-duplicated and run a few at a
     * time; segments that fail stay stale so they can be retried.
     */
    routeStaleSegments: (options = {}) => {
      if (get().readOnly) return Promise.resolve()
      const epoch = routingEpoch
      const run = (routingRun ?? Promise.resolve()).then(() =>
        routePending(options.retryFailed ?? false, epoch),
      )
      routingRun = run.finally(() => {
        if (routingRun === run) routingRun = null
      })
      return routingRun
    },

    cancelRouting: () => {
      routingEpoch += 1
      routingAbort?.abort()
    },

    importProject: (imported, mode) => {
      const { workspace } = get()
      const currentId = workspace.activeProjectId
      const current = currentId ? workspace.projects[currentId] : undefined
      const project =
        mode === 'new' || !current
          ? { ...imported, id: createId('prj') }
          : mode === 'merge'
            ? mergeProjects(current, imported)
            : { ...imported, id: current.id }
      set({ playingLineId: null })
      commit((draft) => {
        draft.projects[project.id] = project
        draft.activeProjectId = project.id
      })
      void get().routeStaleSegments()
    },

    createNewProject: (name) => {
      const project = createProject(name)
      set({ playingLineId: null })
      commit((workspace) => {
        workspace.projects[project.id] = project
        workspace.activeProjectId = project.id
      })
    },

    switchProject: (id) => {
      set({ playingLineId: null })
      commit(
        (workspace) => {
          if (workspace.projects[id]) workspace.activeProjectId = id
        },
        { allowReadOnly: true },
      )
    },

    renameProject: (id, name) =>
      commit((workspace) => {
        const project = workspace.projects[id]
        if (!project) return
        project.name = name
        project.updatedAt = new Date().toISOString()
      }),

    duplicateActiveProject: () => {
      const { workspace } = get()
      const active = workspace.activeProjectId
        ? workspace.projects[workspace.activeProjectId]
        : undefined
      if (!active) return
      const copy = duplicateProject(active, `${active.name} (copy)`)
      set({ playingLineId: null })
      commit((draft) => {
        draft.projects[copy.id] = copy
        draft.activeProjectId = copy.id
      })
    },

    deleteProject: (id) => {
      set({ playingLineId: null })
      commit((workspace) => {
        delete workspace.projects[id]
        if (workspace.activeProjectId === id) {
          const remaining = Object.keys(workspace.projects)
          if (remaining.length > 0) {
            workspace.activeProjectId = remaining[0]
          } else {
            const project = createProject('Untitled network')
            workspace.projects[project.id] = project
            workspace.activeProjectId = project.id
          }
        }
      })
    },

    setMapView: (center, zoom) =>
      commit(
        (workspace) => {
          const id = workspace.activeProjectId
          const project = id ? workspace.projects[id] : undefined
          if (!project) return
          project.center = center
          project.zoom = zoom
        },
        { history: false, allowReadOnly: true },
      ),

    updateActiveProject: (recipe) =>
      commit((workspace) => {
        const id = workspace.activeProjectId
        const project = id ? workspace.projects[id] : undefined
        if (!project) return
        recipe(project)
        project.updatedAt = new Date().toISOString()
      }),
  }
})

export function useActiveProject(): Project | undefined {
  return useStore((state) => {
    const id = state.workspace.activeProjectId
    return id ? state.workspace.projects[id] : undefined
  })
}
