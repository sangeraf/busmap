import { MapContainer, TileLayer, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { useStore } from '../store/useStore'
import type { LatLng, Project } from '../types'
import { NodesLayer } from './NodesLayer'
import { LinesLayer } from './LinesLayer'
import { RoutePlayer } from './RoutePlayer'

interface Props {
  project: Project
  onViewChange: (center: LatLng, zoom: number) => void
}

function MapEvents({
  project,
  onViewChange,
}: {
  project: Project
  onViewChange: Props['onViewChange']
}) {
  const placementKind = useStore((s) => s.placementKind)
  const connecting = useStore((s) => s.connect !== null)
  const playingLineId = useStore((s) => s.playingLineId)
  const playing = playingLineId !== null && Boolean(project.lines[playingLineId])
  const addNode = useStore((s) => s.addNode)
  const connectAt = useStore((s) => s.connectAt)
  const clearFocus = useStore((s) => s.clearFocus)

  useMapEvents({
    moveend(event) {
      if (playing) return
      const map = event.target
      const center = map.getCenter()
      onViewChange([center.lat, center.lng], map.getZoom())
    },
    click(event) {
      if (playing) return
      if (connecting) {
        // Clicking past the stops threads a fresh waypoint into the branch.
        connectAt(event.latlng.lat, event.latlng.lng)
        return
      }
      if (!placementKind) {
        // An idle click on the map drops what is selected, as Escape does.
        clearFocus()
        return
      }
      // Placement stays armed so a row of stops can be clicked out in one go.
      addNode(placementKind, event.latlng.lat, event.latlng.lng)
    },
  })
  return null
}

export function MapView({ project, onViewChange }: Props) {
  const placementKind = useStore((s) => s.placementKind)
  const connect = useStore((s) => s.connect)
  const railOverlay = useStore((s) => s.railOverlay)

  return (
    <MapContainer
      center={project.center}
      zoom={project.zoom}
      className={`h-full w-full ${
        placementKind || connect ? 'cursor-crosshair' : ''
      }`}
      scrollWheelZoom
      preferCanvas
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        maxZoom={19}
      />
      {railOverlay && (
        <TileLayer
          attribution='Rail tracks &copy; <a href="https://www.openrailwaymap.org/">OpenRailwayMap</a>'
          url="https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png"
          maxZoom={19}
          opacity={0.85}
        />
      )}
      <MapEvents project={project} onViewChange={onViewChange} />
      <LinesLayer project={project} />
      <NodesLayer project={project} />
      <RoutePlayer project={project} />
    </MapContainer>
  )
}
