import maplibregl, { GeoJSONSource, LngLatBounds, Marker } from 'maplibre-gl';
import {
  AppEvents,
  MapLayerOptions,
  MapStyleMode,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { Coordinate } from '../domain/models/Coordinate';
import { RoutePlan } from '../domain/models/RoutePlan';
import { Waypoint } from '../domain/models/Waypoint';
import { MapStyleCatalog } from '../infrastructure/map/MapStyleCatalog';

const DEFAULT_CENTER: [number, number] = [-46.6333, -23.5505];
const DEFAULT_ZOOM = 11;
const SINGLE_PIN_ZOOM = 17;
const ROUTE_SOURCE_ID = 'truck-route-source';
const ROUTE_CASING_LAYER_ID = 'truck-route-casing';
const ROUTE_LINE_LAYER_ID = 'truck-route-line';
const ROUTE_FLOW_LAYER_ID = 'truck-route-flow';
const ROUTE_ARROWS_LAYER_ID = 'truck-route-arrows';
const ROUTE_ARROW_IMAGE_ID = 'route-flow-arrow';
const TRAFFIC_LIGHTS_SOURCE_ID = 'truck-traffic-lights-source';
const TRAFFIC_LIGHTS_LAYER_ID = 'truck-traffic-lights-layer';
const TRAFFIC_LIGHT_IMAGE_ID = 'route-traffic-light-icon';

const TRAFFIC_LINE_COLOR_EXPRESSION: maplibregl.ExpressionSpecification = [
  'match',
  ['get', 'traffic'],
  'heavy',
  '#ef4444',
  'moderate',
  '#f59e0b',
  '#2563eb',
];

const FLOW_DASH_FRAMES: ReadonlyArray<number[]> = [
  [0, 4, 3],
  [0.5, 4, 2.5],
  [1, 4, 2],
  [1.5, 4, 1.5],
  [2, 4, 1],
  [2.5, 4, 0.5],
  [3, 4, 0],
  [0, 0.5, 3, 3.5],
  [0, 1, 3, 3],
  [0, 1.5, 3, 2.5],
  [0, 2, 3, 2],
  [0, 2.5, 3, 1.5],
  [0, 3, 3, 1],
  [0, 3.5, 3, 0.5],
];

export class MapView {
  private readonly map: maplibregl.Map;
  private defaultCenter: [number, number] = DEFAULT_CENTER;
  private currentStyleMode: MapStyleMode = 'streets';
  private markers: Marker[] = [];
  private alertMarkers: Marker[] = [];
  private currentWaypoints: ReadonlyArray<Waypoint> = [];
  private isStyleLoaded = false;
  private suppressNextSinglePinFly = false;
  private hasUserInteracted = false;
  private pendingRoute: RoutePlan | null = null;
  private currentRoute: RoutePlan | null = null;
  private layers: MapLayerOptions = {
    showFlow: true,
    showTraffic: true,
    showTrafficLights: true,
    showAlerts: true,
    showSchedule: true,
  };
  private flowAnimationId: number | null = null;
  private flowStep = 0;
  private lastFlowTimestamp = 0;

  constructor(
    containerId: string,
    private readonly eventBus: EventBus<AppEvents>
  ) {
    this.map = this.createMap(containerId);
    this.registerMapEvents();
    this.registerBusListeners();
  }

  public resize(): void {
    this.map.resize();
    if (this.hasUserInteracted) return;

    if (this.currentRoute) {
      this.fitRouteBounds(this.currentRoute, 0);
    } else if (this.currentWaypoints.length === 1) {
      this.map.jumpTo({
        center: this.currentWaypoints[0].coordinate.toLngLat(),
        zoom: SINGLE_PIN_ZOOM,
      });
    } else if (this.currentWaypoints.length > 1) {
      this.fitBoundsToCoordinates(
        this.currentWaypoints.map((wp) => wp.coordinate.toLngLat()),
        0
      );
    }
  }

  private createMap(containerId: string): maplibregl.Map {
    return new maplibregl.Map({
      container: containerId,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      attributionControl: false,
      style: 'https://tiles.openfreemap.org/styles/bright',
    });
  }

  private registerMapEvents(): void {
    this.map.addControl(
      new maplibregl.NavigationControl({ showCompass: true }),
      'bottom-right'
    );

    this.map.on('style.load', () => {
      this.isStyleLoaded = true;
      this.initializeRouteLayers();
      const routeToRestore = this.pendingRoute ?? this.currentRoute;
      this.pendingRoute = null;
      if (routeToRestore) {
        this.renderRoute(routeToRestore, false);
      }
    });

    this.map.on('dragstart', (event) => {
      if (event.originalEvent) {
        this.hasUserInteracted = true;
      }
    });

    this.map.on('zoomstart', (event) => {
      if (event.originalEvent) {
        this.hasUserInteracted = true;
      }
    });

    this.map.on('zoom', () => {
      this.syncZoomLabelVisibility();
    });

    this.map.on('zoomend', () => {
      this.syncZoomLabelVisibility();
    });

    this.syncZoomLabelVisibility();

    this.map.on('click', (event) => {
      const coordinate = new Coordinate(event.lngLat.lat, event.lngLat.lng);
      this.suppressNextSinglePinFly = true;
      this.eventBus.emit('map:clicked', { coordinate });
    });
  }

  private registerBusListeners(): void {
    this.eventBus.on('waypoints:changed', ({ waypoints }) => {
      this.currentWaypoints = waypoints;
      this.renderMarkers(waypoints);
      const shouldFly = !this.suppressNextSinglePinFly;
      this.suppressNextSinglePinFly = false;
      if (shouldFly) {
        this.hasUserInteracted = false;
      }
      if (waypoints.length === 1 && shouldFly) {
        this.map.resize();
        this.map.flyTo({
          center: waypoints[0].coordinate.toLngLat(),
          zoom: SINGLE_PIN_ZOOM,
          duration: 450,
        });
      } else if (waypoints.length > 1 && shouldFly) {
        this.map.resize();
        this.fitBoundsToCoordinates(
          waypoints.map((wp) => wp.coordinate.toLngLat())
        );
      }
    });

    this.eventBus.on('route:calculated', ({ routePlan }) => {
      this.renderRoute(routePlan);
    });

    this.eventBus.on('route:cleared', () => {
      this.clearRouteLine();
    });

    this.eventBus.on('map:layers-changed', ({ layers }) => {
      this.layers = layers;
      this.applyLayerOptions();
    });

    this.eventBus.on('map:style-changed', ({ style }) => {
      this.applyMapStyle(style);
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      const nextCenter = settings.defaultMapCenter.toLngLat();
      const changed =
        Math.abs(nextCenter[0] - this.defaultCenter[0]) > 1e-5 ||
        Math.abs(nextCenter[1] - this.defaultCenter[1]) > 1e-5;
      this.defaultCenter = nextCenter;
      if (
        changed &&
        !this.currentRoute &&
        this.currentWaypoints.length === 0
      ) {
        this.map.jumpTo({ center: this.defaultCenter, zoom: DEFAULT_ZOOM });
      }
    });
  }

  private initializeRouteLayers(): void {
    this.map.addSource(ROUTE_SOURCE_ID, {
      type: 'geojson',
      data: this.createEmptyFeatureCollection(),
    });

    this.map.addLayer({
      id: ROUTE_CASING_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#0f172a', 'line-width': 9, 'line-opacity': 0.5 },
    });

    this.map.addLayer({
      id: ROUTE_LINE_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': TRAFFIC_LINE_COLOR_EXPRESSION,
        'line-width': 5.5,
        'line-opacity': 0.95,
      },
    });

    this.map.addLayer({
      id: ROUTE_FLOW_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': 'rgba(255, 255, 255, 0.82)',
        'line-width': 2.5,
        'line-dasharray': [0, 4, 3],
      },
    });

    this.registerRouteArrowImage();
    this.map.addLayer({
      id: ROUTE_ARROWS_LAYER_ID,
      type: 'symbol',
      source: ROUTE_SOURCE_ID,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 75,
        'icon-image': ROUTE_ARROW_IMAGE_ID,
        'icon-size': 0.85,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });

    this.registerTrafficLightImage();
    this.map.addSource(TRAFFIC_LIGHTS_SOURCE_ID, {
      type: 'geojson',
      data: this.createEmptyFeatureCollection(),
    });
    this.map.addLayer({
      id: TRAFFIC_LIGHTS_LAYER_ID,
      type: 'symbol',
      source: TRAFFIC_LIGHTS_SOURCE_ID,
      layout: {
        'icon-image': TRAFFIC_LIGHT_IMAGE_ID,
        'icon-size': 0.85,
        'icon-allow-overlap': false,
        'icon-padding': 4,
      },
    });

    this.applyLayerOptions();
  }

  private registerTrafficLightImage(): void {
    if (this.map.hasImage(TRAFFIC_LIGHT_IMAGE_ID)) return;

    const width = 22;
    const height = 34;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0f172a';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(3, 2, width - 6, height - 4, 7);
    ctx.fill();
    ctx.stroke();

    const lights: Array<{ y: number; color: string }> = [
      { y: 9, color: '#ef4444' },
      { y: 17, color: '#f59e0b' },
      { y: 25, color: '#22c55e' },
    ];
    for (const light of lights) {
      ctx.fillStyle = light.color;
      ctx.beginPath();
      ctx.arc(width / 2, light.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    this.map.addImage(TRAFFIC_LIGHT_IMAGE_ID, {
      width,
      height,
      data: new Uint8Array(imageData.data.buffer),
    });
  }

  private applyLayerOptions(): void {
    if (this.currentRoute) {
      this.renderAlertMarkers(this.currentRoute);
    }

    if (!this.isStyleLoaded) return;

    const flowVisibility = this.layers.showFlow ? 'visible' : 'none';
    if (this.map.getLayer(ROUTE_FLOW_LAYER_ID)) {
      this.map.setLayoutProperty(ROUTE_FLOW_LAYER_ID, 'visibility', flowVisibility);
    }
    if (this.map.getLayer(ROUTE_ARROWS_LAYER_ID)) {
      this.map.setLayoutProperty(ROUTE_ARROWS_LAYER_ID, 'visibility', flowVisibility);
    }

    if (this.layers.showFlow && this.currentRoute) {
      this.startFlowAnimation();
    } else {
      this.stopFlowAnimation();
    }

    if (this.map.getLayer(ROUTE_LINE_LAYER_ID)) {
      this.map.setPaintProperty(
        ROUTE_LINE_LAYER_ID,
        'line-color',
        this.layers.showTraffic ? TRAFFIC_LINE_COLOR_EXPRESSION : '#2563eb'
      );
    }

    if (this.map.getLayer(TRAFFIC_LIGHTS_LAYER_ID)) {
      this.map.setLayoutProperty(
        TRAFFIC_LIGHTS_LAYER_ID,
        'visibility',
        this.layers.showTrafficLights ? 'visible' : 'none'
      );
    }
  }

  private registerRouteArrowImage(): void {
    if (this.map.hasImage(ROUTE_ARROW_IMAGE_ID)) return;

    const size = 20;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(6, 4);
    ctx.lineTo(14, 10);
    ctx.lineTo(6, 16);
    ctx.stroke();

    const imageData = ctx.getImageData(0, 0, size, size);
    this.map.addImage(ROUTE_ARROW_IMAGE_ID, {
      width: size,
      height: size,
      data: new Uint8Array(imageData.data.buffer),
    });
  }

  private startFlowAnimation(): void {
    if (this.flowAnimationId !== null) return;

    const tick = (timestamp: number): void => {
      if (timestamp - this.lastFlowTimestamp >= 75) {
        this.lastFlowTimestamp = timestamp;
        this.flowStep = (this.flowStep + 1) % FLOW_DASH_FRAMES.length;
        if (this.isStyleLoaded && this.map.getLayer(ROUTE_FLOW_LAYER_ID)) {
          this.map.setPaintProperty(
            ROUTE_FLOW_LAYER_ID,
            'line-dasharray',
            FLOW_DASH_FRAMES[this.flowStep]
          );
        }
      }
      this.flowAnimationId = window.requestAnimationFrame(tick);
    };

    this.flowAnimationId = window.requestAnimationFrame(tick);
  }

  private stopFlowAnimation(): void {
    if (this.flowAnimationId !== null) {
      window.cancelAnimationFrame(this.flowAnimationId);
      this.flowAnimationId = null;
    }
  }

  private renderMarkers(waypoints: ReadonlyArray<Waypoint>): void {
    this.markers.forEach((marker) => marker.remove());
    this.markers = waypoints.map((waypoint, index) => {
      const element = this.createMarkerElement(waypoint, index);
      const isDraggablePin = waypoint.id === 'store-preview';
      const isMapToMatrixStore =
        waypoint.role === 'stop' && waypoint.id !== 'store-preview';

      if (isDraggablePin) {
        element.classList.add('is-draggable-pin');
        element.title = 'Arraste para ajustar o endereço exato';
      } else if (isMapToMatrixStore) {
        element.classList.add('is-map-store-draggable');
        element.title = `${waypoint.label} — Arraste para um motorista na tabela/cards`;
        this.bindMapStoreDragToMatrix(element, waypoint);
      }

      const marker = new maplibregl.Marker({
        element,
        draggable: isDraggablePin,
      })
        .setLngLat(waypoint.coordinate.toLngLat())
        .setPopup(
          new maplibregl.Popup({ offset: 20, maxWidth: '260px' }).setHTML(
            this.buildPopupHtml(waypoint)
          )
        )
        .addTo(this.map);

      if (isDraggablePin) {
        marker.on('dragstart', () => {
          element.classList.add('is-pin-dragging');
        });
        marker.on('dragend', () => {
          element.classList.remove('is-pin-dragging');
          const lngLat = marker.getLngLat();
          this.suppressNextSinglePinFly = true;
          this.eventBus.emit('map:clicked', {
            coordinate: new Coordinate(lngLat.lat, lngLat.lng),
          });
        });
      }

      return marker;
    });

    this.syncZoomLabelVisibility();
  }

  private syncZoomLabelVisibility(): void {
    const container = this.map.getContainer();
    const shouldShow = this.map.getZoom() >= 11.2;
    container.classList.toggle('is-zoom-labels-visible', shouldShow);
  }

  private bindMapStoreDragToMatrix(
    element: HTMLDivElement,
    waypoint: Waypoint
  ): void {
    const storeId = waypoint.id.split('::')[0];
    let suppressClick = false;

    element.addEventListener(
      'click',
      (event) => {
        if (!suppressClick) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true
    );

    element.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
    });

    element.addEventListener('pointerdown', (downEvent) => {
      if (downEvent.button !== 0) return;
      downEvent.stopPropagation();
      downEvent.preventDefault();
      this.map.dragPan.disable();

      const startX = downEvent.clientX;
      const startY = downEvent.clientY;
      let isDragging = false;
      let ghostEl: HTMLDivElement | null = null;
      let activeDropCellEl: HTMLElement | null = null;

      const clearHighlight = (): void => {
        if (activeDropCellEl) {
          activeDropCellEl.classList.remove('is-map-drop-cell');
          activeDropCellEl = null;
        }
      };

      const findDropTarget = (
        x: number,
        y: number
      ): {
        highlightEl: HTMLElement;
        rowId: string;
        insertIndex: number;
      } | null => {
        const els = document.elementsFromPoint(x, y);
        const rowBlock = els.find((el): el is HTMLElement =>
          el instanceof HTMLElement && Boolean(el.dataset.rowBlock)
        );
        if (!rowBlock || !rowBlock.dataset.rowBlock) return null;

        const rowId = rowBlock.dataset.rowBlock;
        const chipEl = els.find((el): el is HTMLElement =>
          el instanceof HTMLElement &&
          el.classList.contains('store-chip') &&
          el.dataset.chipRow === rowId
        );

        if (chipEl && chipEl.dataset.chipIndex !== undefined) {
          const rect = chipEl.getBoundingClientRect();
          const idx = Number(chipEl.dataset.chipIndex);
          const after = x > rect.left + rect.width / 2 ? 1 : 0;
          return { highlightEl: chipEl, rowId, insertIndex: idx + after };
        }

        const existingChips = rowBlock.querySelectorAll('.store-chip').length;
        const emptyCellEl = els.find((el): el is HTMLElement =>
          el instanceof HTMLElement &&
          (el.classList.contains('add-chip-btn') ||
            el.classList.contains('matrix-empty-cell'))
        );
        const addBtnEl = rowBlock.querySelector<HTMLElement>('.add-chip-btn');
        const highlightEl = emptyCellEl ?? addBtnEl ?? rowBlock;
        return { highlightEl, rowId, insertIndex: existingChips };
      };

      const onPointerMove = (moveEvent: PointerEvent): void => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        if (!isDragging) {
          if (Math.hypot(dx, dy) < 6) return;
          isDragging = true;
          suppressClick = true;
          document.body.classList.add('is-dragging-from-map');

          ghostEl = document.createElement('div');
          ghostEl.className = 'map-store-drag-ghost';
          ghostEl.innerHTML = `
            <span class="map-store-drag-dot"></span>
            <span>${this.escapeHtml(waypoint.label)}</span>
          `;
          document.body.appendChild(ghostEl);
        }

        if (ghostEl) {
          ghostEl.style.transform = `translate3d(${moveEvent.clientX + 12}px, ${moveEvent.clientY - 16}px, 0)`;
        }

        const target = findDropTarget(moveEvent.clientX, moveEvent.clientY);
        if (target?.highlightEl !== activeDropCellEl) {
          clearHighlight();
          if (target) {
            activeDropCellEl = target.highlightEl;
            activeDropCellEl.classList.add('is-map-drop-cell');
          }
        }
      };

      const cleanup = (): void => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        this.map.dragPan.enable();
        document.body.classList.remove('is-dragging-from-map');
        ghostEl?.remove();
        ghostEl = null;
        clearHighlight();
        if (suppressClick) {
          window.setTimeout(() => {
            suppressClick = false;
          }, 80);
        }
      };

      const onPointerUp = (upEvent: PointerEvent): void => {
        const wasDragging = isDragging;
        const dropTarget = wasDragging
          ? findDropTarget(upEvent.clientX, upEvent.clientY)
          : null;
        cleanup();

        if (dropTarget) {
          this.eventBus.emit('matrix:store-insert-requested', {
            rowId: dropTarget.rowId,
            storeId,
            index: dropTarget.insertIndex,
            weightKg: null,
          });
        }
      };

      const onPointerCancel = (): void => {
        cleanup();
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    });
  }

  private buildPopupHtml(waypoint: Waypoint): string {
    const openTime = waypoint.formatReceivingTime();
    const addressLine = waypoint.address
      ? `<p class="map-popup-address">${this.escapeHtml(waypoint.address)}</p>`
      : '';
    const timeLine = openTime
      ? `<span class="map-popup-time">Abre às ${this.escapeHtml(openTime)}</span>`
      : '';

    return `
      <div class="map-popup-card">
        <strong class="map-popup-title">${this.escapeHtml(waypoint.label)}</strong>
        ${addressLine}
        ${timeLine}
      </div>
    `;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private createMarkerElement(waypoint: Waypoint, index: number): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'map-marker';
    if (waypoint.role === 'origin') el.classList.add('map-marker-origin');
    else if (waypoint.role === 'destination') el.classList.add('map-marker-destination');

    const dot = document.createElement('span');
    dot.className = 'map-marker-dot-text';
    dot.textContent = waypoint.markerText ?? String(index + 1);
    el.appendChild(dot);

    if (waypoint.role === 'stop' && waypoint.id !== 'store-preview') {
      const tag = document.createElement('span');
      tag.className = 'map-marker-name-tag';
      tag.textContent = waypoint.label;
      el.appendChild(tag);
    }

    return el;
  }

  private applyMapStyle(mode: MapStyleMode): void {
    if (mode === this.currentStyleMode) return;
    const prevDef = MapStyleCatalog.getById(this.currentStyleMode);
    const nextDef = MapStyleCatalog.getById(mode);
    this.currentStyleMode = mode;

    const sameBaseStyle =
      typeof prevDef.style === 'string'
        ? prevDef.style === nextDef.style
        : typeof nextDef.style !== 'string';

    if (!sameBaseStyle) {
      this.isStyleLoaded = false;
      this.map.setStyle(nextDef.style);
    }

    this.map.easeTo({
      pitch: nextDef.pitch,
      bearing: nextDef.bearing,
      duration: 420,
    });
  }

  private renderRoute(routePlan: RoutePlan, fitCamera = true): void {
    if (!this.isStyleLoaded) {
      this.pendingRoute = routePlan;
      return;
    }

    const source = this.map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
    if (!source) return;

    const features: GeoJSON.Feature[] =
      routePlan.trafficSegments.length > 0
        ? routePlan.trafficSegments.map((seg) => ({
          type: 'Feature',
          properties: { traffic: seg.level },
          geometry: {
            type: 'LineString',
            coordinates: seg.coordinates.map((c) => c.toLngLat()),
          },
        }))
        : [
          {
            type: 'Feature',
            properties: { traffic: 'free' },
            geometry: {
              type: 'LineString',
              coordinates: routePlan.geometry.map((c) => c.toLngLat()),
            },
          },
        ];

    this.currentRoute = routePlan;
    this.hasUserInteracted = false;
    source.setData({ type: 'FeatureCollection', features });

    const lightsSource = this.map.getSource(TRAFFIC_LIGHTS_SOURCE_ID) as GeoJSONSource | undefined;
    lightsSource?.setData({
      type: 'FeatureCollection',
      features: routePlan.trafficLightLocations.map((coord) => ({
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Point',
          coordinates: coord.toLngLat(),
        },
      })),
    });

    this.applyLayerOptions();
    if (fitCamera) {
      this.map.resize();
      this.fitRouteBounds(routePlan, 450);
    }
  }

  private fitRouteBounds(routePlan: RoutePlan, duration = 450): void {
    const coords: Array<[number, number]> = [
      ...routePlan.geometry.map((c) => c.toLngLat()),
      ...routePlan.orderedWaypoints.map((wp) => wp.coordinate.toLngLat()),
    ];
    this.fitBoundsToCoordinates(coords, duration);
  }

  private renderAlertMarkers(routePlan: RoutePlan): void {
    this.alertMarkers.forEach((marker) => marker.remove());
    if (!this.layers.showAlerts) {
      this.alertMarkers = [];
      return;
    }

    this.alertMarkers = routePlan.alerts
      .filter((alert) => Boolean(alert.coordinate))
      .map((alert) => {
        const el = document.createElement('div');
        el.className = `alert-map-pin alert-pin-${alert.severity}`;
        el.textContent = '!';
        return new maplibregl.Marker({ element: el })
          .setLngLat(alert.coordinate!.toLngLat())
          .setPopup(new maplibregl.Popup({ offset: 18 }).setText(alert.title))
          .addTo(this.map);
      });
  }

  private clearRouteLine(): void {
    this.currentRoute = null;
    this.stopFlowAnimation();
    this.alertMarkers.forEach((marker) => marker.remove());
    this.alertMarkers = [];
    if (!this.isStyleLoaded) return;
    const source = this.map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(this.createEmptyFeatureCollection());
    const lightsSource = this.map.getSource(TRAFFIC_LIGHTS_SOURCE_ID) as GeoJSONSource | undefined;
    lightsSource?.setData(this.createEmptyFeatureCollection());
  }

  private fitBoundsToCoordinates(
    coordinates: Array<[number, number]>,
    duration = 450
  ): void {
    if (coordinates.length === 0) return;

    const bounds = coordinates.reduce(
      (acc, coord) => acc.extend(coord),
      new LngLatBounds(coordinates[0], coordinates[0])
    );

    this.map.fitBounds(bounds, {
      padding: { top: 44, bottom: 44, left: 48, right: 54 },
      maxZoom: 14,
      duration,
    });
  }

  private createEmptyFeatureCollection(): GeoJSON.FeatureCollection {
    return { type: 'FeatureCollection', features: [] };
  }
}
