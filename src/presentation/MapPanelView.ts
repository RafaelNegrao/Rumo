import {
  AppEvents,
  MapLayerOptions,
  MapStyleMode,
  RouteScheduleOverlay,
  StoreMapDetails,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { RoutePlan } from '../domain/models/RoutePlan';
import { MapStyleCatalog } from '../infrastructure/map/MapStyleCatalog';
import { PanelResizer } from './components/PanelResizer';
import { MapView } from './MapView';

const LAYERS_STORAGE_KEY = 'rumo:map-layers';
const MAP_STYLE_STORAGE_KEY = 'rumo:map-style';

const DEFAULT_LAYERS: MapLayerOptions = {
  showFlow: true,
  showTraffic: true,
  showTrafficLights: true,
  showAlerts: true,
  showSchedule: true,
};

export class MapPanelView {
  private readonly panel: HTMLElement;
  private readonly resizerHandle: HTMLElement;
  private readonly resizer: PanelResizer;
  private readonly headerTitle: HTMLElement;
  private readonly headerSubtitle: HTMLElement;
  private readonly feedbackSlot: HTMLElement;
  private readonly summarySlot: HTMLElement;
  private readonly layersSlot: HTMLElement;
  private readonly storeDetailsSlot: HTMLElement;
  private readonly optimizeBtn: HTMLButtonElement;
  private readonly mapView: MapView;
  private layers: MapLayerOptions;
  private mapStyle: MapStyleMode;
  private isLayersMenuOpen = false;
  private lastRoutePlan: RoutePlan | null = null;
  private lastSchedule: RouteScheduleOverlay | null = null;
  private readonly headerResizeObserver: ResizeObserver;
  private readonly headerMutationObserver: MutationObserver;
  private readonly viewportResizeObserver: ResizeObserver;

  constructor(
    panelId: string,
    mapContainerId: string,
    private readonly eventBus: EventBus<AppEvents>
  ) {
    this.panel = this.requireElement(panelId);
    this.resizerHandle = this.requireElement('map-resizer');
    this.headerTitle = this.requireElement('map-driver-title');
    this.headerSubtitle = this.requireElement('map-driver-subtitle');
    this.feedbackSlot = this.requireElement('map-feedback-slot');
    this.summarySlot = this.requireElement('map-summary-slot');
    this.layersSlot = this.requireElement('map-layers-control');
    this.storeDetailsSlot = this.requireElement('map-store-details-slot');
    this.optimizeBtn = this.requireElement('map-optimize-btn') as HTMLButtonElement;
    const appShell = this.panel.closest<HTMLElement>('.app-shell');
    const workspace = appShell?.querySelector<HTMLElement>('.workspace');
    if (!appShell || !workspace) {
      throw new Error('App shell or workspace not found');
    }

    let observedHeader: HTMLElement | null = null;
    const updateHeaderOffset = (): void => {
      const header = workspace.querySelector<HTMLElement>(
        '.workspace-view:not(.is-hidden) .workspace-header'
      );
      if (header !== observedHeader) {
        this.headerResizeObserver.disconnect();
        observedHeader = header;
        if (header) this.headerResizeObserver.observe(header);
      }
      if (header) {
        appShell.style.setProperty(
          '--map-panel-top-offset',
          `${header.getBoundingClientRect().height}px`
        );
      } else {
        appShell.style.setProperty('--map-panel-top-offset', '0px');
      }
    };
    this.headerResizeObserver = new ResizeObserver(updateHeaderOffset);
    this.headerMutationObserver = new MutationObserver(updateHeaderOffset);
    this.headerMutationObserver.observe(workspace, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    window.addEventListener('resize', updateHeaderOffset);
    updateHeaderOffset();

    this.layers = this.loadLayers();
    this.mapStyle = this.loadMapStyle();
    this.mapView = new MapView(mapContainerId, eventBus);
    this.viewportResizeObserver = new ResizeObserver(() => {
      if (this.panel.classList.contains('is-open')) {
        this.mapView.resize();
      }
    });
    const viewport = this.panel.querySelector<HTMLElement>('.map-viewport');
    if (viewport) {
      this.viewportResizeObserver.observe(viewport);
    }
    this.resizer = new PanelResizer({
      handle: this.resizerHandle,
      target: this.panel,
      direction: 'left',
      minWidth: 280,
      maxWidth: () => Math.max(280, Math.floor((window.innerWidth - 62) * 0.5)),
      storageKey: 'rumo:map-panel-width',
      onResize: () => this.mapView.resize(),
    });

    this.renderLayersControl();
    this.bindDomEvents();
    this.registerBusListeners();
    this.eventBus.emit('map:layers-changed', { layers: this.layers });
    if (this.mapStyle !== 'streets') {
      this.eventBus.emit('map:style-changed', { style: this.mapStyle });
    }
  }

  private loadMapStyle(): MapStyleMode {
    try {
      const saved = localStorage.getItem(MAP_STYLE_STORAGE_KEY);
      if (
        saved === 'streets' ||
        saved === 'satellite' ||
        saved === 'gps-3d' ||
        saved === 'dark'
      ) {
        return saved;
      }
      return 'streets';
    } catch {
      return 'streets';
    }
  }

  private loadLayers(): MapLayerOptions {
    try {
      const raw = localStorage.getItem(LAYERS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_LAYERS };
      const parsed = JSON.parse(raw) as Partial<MapLayerOptions>;
      return {
        showFlow: parsed.showFlow ?? true,
        showTraffic: parsed.showTraffic ?? true,
        showTrafficLights: parsed.showTrafficLights ?? true,
        showAlerts: parsed.showAlerts ?? true,
        showSchedule: parsed.showSchedule ?? true,
      };
    } catch {
      return { ...DEFAULT_LAYERS };
    }
  }

  private renderLayersControl(): void {
    this.layersSlot.innerHTML = `
      <button
        type="button"
        id="map-layers-toggle"
        class="map-layers-btn ${this.isLayersMenuOpen ? 'is-open' : ''}"
        title="Camadas do mapa"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
          <polyline points="2 17 12 22 22 17"></polyline>
          <polyline points="2 12 12 17 22 12"></polyline>
        </svg>
        <span>Camadas</span>
      </button>

      ${
        this.isLayersMenuOpen
          ? `<div class="map-layers-popover">
              <div class="map-style-section">
                <span class="map-layers-section-label">Tipo de mapa</span>
                <div class="map-style-grid">
                  ${MapStyleCatalog.getAll()
                    .map(
                      (mode) => `
                    <button
                      type="button"
                      class="map-style-btn ${this.mapStyle === mode.id ? 'is-active' : ''}"
                      data-map-style="${mode.id}"
                    >
                      ${mode.label}
                    </button>`
                    )
                    .join('')}
                </div>
              </div>
              <div class="map-layers-divider"></div>
              ${this.renderLayerSwitch('showFlow', 'Fluxo da rota', this.layers.showFlow)}
              ${this.renderLayerSwitch('showTraffic', 'Trânsito', this.layers.showTraffic)}
              ${this.renderLayerSwitch('showTrafficLights', 'Faróis', this.layers.showTrafficLights)}
              ${this.renderLayerSwitch('showAlerts', 'Problemas', this.layers.showAlerts)}
              ${this.renderLayerSwitch('showSchedule', 'Entregas e horários', this.layers.showSchedule)}
            </div>`
          : ''
      }
    `;

    document.getElementById('map-layers-toggle')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.isLayersMenuOpen = !this.isLayersMenuOpen;
      this.renderLayersControl();
    });

    this.layersSlot
      .querySelectorAll<HTMLButtonElement>('[data-map-style]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const style = button.dataset.mapStyle as MapStyleMode | undefined;
          if (!style || style === this.mapStyle) return;
          this.mapStyle = style;
          try {
            localStorage.setItem(MAP_STYLE_STORAGE_KEY, style);
          } catch {
            // Ignore storage errors
          }
          this.eventBus.emit('map:style-changed', { style });
          this.renderLayersControl();
        });
      });

    this.layersSlot
      .querySelectorAll<HTMLInputElement>('[data-layer-key]')
      .forEach((input) => {
        input.addEventListener('change', () => {
          const key = input.dataset.layerKey as keyof MapLayerOptions | undefined;
          if (!key) return;
          this.layers = { ...this.layers, [key]: input.checked };
          localStorage.setItem(LAYERS_STORAGE_KEY, JSON.stringify(this.layers));
          this.eventBus.emit('map:layers-changed', { layers: this.layers });
          if (this.lastRoutePlan) {
            this.renderSummary(this.lastRoutePlan);
          }
        });
      });
  }

  private renderLayerSwitch(
    key: keyof MapLayerOptions,
    label: string,
    checked: boolean
  ): string {
    return `
      <label class="layer-switch-row">
        <span>${label}</span>
        <input type="checkbox" data-layer-key="${key}" ${checked ? 'checked' : ''} />
        <span class="switch-track"></span>
      </label>
    `;
  }

  private bindDomEvents(): void {
    document.getElementById('map-close-btn')?.addEventListener('click', () => {
      this.eventBus.emit('map:close-requested', undefined);
    });

    this.optimizeBtn.addEventListener('click', () => {
      this.eventBus.emit('route:optimize-requested', undefined);
    });

    window.addEventListener('resize', () => {
      if (!this.panel.classList.contains('is-open')) return;
      this.resizer.applySavedWidth();
      this.mapView.resize();
    });
  }

  private registerBusListeners(): void {
    this.eventBus.on(
      'map:visibility-changed',
      ({ isOpen, title, subtitle, showOptimizeAction }) => {
        this.panel.classList.toggle('is-open', isOpen);
        this.resizerHandle.classList.toggle('is-hidden', !isOpen);
        this.headerTitle.textContent = title;
        this.headerSubtitle.textContent = subtitle;
        this.optimizeBtn.style.display = showOptimizeAction ? '' : 'none';
        if (isOpen) {
          this.resizer.applySavedWidth();
          window.setTimeout(() => this.mapView.resize(), 220);
        } else {
          this.panel.style.width = '';
        }
      }
    );

    this.eventBus.on('route:calculating', ({ message }) => {
      this.feedbackSlot.innerHTML = `
        <div class="toast toast-loading">
          <span class="spinner"></span>
          <span>${this.escapeHtml(message)}</span>
        </div>`;
    });

    this.eventBus.on('route:calculated', ({ routePlan }) => {
      this.lastRoutePlan = routePlan;
      this.feedbackSlot.innerHTML = '';
      this.renderSummary(routePlan);
    });

    this.eventBus.on('map:route-schedule-changed', ({ schedule }) => {
      this.lastSchedule = schedule;
      if (this.lastRoutePlan) {
        this.renderSummary(this.lastRoutePlan);
      }
    });

    this.eventBus.on('route:cleared', () => {
      this.lastRoutePlan = null;
      this.lastSchedule = null;
      this.feedbackSlot.innerHTML = '';
      this.summarySlot.innerHTML = '';
    });

    this.eventBus.on('app:error', ({ message }) => {
      this.feedbackSlot.innerHTML = `
        <div class="toast toast-error">${this.escapeHtml(message)}</div>`;
    });

    this.eventBus.on('map:store-details-changed', ({ details }) => {
      this.renderStoreDetails(details);
    });
  }

  private renderStoreDetails(details: StoreMapDetails | null): void {
    if (!details) {
      this.panel.classList.remove('has-store-details');
      this.storeDetailsSlot.classList.add('is-hidden');
      this.storeDetailsSlot.innerHTML = '';
      if (this.panel.classList.contains('is-open')) {
        window.setTimeout(() => this.mapView.resize(), 180);
      }
      return;
    }

    const weightText =
      details.weightKg && details.weightKg > 0
        ? `${details.weightKg} kg`
        : 'Não informado';
    const receivingText = details.receivingStartTime
      ? `A partir das ${details.receivingStartTime}`
      : 'Livre';
    const coordsText =
      details.lat !== 0 || details.lng !== 0
        ? `${details.lat.toFixed(5)}, ${details.lng.toFixed(5)}`
        : 'Não localizada';

    const driverHistory = details.driverHistory ?? [];
    const historyHtml =
      driverHistory.length > 0
        ? `<ul class="store-driver-history-list">
            ${driverHistory
              .map(
                (item) => `
              <li class="store-driver-history-item">
                <span class="store-driver-history-name">${this.escapeHtml(item.driverName)}</span>
                <span class="store-driver-history-count">${item.count} ${item.count === 1 ? 'vez' : 'vezes'}</span>
              </li>`
              )
              .join('')}
          </ul>`
        : `<p class="store-driver-history-empty">Nenhum motorista registrou entrega nesta loja ainda.</p>`;

    const orderBadge =
      details.order > 0
        ? `<span class="store-detail-order">Parada #${details.order}</span>`
        : `<span class="store-detail-order">Pedido do dia</span>`;
    const viewRouteBtn = details.rowId
      ? `<button
            type="button"
            id="store-details-view-route-btn"
            class="btn-outline store-detail-route-btn"
          >
            Ver rota completa
          </button>`
      : '';

    this.panel.classList.add('has-store-details');
    this.storeDetailsSlot.classList.remove('is-hidden');
    this.storeDetailsSlot.innerHTML = `
      <div class="store-details-inner">
        <div class="store-details-top">
          <div class="store-details-badges">
            ${orderBadge}
            <span class="store-detail-driver">${this.escapeHtml(details.driverName)}</span>
          </div>
          ${viewRouteBtn}
        </div>

        <h4 class="store-details-name">${this.escapeHtml(details.name)}</h4>
        <p class="store-details-address">${this.escapeHtml(details.address)}</p>

        <div class="store-details-grid">
          <div class="store-detail-card">
            <span class="store-detail-label">Peso da entrega</span>
            <strong class="store-detail-value">${this.escapeHtml(weightText)}</strong>
          </div>
          <div class="store-detail-card">
            <span class="store-detail-label">Recebimento</span>
            <strong class="store-detail-value">${this.escapeHtml(receivingText)}</strong>
          </div>
          <div class="store-detail-card">
            <span class="store-detail-label">Previsão de chegada</span>
            <strong class="store-detail-value">${this.escapeHtml(
              details.eta
                ? details.waitMinutes && details.waitMinutes > 0
                  ? `${details.eta} (espera ${this.formatDuration(details.waitMinutes)})`
                  : details.eta
                : '—'
            )}</strong>
          </div>
          <div class="store-detail-card">
            <span class="store-detail-label">Coordenadas</span>
            <strong class="store-detail-value store-detail-mono">${this.escapeHtml(coordsText)}</strong>
          </div>
        </div>

        <div class="store-driver-history-section">
          <span class="store-detail-label">Motoristas que já atenderam esta loja</span>
          ${historyHtml}
        </div>
      </div>
    `;

    document
      .getElementById('store-details-view-route-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('matrix:row-selected', { rowId: details.rowId });
      });

    window.setTimeout(() => this.mapView.resize(), 220);
  }

  private renderSummary(routePlan: RoutePlan): void {
    const durationText = this.formatDuration(routePlan.estimatedDurationMinutes);
    const lightsTag = this.layers.showTrafficLights
      ? `~${routePlan.estimatedTrafficLights} faróis`
      : `${routePlan.orderedWaypoints.length} paradas`;

    const savedBadge =
      routePlan.distanceSavedKm > 0.1
        ? `<span class="saved-pill">-${routePlan.distanceSavedKm.toFixed(1)} km · ${lightsTag}</span>`
        : `<span class="saved-pill neutral">${lightsTag}</span>`;

    const dieselFormatted = routePlan.estimatedDieselCost
      .toFixed(2)
      .replace('.', ',');

    const legendHtml = this.layers.showTraffic
      ? `<div class="traffic-legend">
          <span class="legend-item"><i class="lg-free"></i>Livre</span>
          <span class="legend-item"><i class="lg-moderate"></i>Moderado</span>
          <span class="legend-item"><i class="lg-heavy"></i>Lento</span>
        </div>`
      : `<span class="summary-tag">Resumo da rota</span>`;

    const alertsHtml = this.layers.showAlerts
      ? routePlan.alerts.length > 0
        ? `<ul class="route-alerts-list">
            ${routePlan.alerts
              .map(
                (alert) => `
              <li class="route-alert-item alert-${alert.severity}">
                <span class="alert-dot"></span>
                <span>${this.escapeHtml(alert.title)}</span>
              </li>`
              )
              .join('')}
          </ul>`
        : `<div class="route-alerts-ok">Trânsito livre sem alertas na rota</div>`
      : '';

    const scheduleHtml =
      this.layers.showSchedule &&
      this.lastSchedule &&
      this.lastSchedule.stops.length > 0
        ? this.renderScheduleTimeline(this.lastSchedule)
        : '';

    const returnKpiHtml = this.lastSchedule?.estimatedFinishTime
      ? `
          <div class="kpi-divider"></div>
          <div class="kpi">
            <span class="kpi-value">${this.escapeHtml(this.lastSchedule.estimatedFinishTime)}</span>
            <span class="kpi-label">Retorno est.</span>
          </div>`
      : '';

    this.summarySlot.innerHTML = `
      <div class="route-summary">
        <div class="summary-top">
          ${legendHtml}
          ${savedBadge}
        </div>
        <div class="summary-kpis">
          <div class="kpi">
            <span class="kpi-value">${routePlan.totalDistanceKm.toFixed(1)} <small>km</small></span>
            <span class="kpi-label">Distância</span>
          </div>
          <div class="kpi-divider"></div>
          <div class="kpi">
            <span class="kpi-value">${durationText}</span>
            <span class="kpi-label">Tempo</span>
          </div>
          <div class="kpi-divider"></div>
          <div class="kpi">
            <span class="kpi-value"><small>R$</small> ${dieselFormatted}</span>
            <span class="kpi-label">Diesel est.</span>
          </div>
          ${returnKpiHtml}
        </div>
        ${scheduleHtml}
        ${alertsHtml}
      </div>
    `;
  }

  private renderScheduleTimeline(schedule: RouteScheduleOverlay): string {
    const unloadingMin = schedule.unloadingMinutesPerStore ?? 0;

    const stopRowsHtml = schedule.stops
      .map((stop) => {
        const travelRow =
          stop.travelMinutes && stop.travelMinutes > 0
            ? `<li class="map-sched-node is-substep">
                <span class="map-sched-time"></span>
                <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
                <span class="map-sched-substep-label">Deslocamento · ${this.formatDuration(stop.travelMinutes)}</span>
              </li>`
            : '';

        const opensLabel = stop.opensAt
          ? `<span class="map-sched-opens">abre ${this.escapeHtml(stop.opensAt)}</span>`
          : '';
        const waitRow =
          stop.waitMinutes > 0
            ? `<li class="map-sched-node is-wait">
                <span class="map-sched-time">${this.escapeHtml(stop.opensAt ?? '')}</span>
                <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
                <span class="map-sched-name">Espera até abertura · ${this.formatDuration(stop.waitMinutes)}</span>
              </li>`
            : '';

        const unloadingRow =
          unloadingMin > 0
            ? `<li class="map-sched-node is-substep">
                <span class="map-sched-time"></span>
                <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
                <span class="map-sched-substep-label">Descarregamento · ${this.formatDuration(unloadingMin)}</span>
              </li>`
            : '';

        return `
          ${travelRow}
          <li class="map-sched-node">
            <span class="map-sched-time">${this.escapeHtml(stop.eta)}</span>
            <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
            <span class="map-sched-name">${stop.order}. ${this.escapeHtml(stop.name)} ${opensLabel}</span>
          </li>
          ${waitRow}
          ${unloadingRow}
        `;
      })
      .join('');

    const returnTravelRow =
      schedule.returnTravelMinutes && schedule.returnTravelMinutes > 0
        ? `<li class="map-sched-node is-substep">
            <span class="map-sched-time"></span>
            <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
            <span class="map-sched-substep-label">Deslocamento · ${this.formatDuration(schedule.returnTravelMinutes)}</span>
          </li>`
        : '';

    return `
      <div class="map-schedule-timeline">
        <div class="map-sched-header">
          <span>Entregas e horários simulados</span>
        </div>
        <ul class="map-sched-list">
          <li class="map-sched-node is-endpoint">
            <span class="map-sched-time">${this.escapeHtml(schedule.departureTime)}</span>
            <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
            <span class="map-sched-name">Saída</span>
          </li>
          ${stopRowsHtml}
          ${returnTravelRow}
          <li class="map-sched-node is-endpoint is-finish">
            <span class="map-sched-time">${this.escapeHtml(schedule.estimatedFinishTime)}</span>
            <span class="map-sched-axis" aria-hidden="true"><span class="map-sched-bullet"></span></span>
            <span class="map-sched-name">Término estimado</span>
          </li>
        </ul>
      </div>
    `;
  }

  private formatDuration(totalMinutes: number): string {
    const rounded = Math.round(totalMinutes);
    const hours = Math.floor(rounded / 60);
    const minutes = rounded % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes} min`;
  }

  private requireElement(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Element #${id} not found`);
    return el;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
