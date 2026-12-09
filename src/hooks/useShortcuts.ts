import { useEffect } from 'react'
import { confirmDeleteLine, confirmDeleteNode } from '../lib/confirmDelete'
import { useStore } from '../store/useStore'

export interface Shortcut {
  keys: string
  description: string
}

export const SHORTCUTS: Shortcut[] = [
  { keys: 'S', description: 'Place a stop' },
  { keys: 'W', description: 'Place a waypoint' },
  { keys: '1 / 2 / 3', description: 'Stops, Lines, Data tab' },
  { keys: 'Enter', description: 'Finish editing stop or route' },
  { keys: 'Del / Backspace', description: 'Delete selected stop or route' },
  { keys: 'Ctrl+Z', description: 'Undo' },
  { keys: 'Ctrl+Shift+Z', description: 'Redo' },
  { keys: 'L', description: 'Show or hide the legend' },
  { keys: 'Esc', description: 'Cancel placing, connecting or selecting' },
  { keys: '?', description: 'This list' },
]

/** True while the user is typing, so letter shortcuts stay out of the way. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
  )
}

interface Options {
  toggleLegend: () => void
  toggleHelp: () => void
}

export function useShortcuts({ toggleLegend, toggleHelp }: Options) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const store = useStore.getState()
      if (event.key === 'Escape') {
        store.clearFocus()
        return
      }
      if (isTyping(event.target)) return

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        if (store.readOnly) return
        event.preventDefault()
        if (event.shiftKey) store.redo()
        else store.undo()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        if (store.readOnly) return
        event.preventDefault()
        store.redo()
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return

      if (event.key === 'Enter') {
        if (
          event.target instanceof HTMLElement &&
          ['BUTTON', 'A'].includes(event.target.tagName)
        ) {
          return
        }
        if (store.connect) {
          event.preventDefault()
          store.stopConnecting()
          return
        }
        if (store.editingNodeId) {
          event.preventDefault()
          store.setEditingNode(null)
          return
        }
        if (store.namingNodeId) {
          event.preventDefault()
          store.setNamingNode(null)
          return
        }
        return
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (store.readOnly) return
        const projectId = store.workspace.activeProjectId
        const project = projectId ? store.workspace.projects[projectId] : undefined
        if (!project) return

        const activeNodeId = store.editingNodeId ?? store.namingNodeId
        if (activeNodeId) {
          const node = project.nodes[activeNodeId]
          if (node) {
            event.preventDefault()
            if (confirmDeleteNode(node, project)) {
              store.deleteNode(node.id)
              if (store.namingNodeId === node.id) store.setNamingNode(null)
            }
          }
          return
        }

        if (store.connect) {
          const line = project.lines[store.connect.lineId]
          if (line) {
            event.preventDefault()
            if (confirmDeleteLine(line)) store.deleteLine(line.id)
          }
          return
        }

        if (store.placementKind && store.selectedNodeId) {
          const node = project.nodes[store.selectedNodeId]
          if (node) {
            event.preventDefault()
            if (confirmDeleteNode(node, project)) store.deleteNode(node.id)
          }
          return
        }

        if (store.activeTab === 'lines') {
          const targetLineId = store.selectedLineId ?? store.expandedLineId
          if (targetLineId) {
            const line = project.lines[targetLineId]
            if (line) {
              event.preventDefault()
              if (confirmDeleteLine(line)) store.deleteLine(line.id)
            }
          }
          return
        }

        if (store.activeTab === 'stops') {
          const targetNodeId = store.selectedNodeId ?? store.expandedNodeId
          if (targetNodeId) {
            const node = project.nodes[targetNodeId]
            if (node) {
              event.preventDefault()
              if (confirmDeleteNode(node, project)) store.deleteNode(node.id)
            }
          }
        }
        return
      }

      switch (event.key.toLowerCase()) {
        case 's':
          if (!store.readOnly) {
            store.setPlacementKind(store.placementKind === 'stop' ? null : 'stop')
          }
          break
        case 'w':
          if (!store.readOnly) {
            store.setPlacementKind(
              store.placementKind === 'waypoint' ? null : 'waypoint',
            )
          }
          break
        case '1':
          store.setActiveTab('stops')
          break
        case '2':
          store.setActiveTab('lines')
          break
        case '3':
          store.setActiveTab('data')
          break
        case 'l':
          toggleLegend()
          break
        case '?':
          toggleHelp()
          break
        default:
          break
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleLegend, toggleHelp])
}
