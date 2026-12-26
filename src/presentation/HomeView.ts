import {
  DailySeriesPoint,
  HomeAnalyticsCalculator,
  HomeAnalyticsSnapshot,
  RankedMetricItem,
} from '../application/HomeAnalyticsCalculator';
import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { AppSettings } from '../domain/models/AppSettings';
import { DailyItinerary } from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';
import { Store } from '../domain/models/Store';

export class HomeView {
  private readonly container: HTMLElement;
  private readonly calculator = new HomeAnalyticsCalculator();
  private itineraries: ReadonlyArray<DailyItinerary> = [];
  private stores: ReadonlyArray<Store> = [];
  private drivers: ReadonlyArray<Driver> = [];
  private settings: AppSettings = AppSettings.createDefault();
  private isVisible = true;

  constructor(
    containerId: string,
    private readonly eventBus: EventBus<AppEvents>
  ) {
    const element = document.getElementById(containerId);
    if (!element) {
      throw new Error(`Container #${containerId} not found`);
    }
    this.container = element;
    this.render();
    this.registerBusListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.isVisible = tab === 'home';
      this.container.classList.toggle('is-hidden', !this.isVisible);
      if (this.isVisible) {
        this.render();
      }
    });

    this.eventBus.on('itineraries:changed', ({ itineraries }) => {
      this.itineraries = itineraries;
      if (this.isVisible) this.render();
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      this.stores = stores;
      if (this.isVisible) this.render();
    });

    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
      if (this.isVisible) this.render();
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      this.settings = settings;
      if (this.isVisible) this.render();
    });
  }

  private render(): void {
    const data = this.calculator.calculate({
      itineraries: this.itineraries,
      stores: this.stores,
      drivers: this.drivers,
      settings: this.settings,
    });

    this.container.innerHTML = `
      <div class="home-scroll">
        <div class="home-clean-inner">
          <div class="home-page-heading">
            <h2>Visão Geral</h2>
          </div>

          <div class="home-kpi-grid">
            ${this.renderKpiCards(data)}
          </div>

          ${this.renderSavingsComparisonPanel(data)}

          <div class="home-clean-mid-grid">
            <section class="home-panel">
              <div class="home-panel-head">
                <div>
                  <h3>Evolução de Distância e Custo</h3>
                  <p>Últimos ${Math.max(1, data.dailySeries.length)} itinerários salvos</p>
                </div>
                <span class="home-panel-badge">
                  Diesel R$ ${data.dieselPricePerLiter.toFixed(2).replace('.', ',')}/L · ${data.truckKmPerLiter.toFixed(1).replace('.', ',')} km/L
                </span>
              </div>
              ${this.renderDailyChart(data.dailySeries)}
            </section>

            <section class="home-panel">
              <div class="home-panel-head">
                <div>
                  <h3>Cobertura por Região</h3>
                  <p>${data.registeredStoresCount} lojas · ${data.geocodedStoresCount} geocodificadas</p>
                </div>
                <button type="button" class="home-link-btn" data-home-nav="stores">Ver lojas</button>
              </div>
              ${this.renderRegionBars(data)}
            </section>
          </div>

          <div class="home-clean-tri-grid">
            <section class="home-panel">
              <div class="home-panel-head">
                <div>
                  <h3>${data.totalItineraries > 0 ? 'Motoristas com Mais Entregas' : 'Frota Cadastrada'}</h3>
                  <p>${data.registeredDriversCount} motoristas · ${this.formatWeight(data.totalFleetCapacityKg)} de capacidade</p>
                </div>
                <button type="button" class="home-link-btn" data-home-nav="drivers">Ver frota</button>
              </div>
              ${this.renderRankedList(data.topDrivers, 'Cadastre motoristas para acompanhar a frota.')}
            </section>

            <section class="home-panel">
              <div class="home-panel-head">
                <div>
                  <h3>Lojas Mais Atendidas</h3>
                  <p>Frequência nos itinerários salvos</p>
                </div>
                <button type="button" class="home-link-btn" data-home-nav="stores">Ver lojas</button>
              </div>
              ${this.renderRankedList(data.topStores, 'Salve itinerários para ver o ranking de entregas.')}
            </section>

            <section class="home-panel">
              <div class="home-panel-head">
                <div>
                  <h3>Itinerários Recentes</h3>
                  <p>Clique para abrir na matriz</p>
                </div>
                <button type="button" class="home-link-btn" data-home-nav="itineraries">Ver todos</button>
              </div>
              ${this.renderRecentItineraries(data.recentItineraries)}
            </section>
          </div>
        </div>
      </div>
    `;

    this.bindDomEvents();
  }

  private renderKpiCards(data: HomeAnalyticsSnapshot): string {
    const cards = [
      {
        label: 'Distância Acumulada',
        value: this.formatKm(data.totalDistanceKm),
        meta:
          data.totalRoutes > 0
            ? `Média de ${data.avgDistancePerRouteKm.toFixed(1).replace('.', ',')} km por rota`
            : 'Nenhum itinerário salvo ainda',
      },
      {
        label: 'Custo Estimado Diesel',
        value: this.formatCurrency(data.totalDieselCost),
        meta:
          data.avgCostPerKm > 0
            ? `R$ ${data.avgCostPerKm.toFixed(2).replace('.', ',')} por km rodado`
            : 'Baseado no consumo configurado',
      },
      {
        label: 'Carga Transportada',
        value: this.formatWeight(data.totalWeightKg),
        meta: `${data.totalDeliveries.toLocaleString('pt-BR')} entregas em ${data.totalRoutes} ${data.totalRoutes === 1 ? 'rota' : 'rotas'}`,
      },
      {
        label: 'Itinerários Salvos',
        value: String(data.totalItineraries),
        meta:
          data.totalRoutes > 0
            ? `Média de ${data.avgStoresPerRoute.toFixed(1).replace('.', ',')} lojas por motorista`
            : `${data.registeredStoresCount} lojas · ${data.registeredDriversCount} motoristas`,
      },
    ];

    return cards
      .map(
        (card) => `
      <article class="home-kpi-card">
        <span class="home-kpi-label">${card.label}</span>
        <strong class="home-kpi-value">${card.value}</strong>
        <span class="home-kpi-meta">${card.meta}</span>
      </article>`
      )
      .join('');
  }

  private renderSavingsComparisonPanel(data: HomeAnalyticsSnapshot): string {
    const { comparison } = data;
    const hasComparison = comparison.baselineDieselCost > 0;
    const optimizedRatio = hasComparison
      ? Math.max(
          8,
          Math.min(
            100,
            Math.round(
              (comparison.optimizedDieselCost / comparison.baselineDieselCost) *
                100
            )
          )
        )
      : 0;

    return `
      <section class="home-panel home-comparison-panel">
        <div class="home-panel-head">
          <div>
            <h3>Comparativo de Otimização IA</h3>
            <p>
              ${
                comparison.comparedRoutesCount > 0
                  ? `Baseado em ${comparison.comparedRoutesCount} de ${comparison.totalRoutesCount} rotas com alternativas avaliadas`
                  : 'Salve itinerários otimizados pela IA para comparar os custos'
              }
            </p>
          </div>
          ${
            comparison.savingPercent > 0
              ? `<span class="home-saving-pill">-${comparison.savingPercent.toFixed(1).replace('.', ',')}% de custo</span>`
              : ''
          }
        </div>

        <div class="home-comparison-body">
          <div class="home-comparison-bars">
            <div class="home-compare-row">
              <div class="home-compare-meta">
                <span class="home-compare-title">Rota menos otimizada</span>
                <span class="home-compare-numbers">
                  <strong>${this.formatCurrency(comparison.baselineDieselCost)}</strong>
                  <small>${this.formatKm(comparison.baselineDistanceKm)}</small>
                </span>
              </div>
              <div class="home-compare-track">
                <span class="home-compare-fill is-baseline" style="width: ${hasComparison ? 100 : 0}%"></span>
              </div>
            </div>

            <div class="home-compare-row">
              <div class="home-compare-meta">
                <span class="home-compare-title">Rota otimizada pela IA</span>
                <span class="home-compare-numbers">
                  <strong class="is-emerald-text">${this.formatCurrency(comparison.optimizedDieselCost)}</strong>
                  <small>${this.formatKm(comparison.optimizedDistanceKm)}</small>
                </span>
              </div>
              <div class="home-compare-track">
                <span class="home-compare-fill is-optimized" style="width: ${optimizedRatio}%"></span>
              </div>
            </div>
          </div>

          <div class="home-saving-summary-box">
            <span class="home-saving-caption">Saving acumulado</span>
            <strong class="home-saving-total">${this.formatCurrency(comparison.savingDieselCost)}</strong>
            <div class="home-saving-breakdown">
              <div>
                <span>Média / dia</span>
                <strong>${this.formatCurrency(comparison.avgSavingPerItinerary)}</strong>
              </div>
              <div>
                <span>Média / rota</span>
                <strong>${this.formatCurrency(comparison.avgSavingPerRoute)}</strong>
              </div>
              <div>
                <span>Km poupados</span>
                <strong>${this.formatKm(comparison.savingDistanceKm)}</strong>
              </div>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  private renderDailyChart(series: ReadonlyArray<DailySeriesPoint>): string {
    if (series.length === 0) {
      return `
        <div class="home-empty-chart">
          <span>Salve itinerários diários para acompanhar a evolução de km e custos.</span>
        </div>
      `;
    }

    const maxKm = Math.max(1, ...series.map((item) => item.totalDistanceKm));
    const barsHtml = series
      .map((item) => {
        const heightPct = Math.max(
          10,
          Math.round((item.totalDistanceKm / maxKm) * 100)
        );
        const tooltip = `${item.shortDate}: ${this.formatKm(item.totalDistanceKm)} · ${this.formatCurrency(item.totalDieselCost)} · ${item.deliveryCount} lojas`;
        return `
          <button
            type="button"
            class="home-chart-col"
            data-home-open-itinerary="${item.itineraryId}"
            title="${this.escapeHtml(tooltip)}"
          >
            <span class="home-chart-val">${Math.round(item.totalDistanceKm)} km</span>
            <span class="home-chart-bar-wrap">
              <span class="home-chart-bar" style="height: ${heightPct}%"></span>
            </span>
            <span class="home-chart-date">${item.shortDate}</span>
          </button>
        `;
      })
      .join('');

    return `<div class="home-chart-bars">${barsHtml}</div>`;
  }

  private renderRegionBars(data: HomeAnalyticsSnapshot): string {
    if (data.registeredStoresCount === 0) {
      return `<p class="home-empty-text">Nenhuma loja cadastrada ainda.</p>`;
    }

    const rowsHtml = data.regionDistribution
      .map(
        (item) => `
        <div class="home-region-row">
          <div class="home-region-labels">
            <span class="home-region-name">${item.region}</span>
            <span class="home-region-count"><strong>${item.count}</strong> (${item.percent}%)</span>
          </div>
          <div class="home-progress-track">
            <span class="home-progress-fill ${item.colorClass}" style="width: ${item.percent}%"></span>
          </div>
        </div>
      `
      )
      .join('');

    return `<div class="home-region-list">${rowsHtml}</div>`;
  }

  private renderRankedList(
    items: ReadonlyArray<RankedMetricItem>,
    emptyMessage: string
  ): string {
    if (items.length === 0) {
      return `<p class="home-empty-text">${emptyMessage}</p>`;
    }

    const listHtml = items
      .map(
        (item, index) => `
        <li class="home-rank-item">
          <span class="home-rank-pos">${index + 1}</span>
          <div class="home-rank-body">
            <div class="home-rank-line">
              <span class="home-rank-name">${this.escapeHtml(item.label)}</span>
              <span class="home-rank-primary">${this.escapeHtml(item.primaryValue)}</span>
            </div>
            <div class="home-rank-sub">
              <span>${this.escapeHtml(item.subtitle)}</span>
              ${item.secondaryValue ? `<span>${this.escapeHtml(item.secondaryValue)}</span>` : ''}
            </div>
          </div>
        </li>
      `
      )
      .join('');

    return `<ul class="home-rank-list">${listHtml}</ul>`;
  }

  private renderRecentItineraries(
    items: ReadonlyArray<DailySeriesPoint>
  ): string {
    if (items.length === 0) {
      return `<p class="home-empty-text">Nenhum itinerário salvo ainda.</p>`;
    }

    const listHtml = items
      .map(
        (item) => `
        <li>
          <button
            type="button"
            class="home-recent-row"
            data-home-open-itinerary="${item.itineraryId}"
          >
            <div class="home-recent-date">
              <strong>${this.formatFullDate(item.date)}</strong>
              <span>${item.routeCount} ${item.routeCount === 1 ? 'carro' : 'carros'} · ${item.deliveryCount} lojas</span>
            </div>
            <div class="home-recent-metrics">
              <strong>${this.formatKm(item.totalDistanceKm)}</strong>
              <span>${this.formatCurrency(item.totalDieselCost)}</span>
            </div>
          </button>
        </li>
      `
      )
      .join('');

    return `<ul class="home-recent-list">${listHtml}</ul>`;
  }

  private bindDomEvents(): void {
    this.container
      .querySelectorAll<HTMLButtonElement>('[data-home-nav]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const tab = button.dataset.homeNav as
            | 'stores'
            | 'drivers'
            | 'itineraries'
            | undefined;
          if (tab) {
            this.eventBus.emit('nav:tab-changed', { tab });
          }
        });
      });

    this.container
      .querySelectorAll<HTMLButtonElement>('[data-home-open-itinerary]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const itineraryId = button.dataset.homeOpenItinerary;
          if (itineraryId) {
            this.eventBus.emit('itinerary:load-requested', { itineraryId });
          }
        });
      });
  }

  private formatCurrency(value: number): string {
    return `R$ ${value.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  private formatKm(value: number): string {
    return `${value.toLocaleString('pt-BR', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} km`;
  }

  private formatWeight(weightKg: number): string {
    if (weightKg >= 1000) {
      return `${(weightKg / 1000).toLocaleString('pt-BR', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })} t`;
    }
    return `${Math.round(weightKg).toLocaleString('pt-BR')} kg`;
  }

  private formatFullDate(isoDate: string): string {
    const [year, month, day] = isoDate.split('-');
    if (!year || !month || !day) return isoDate;
    return `${day}/${month}/${year}`;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
