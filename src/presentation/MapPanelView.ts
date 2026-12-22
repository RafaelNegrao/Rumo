import {
  AppEvents,
  MapLayerOptions,
  StoreMapDetails,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { RoutePlan } from '../domain/models/RoutePlan';
import { PanelResizer } from './components/PanelResizer';
import { MapView } from './MapView';

const LAYERS_STORAGE_KEY = 'rumo:map-layers';

const DEFAULT_LAYERS: MapLayerOptions = {
  showFlow: true,
  showTraffic: true,
  showTrafficLights: true,
  showAlerts: true,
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
  private isLayersMenuOpen = false;
  private lastRoutePlan: RoutePlan | null = null;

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

    this.layers = this.loadLayers();
    this.mapView = new MapView(mapContainerId, eventBus);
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
              ${this.renderLayerSwitch('showFlow', 'Fluxo da rota', this.layers.showFlow)}
              ${this.renderLayerSwitch('showTraffic', 'Trânsito', this.layers.showTraffic)}
              ${this.renderLayerSwitch('showTrafficLights', 'Faróis', this.layers.showTrafficLights)}
              ${this.renderLayerSwitch('showAlerts', 'Problemas', this.layers.showAlerts)}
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

    this.eventBus.on('route:cleared', () => {
      this.lastRoutePlan = null;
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

    this.panel.classList.add('has-store-details');
    this.storeDetailsSlot.classList.remove('is-hidden');
    this.storeDetailsSlot.innerHTML = `
      <div class="store-details-inner">
        <div class="store-details-top">
          <div class="store-details-badges">
            <span class="store-detail-order">Parada #${details.order}</span>
            <span class="store-detail-driver">${this.escapeHtml(details.driverName)}</span>
          </div>
          <button
            type="button"
            id="store-details-view-route-btn"
            class="btn-outline store-detail-route-btn"
          >
            Ver rota completa
          </button>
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
            <strong class="store-detail-value">${this.escapeHtml(details.eta ?? '—')}</strong>
          </div>
          <div class="store-detail-card">
            <span class="store-detail-label">Coordenadas</span>
            <strong class="store-detail-value store-detail-mono">${this.escapeHtml(coordsText)}</strong>
          </div>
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
        </div>
        ${alertsHtml}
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
