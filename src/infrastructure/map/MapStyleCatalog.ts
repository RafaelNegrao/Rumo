import { StyleSpecification } from 'maplibre-gl';
import { MapStyleMode } from '../../core/events/AppEvents';

export interface MapStyleDefinition {
  id: MapStyleMode;
  label: string;
  style: string | StyleSpecification;
  pitch: number;
  bearing: number;
}

function buildSatelliteHybridStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {
      'esri-imagery': {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 19,
      },
      'esri-roads': {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 19,
      },
      'esri-places': {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 19,
      },
    },
    layers: [
      {
        id: 'satellite-imagery-layer',
        type: 'raster',
        source: 'esri-imagery',
        minzoom: 0,
        maxzoom: 22,
      },
      {
        id: 'satellite-roads-layer',
        type: 'raster',
        source: 'esri-roads',
        minzoom: 0,
        maxzoom: 22,
        paint: { 'raster-opacity': 0.85 },
      },
      {
        id: 'satellite-places-layer',
        type: 'raster',
        source: 'esri-places',
        minzoom: 0,
        maxzoom: 22,
      },
    ],
  };
}

export class MapStyleCatalog {
  public static getAll(): ReadonlyArray<MapStyleDefinition> {
    return [
      {
        id: 'streets',
        label: 'Padrão',
        style: 'https://tiles.openfreemap.org/styles/bright',
        pitch: 0,
        bearing: 0,
      },
      {
        id: 'satellite',
        label: 'Satélite',
        style: buildSatelliteHybridStyle(),
        pitch: 0,
        bearing: 0,
      },
      {
        id: 'gps-3d',
        label: 'GPS 3D',
        style: buildSatelliteHybridStyle(),
        pitch: 54,
        bearing: -12,
      },
      {
        id: 'dark',
        label: 'Noturno',
        style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
        pitch: 0,
        bearing: 0,
      },
    ];
  }

  public static getById(mode: MapStyleMode): MapStyleDefinition {
    return (
      MapStyleCatalog.getAll().find((item) => item.id === mode) ??
      MapStyleCatalog.getAll()[0]
    );
  }
}
