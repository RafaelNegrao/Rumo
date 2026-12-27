import {
  AppEvents,
  DailyOrderItem,
  OptimizationPriority,
  RouteTrialEntry,
  RowRouteMetrics,
  ThinkingEffortLevel,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { Driver } from '../domain/models/Driver';
import { DriverRouteAssignment } from '../domain/models/DriverRouteAssignment';
import { Store } from '../domain/models/Store';
import { ChipFlipAnimator } from './components/ChipFlipAnimator';
import {
  PRIORITY_OPTIONS,
  THINKING_LEVEL_META,
} from './components/OptimizationCriteriaCatalog';
import { PanelResizer } from './components/PanelResizer';
import { SearchableDropdown, SelectOption } from './components/SearchableSelect';

interface PointerDragState {
  source: 'matrix' | 'daily-order';
  fromRowId: string;
  fromIndex: number;
  dailyStoreId?: string;
  dailyWeightKg?: number | null;
  startX: number;
  startY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  isDragging: boolean;
  sourceEl: HTMLElement;
  ghostEl: HTMLElement | null;
  placeholderEl: HTMLElement | null;
  targetRowId: string | null;
  targetIndex: number | null;
}

interface RowPointerDragState {
  fromIndex: number;
  startX: number;
  startY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  width: number;
  isDragging: boolean;
  sourceEl: HTMLElement;
  ghostEl: HTMLElement | null;
  placeholderEl: HTMLElement | null;
  targetIndex: number;
}

export class RouteMatrixView {
  private readonly container: HTMLElement;
  private readonly dropdown = new SearchableDropdown();
  private readonly flipAnimator = new ChipFlipAnimator();
  private readonly thinkingTimers = new Map<string, number>();
  private readonly settledTimers = new Map<string, number>();
  private fleetThinkingTimer: number | null = null;
  private liveMetricsTimer: number | null = null;
  private readonly liveMetricsState = new Map<
    string,
    {
      km: number;
      cost: number;
      kg: number;
      etaMin: number;
      capKg: number;
      plate: string;
    }
  >();
  private suppressNextFlip = false;
  private rows: ReadonlyArray<DriverRouteAssignment> = [];
  private activeRowId: string | null = null;
  private optimizingRowIds = new Set<string>();
  private updatingMetricRowIds = new Set<string>();
  private recentlyUpdatedMetricRowIds = new Set<string>();
  private recentlySettledRowIds = new Set<string>();
  private expandedComparisonRowIds = new Set<string>();
  private optimizePopoverEl: HTMLElement | null = null;
  private optimizePopoverRowId: string | null = null;
  private optimizationPriority: OptimizationPriority = 'balanced';
  private thinkingEffort: ThinkingEffortLevel = 3;
  private respectReceivingHours = true;
  private rowMetrics: Record<string, RowRouteMetrics> = {};
  private rowTrials: Record<string, RouteTrialEntry[]> = {};
  private dailyOrders: ReadonlyArray<DailyOrderItem> = [];
  private storeSearchQuery = '';
  private layoutMode: 'rows' | 'columns' = this.loadLayoutMode();
  private isDailyOrdersOpen = false;
  private keepDailyOrdersOpenOnNextMapOpen = false;
  private dailyOrdersResizer: PanelResizer | null = null;
  private boardScrollResizeObserver: ResizeObserver | null = null;
  private redistributeAcrossDrivers = false;
  private hasUnsavedChanges = false;
  private selectedDate = '';
  private loadedItineraryDate: string | null = null;
  private historicalDriverNames: Record<string, string> = {};
  private historicalStoreNames: Record<string, string> = {};
  private drivers: ReadonlyArray<Driver> = [];
  private stores: ReadonlyArray<Store> = [];
  private dragState: PointerDragState | null = null;
  private rowDragState: RowPointerDragState | null = null;
  private weightPopoverEl: HTMLElement | null = null;

  constructor(
    containerId: string,
    private readonly eventBus: EventBus<AppEvents>
  ) {
    const element = document.getElementById(containerId);
    if (!element) {
      throw new Error(`Container #${containerId} not found`);
    }
    this.container = element;
    this.container.classList.add('is-hidden');
    this.render();
    this.registerBusListeners();
    this.registerGlobalPointerListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.dropdown.close();
      this.closeWeightPopover();
      this.closeRowOptimizePopover();
      this.container.classList.toggle('is-hidden', tab !== 'routes');
    });

    this.eventBus.on(
      'matrix:changed',
      ({
        rows,
        activeRowId,
        optimizingRowIds,
        updatingMetricRowIds,
        rowMetrics,
        rowTrials,
        redistributeAcrossDrivers,
        optimizationPriority,
        thinkingEffort,
        respectReceivingHours,
        isDirty,
      }) => {
        const nextOptimizing = new Set(optimizingRowIds);
        const nextUpdatingMetrics = new Set(updatingMetricRowIds);
        const justFinished: string[] = [];
        const justUpdatedMetrics: string[] = [];

        this.optimizingRowIds.forEach((id) => {
          if (!nextOptimizing.has(id)) {
            justFinished.push(id);
          }
        });

        for (const row of rows) {
          const prev = this.rowMetrics[row.id];
          const next = rowMetrics[row.id];
          if (
            next &&
            (!prev ||
              prev.totalDistanceKm.toFixed(1) !== next.totalDistanceKm.toFixed(1) ||
              prev.estimatedDieselCost.toFixed(2) !== next.estimatedDieselCost.toFixed(2))
          ) {
            if (this.updatingMetricRowIds.has(row.id) || this.optimizingRowIds.has(row.id)) {
              justUpdatedMetrics.push(row.id);
            }
          }
        }

        const prevOptimizing = new Set(this.optimizingRowIds);
        const prevSignature = this.buildChipLayoutSignature(this.rows);
        const nextSignature = this.buildChipLayoutSignature(rows);
        const chipsLayoutChanged = prevSignature !== nextSignature;
        const prevRowOrder = this.rows.map((row) => row.id).join(',');
        const nextRowOrder = rows.map((row) => row.id).join(',');
        const rowsLayoutChanged = prevRowOrder !== nextRowOrder;
        const previousRowIds = new Set(this.rows.map((row) => row.id));
        const replacesAllRows =
          this.rows.length > 0 &&
          rows.length > 0 &&
          !rows.some((row) => previousRowIds.has(row.id));
        const prevTotalChips = this.rows.reduce(
          (sum, row) => sum + row.getFilledStoreIds().length,
          0
        );
        const nextTotalChips = rows.reduce(
          (sum, row) => sum + row.getFilledStoreIds().length,
          0
        );
        const isPureReorderOrRedistribution = prevTotalChips === nextTotalChips;
        const shouldAnimateFlip =
          (chipsLayoutChanged || rowsLayoutChanged) &&
          justFinished.length === 0 &&
          !this.suppressNextFlip &&
          !replacesAllRows;
        this.suppressNextFlip = false;

        const prevActiveRowId = this.activeRowId;
        this.rows = rows;
        this.activeRowId = activeRowId;
        this.optimizingRowIds = nextOptimizing;
        this.updatingMetricRowIds = nextUpdatingMetrics;
        this.rowMetrics = rowMetrics;
        this.rowTrials = rowTrials;
        this.redistributeAcrossDrivers = redistributeAcrossDrivers;
        this.optimizationPriority = optimizationPriority;
        this.thinkingEffort = thinkingEffort;
        this.respectReceivingHours = respectReceivingHours;
        this.hasUnsavedChanges = isDirty;

        justFinished.forEach((id) => this.recentlySettledRowIds.add(id));
        justUpdatedMetrics.forEach((id) => this.recentlyUpdatedMetricRowIds.add(id));

        const patched = isPureReorderOrRedistribution
          ? this.tryPatchNonOptimizingRows(prevOptimizing, shouldAnimateFlip)
          : false;
        if (!patched) {
          this.render(shouldAnimateFlip);
        }
        this.syncThinkingSimulations();

        if (activeRowId && activeRowId !== prevActiveRowId) {
          this.focusRowCardInView(activeRowId);
        }

        if (justFinished.length > 0) {
          justFinished.forEach((id) => {
            const existingTimer = this.settledTimers.get(id);
            if (existingTimer !== undefined) {
              window.clearTimeout(existingTimer);
            }
            const timerId = window.setTimeout(() => {
              this.settledTimers.delete(id);
              this.recentlySettledRowIds.delete(id);
              const rowEl = this.container.querySelector<HTMLElement>(
                `[data-row-container="${id}"]`
              );
              rowEl?.classList.remove('is-settled');
              rowEl
                ?.querySelector('.row-drag-handle')
                ?.classList.remove('is-settled');
            }, 1400);
            this.settledTimers.set(id, timerId);
          });
        }

        if (justUpdatedMetrics.length > 0) {
          window.setTimeout(() => {
            justUpdatedMetrics.forEach((id) =>
              this.recentlyUpdatedMetricRowIds.delete(id)
            );
            this.container
              .querySelectorAll('.driver-plate-tag.is-metric-updated')
              .forEach((el) => el.classList.remove('is-metric-updated'));
          }, 700);
        }
      }
    );

    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
      this.render();
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      this.stores = stores;
      this.render();
    });

    this.eventBus.on('matrix:daily-orders-changed', ({ orders }) => {
      this.dailyOrders = orders;
      this.render();
    });

    this.eventBus.on(
      'itinerary:loaded',
      ({ date, historicalDriverNames, historicalStoreNames }) => {
        this.selectedDate = date;
        this.loadedItineraryDate = date;
        this.historicalDriverNames = historicalDriverNames ?? {};
        this.historicalStoreNames = historicalStoreNames ?? {};
        this.render();
      }
    );

    this.eventBus.on('matrix:date-changed', ({ date, loadedFromItinerary }) => {
      this.selectedDate = date;
      this.loadedItineraryDate = loadedFromItinerary ? date : null;
      if (!loadedFromItinerary) {
        this.historicalDriverNames = {};
        this.historicalStoreNames = {};
      }
      this.render();
    });

    this.eventBus.on('map:visibility-changed', ({ isOpen }) => {
      if (isOpen && this.keepDailyOrdersOpenOnNextMapOpen) {
        this.keepDailyOrdersOpenOnNextMapOpen = false;
        return;
      }
      if (isOpen && this.isDailyOrdersOpen) {
        this.isDailyOrdersOpen = false;
        this.render();
      }
    });
  }

  private tryPatchNonOptimizingRows(
    prevOptimizing: ReadonlySet<string>,
    animateChips: boolean
  ): boolean {
    const hasStillOptimizing = this.rows.some(
      (row) => prevOptimizing.has(row.id) && this.optimizingRowIds.has(row.id)
    );
    if (!hasStillOptimizing) return false;

    const existingBlocks = Array.from(
      this.container.querySelectorAll<HTMLElement>('[data-row-block]')
    );
    if (existingBlocks.length !== this.rows.length) return false;

    for (let i = 0; i < this.rows.length; i++) {
      if (existingBlocks[i].dataset.rowBlock !== this.rows[i].id) {
        return false;
      }
    }

    const weightRange = this.computeWeightRange();
    const matrixStopColumns = this.computeMatrixStopColumns();
    const storeTotalCounts = this.computeStoreTotalCounts();

    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const stillOptimizing =
        prevOptimizing.has(row.id) && this.optimizingRowIds.has(row.id);

      // Leave still-optimizing cards untouched in the DOM so their animations never reset
      if (stillOptimizing) continue;

      const wasJustFinished =
        prevOptimizing.has(row.id) && !this.optimizingRowIds.has(row.id);
      const existingBlock = existingBlocks[i];
      const rowFlip =
        animateChips && !wasJustFinished ? new ChipFlipAnimator() : null;
      rowFlip?.capture(existingBlock);

      const template = document.createElement('template');
      template.innerHTML = this.renderRow(
        row,
        i,
        weightRange,
        new Map(),
        matrixStopColumns,
        storeTotalCounts
      ).trim();
      const nextBlock = template.content.firstElementChild as HTMLElement | null;
      if (!nextBlock) continue;

      existingBlock.replaceWith(nextBlock);
      this.bindDriverTriggers(nextBlock);
      this.bindChipActions(nextBlock);
      this.bindDragAndDrop(nextBlock);
      this.bindRowDragAndDrop(nextBlock);
      rowFlip?.play(nextBlock);
    }

    this.updateSummaryFooterInPlace();
    return true;
  }

  private render(animateChips = false): void {
    if (animateChips) {
      this.flipAnimator.capture(this.container);
    }

    const prevScroll = this.container.querySelector<HTMLElement>('.routes-board-scroll');
    const savedScrollTop = prevScroll?.scrollTop ?? 0;
    const savedScrollLeft = prevScroll?.scrollLeft ?? 0;
    const savedTrackScrolls = new Map<string, { top: number; left: number }>();
    this.container
      .querySelectorAll<HTMLElement>('.chips-track[data-drop-row]')
      .forEach((track) => {
        const rowId = track.dataset.dropRow;
        if (rowId && (track.scrollTop > 0 || track.scrollLeft > 0)) {
          savedTrackScrolls.set(rowId, {
            top: track.scrollTop,
            left: track.scrollLeft,
          });
        }
      });

    const hasSelectedDate = Boolean(this.selectedDate);
    const weightRange = this.computeWeightRange();
    const matrixStopColumns = this.computeMatrixStopColumns();
    const storeTotalCounts = this.computeStoreTotalCounts();
    const globalStoreOccurrences = new Map<string, number>();
    const bodyRows = hasSelectedDate
      ? this.rows
          .map((row, rowIndex) =>
            this.renderRow(
              row,
              rowIndex,
              weightRange,
              globalStoreOccurrences,
              matrixStopColumns,
              storeTotalCounts
            )
          )
          .join('')
      : '';
    const matrixHeaderHtml =
      hasSelectedDate && this.layoutMode === 'rows'
        ? this.renderMatrixGridHeader(matrixStopColumns)
        : '';

    this.container.innerHTML = `
      <div class="workspace-header matrix-workspace-header">
        <div class="matrix-title-group">
          <h2>Matriz de Rotas</h2>
        </div>

        <div class="matrix-header-center">
          <div class="entity-search-wrap matrix-search-wrap">
            <svg class="entity-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              id="matrix-store-search-input"
              type="search"
              class="entity-search-input matrix-search-input"
              placeholder="Buscar loja ou motorista..."
              value="${this.escapeHtml(this.storeSearchQuery)}"
              aria-label="Buscar loja na matriz"
            />
          </div>
        </div>

        <div class="workspace-toolbar">
          <div class="toolbar-cluster">
            <div class="date-stepper-pill ${this.loadedItineraryDate ? 'is-loaded-date' : ''}">
              <div class="date-stepper">
                <button
                  type="button"
                  class="date-step-btn"
                  id="previous-itinerary-day-btn"
                  title="Dia anterior"
                  aria-label="Dia anterior"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="15 18 9 12 15 6"></polyline>
                  </svg>
                </button>
                <input
                  type="date"
                  id="itinerary-date-input"
                  class="joined-date-input"
                  value="${this.selectedDate}"
                  title="Data do itinerário"
                />
                <button
                  type="button"
                  class="date-step-btn"
                  id="next-itinerary-day-btn"
                  title="Próximo dia"
                  aria-label="Próximo dia"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="9 18 15 12 9 6"></polyline>
                  </svg>
                </button>
              </div>
            </div>

            <button
              type="button"
              id="save-itinerary-btn"
              class="btn-save-itinerary ${hasSelectedDate && this.hasUnsavedChanges ? 'is-dirty' : ''}"
              title="${hasSelectedDate && this.hasUnsavedChanges ? 'Alterações não salvas — clique para salvar o itinerário' : 'Salvar itinerário do dia'}"
              ${hasSelectedDate ? '' : 'disabled'}
            >
              ${hasSelectedDate && this.hasUnsavedChanges ? '<span class="save-dirty-dot" aria-hidden="true"></span>' : ''}
              <span>Salvar</span>
            </button>
          </div>

          <span class="toolbar-divider" aria-hidden="true"></span>

          <div class="toolbar-cluster">
            <button
              type="button"
              id="randomize-weights-btn"
              class="btn-subtle-sm"
              title="Função temporária de teste: preencher pesos aleatórios entre 10 e 700 kg"
              ${hasSelectedDate ? '' : 'disabled'}
            >
              Pesos
            </button>

            <button
              type="button"
              id="toolbar-optimize-btn"
              class="btn-ai-sm toolbar-optimize-btn"
              title="Abrir opções de otimização de rotas"
              ${hasSelectedDate ? '' : 'disabled'}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
              </svg>
              Otimizar
            </button>
          </div>

          <span class="toolbar-divider" aria-hidden="true"></span>

          <div class="toolbar-cluster">
            <button
              type="button"
              id="view-day-stores-map-btn"
              class="btn-subtle-sm matrix-layout-toggle-btn"
              title="Ver todas as lojas do dia no mapa (somente pontos)"
              aria-label="Ver todas as lojas do dia no mapa"
              ${hasSelectedDate ? '' : 'disabled'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                <circle cx="12" cy="10" r="3"></circle>
              </svg>
            </button>

            <button
              type="button"
              id="toggle-matrix-layout-btn"
              class="btn-subtle-sm matrix-layout-toggle-btn ${this.layoutMode === 'columns' ? 'is-active' : ''}"
              title="${this.layoutMode === 'columns' ? 'Visualizar motoristas em linhas' : 'Visualizar motoristas em cards'}"
              aria-label="${this.layoutMode === 'columns' ? 'Alternar para linhas' : 'Alternar para cards'}"
            >
              ${this.layoutMode === 'columns'
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3" y="4" width="18" height="4" rx="1"></rect>
                      <rect x="3" y="10" width="18" height="4" rx="1"></rect>
                      <rect x="3" y="16" width="18" height="4" rx="1"></rect>
                    </svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3" y="3" width="8" height="8" rx="1.5"></rect>
                      <rect x="13" y="3" width="8" height="8" rx="1.5"></rect>
                      <rect x="3" y="13" width="8" height="8" rx="1.5"></rect>
                      <rect x="13" y="13" width="8" height="8" rx="1.5"></rect>
                    </svg>`
      }
            </button>

            <button
              type="button"
              id="toggle-daily-orders-btn"
              class="btn-subtle-sm ${this.isDailyOrdersOpen ? 'is-active' : ''}"
              title="${this.isDailyOrdersOpen ? 'Ocultar pedidos do dia' : 'Mostrar pedidos do dia'}"
            >
              Pedidos
            </button>
          </div>
        </div>
      </div>

      <div class="routes-layout-split">
        <div class="routes-board-shell">
          ${hasSelectedDate
        ? `<div class="routes-board-scroll ${this.layoutMode === 'columns' ? 'is-columns-layout' : 'is-matrix-grid'}">
                ${matrixHeaderHtml}
                ${bodyRows}
                <button
                  type="button"
                  id="add-row-btn"
                  class="board-add-driver-card"
                  title="Adicionar novo motorista à matriz"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                  </svg>
                  <span>Adicionar motorista</span>
                </button>
              </div>`
        : `<div class="matrix-empty-date-state">
                <div class="matrix-empty-date-placeholder" aria-label="Selecione uma data para começar">
                  <svg class="matrix-empty-date-icon" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="18" rx="2.5" ry="2.5"></rect>
                    <line x1="16" y1="2" x2="16" y2="6"></line>
                    <line x1="8" y1="2" x2="8" y2="6"></line>
                    <line x1="3" y1="10" x2="21" y2="10"></line>
                  </svg>
                  <span class="matrix-empty-date-text">Selecione uma data para começar</span>
                </div>
              </div>`
      }
        </div>
        ${this.isDailyOrdersOpen ? '<div id="daily-orders-resizer" class="panel-resizer" title="Arraste para redimensionar"></div>' : ''}
        ${this.isDailyOrdersOpen ? this.renderDailyOrdersPanel() : ''}
      </div>
      ${hasSelectedDate ? this.renderDailySummaryFooter() : ''}
    `;

    const nextScroll = this.container.querySelector<HTMLElement>('.routes-board-scroll');
    this.boardScrollResizeObserver?.disconnect();
    this.boardScrollResizeObserver = null;
    if (nextScroll) {
      nextScroll.style.setProperty('--matrix-stop-count', String(matrixStopColumns));
      const syncClientWidth = (): void => {
        nextScroll.style.setProperty(
          '--matrix-client-w',
          `${nextScroll.clientWidth}px`
        );
      };
      syncClientWidth();
      this.boardScrollResizeObserver = new ResizeObserver(syncClientWidth);
      this.boardScrollResizeObserver.observe(nextScroll);
      nextScroll.scrollTop = savedScrollTop;
      nextScroll.scrollLeft = savedScrollLeft;
    }

    if (savedTrackScrolls.size > 0) {
      this.container
        .querySelectorAll<HTMLElement>('.chips-track[data-drop-row]')
        .forEach((track) => {
          const rowId = track.dataset.dropRow;
          const saved = rowId ? savedTrackScrolls.get(rowId) : undefined;
          if (saved) {
            track.scrollTop = saved.top;
            track.scrollLeft = saved.left;
          }
        });
    }

    if (animateChips) {
      this.flipAnimator.play(this.container, 460);
    }

    this.setupDailyOrdersResizer();
    this.bindDomEvents();
    this.applyStoreSearchFilter();
  }

  private setupDailyOrdersResizer(): void {
    const panel = this.container.querySelector<HTMLElement>('.daily-orders-panel');
    const handle = document.getElementById('daily-orders-resizer');
    if (!panel || !handle) {
      this.dailyOrdersResizer = null;
      return;
    }

    this.dailyOrdersResizer = new PanelResizer({
      handle,
      target: panel,
      direction: 'left',
      minWidth: 220,
      maxWidth: () => Math.max(280, Math.floor(this.container.clientWidth * 0.45)),
      storageKey: 'rumo:daily-orders-width',
    });
    this.dailyOrdersResizer.applySavedWidth();
  }

  private focusRowCardInView(rowId: string): void {
    const scrollToCard = (): void => {
      const card = this.container.querySelector<HTMLElement>(
        `[data-row-block="${rowId}"]`
      );
      card?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'nearest',
      });
    };

    window.requestAnimationFrame(scrollToCard);
    window.setTimeout(scrollToCard, 250);
  }

  private renderDailySummaryFooter(): string {
    return `
      <footer id="matrix-summary-footer" class="matrix-summary-footer" aria-label="Resumo geral das rotas do dia">
        ${this.buildDailySummaryFooterInnerHtml()}
      </footer>
    `;
  }

  private updateSummaryFooterInPlace(): void {
    const footer = document.getElementById('matrix-summary-footer');
    if (footer) {
      footer.innerHTML = this.buildDailySummaryFooterInnerHtml();
    }
  }

  private buildDailySummaryFooterInnerHtml(): string {
    let activeRoutes = 0;
    let totalStops = 0;
    let totalWeightKg = 0;
    let totalDistanceKm = 0;
    let totalDieselCost = 0;
    let totalTrafficLights = 0;
    let totalWaitMinutes = 0;
    let maxFinishMinutes = -1;
    let latestFinishClock = '';

    for (const row of this.rows) {
      const entries = row.getFilledEntries();
      if (entries.length > 0) {
        activeRoutes += 1;
        totalStops += entries.length;
        for (const entry of entries) {
          if (entry.weightKg && entry.weightKg > 0) {
            totalWeightKg += entry.weightKg;
          }
        }
      }

      const metric = this.rowMetrics[row.id];
      if (!metric || entries.length === 0) continue;

      totalDistanceKm += metric.totalDistanceKm;
      totalDieselCost += metric.estimatedDieselCost;
      totalTrafficLights += metric.estimatedTrafficLights;
      totalWaitMinutes += metric.totalWaitMinutes ?? 0;

      const finishMins = this.parseClockMinutes(metric.estimatedFinishTime);
      if (finishMins > maxFinishMinutes) {
        maxFinishMinutes = finishMins;
        latestFinishClock = metric.estimatedFinishTime;
      }
    }

    const dieselFormatted = totalDieselCost.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const distanceFormatted = totalDistanceKm.toLocaleString('pt-BR', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    const weightFormatted = Math.round(totalWeightKg).toLocaleString('pt-BR');
    const waitBadge =
      totalWaitMinutes >= 5
        ? `<span class="footer-wait-pill" title="Tempo total somado aguardando abertura de lojas">Espera ${this.formatCompactDuration(totalWaitMinutes)}</span>`
        : '';

    return `
      <div class="matrix-footer-left">
        <span class="footer-section-tag">Resumo do dia</span>
        <div class="matrix-footer-metrics">
          <div class="footer-kpi">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="1" y="3" width="15" height="13" rx="2"></rect>
              <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
              <circle cx="5.5" cy="18.5" r="2.5"></circle>
              <circle cx="18.5" cy="18.5" r="2.5"></circle>
            </svg>
            <strong class="footer-kpi-value">${activeRoutes}</strong>
            <span class="footer-kpi-label">${activeRoutes === 1 ? 'carro' : 'carros'}</span>
          </div>
          <span class="footer-kpi-dot" aria-hidden="true"></span>
          <div class="footer-kpi">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 9l2-5h14l2 5"></path>
              <path d="M5 12v8h14v-8"></path>
            </svg>
            <strong class="footer-kpi-value">${totalStops}</strong>
            <span class="footer-kpi-label">${totalStops === 1 ? 'loja' : 'lojas'}</span>
          </div>
          <span class="footer-kpi-dot" aria-hidden="true"></span>
          <div class="footer-kpi">
            <strong class="footer-kpi-value">${weightFormatted} <small>kg</small></strong>
          </div>
          <span class="footer-kpi-dot" aria-hidden="true"></span>
          <div class="footer-kpi">
            <strong class="footer-kpi-value">${distanceFormatted} <small>km</small></strong>
          </div>
          <span class="footer-kpi-dot" aria-hidden="true"></span>
          <div class="footer-kpi">
            <strong class="footer-kpi-value footer-kpi-accent"><small>R$</small> ${dieselFormatted}</strong>
          </div>
          <span class="footer-kpi-dot" aria-hidden="true"></span>
          <div class="footer-kpi">
            <strong class="footer-kpi-value">~${totalTrafficLights.toLocaleString('pt-BR')}</strong>
            <span class="footer-kpi-label">faróis</span>
          </div>
        </div>
      </div>

      <div class="matrix-footer-right">
        ${waitBadge}
        <div class="footer-finish-pill" title="Último horário previsto de encerramento entre as rotas do dia">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10"></circle>
            <polyline points="12 6 12 12 16 14"></polyline>
          </svg>
          <span>Término</span>
          <strong>${latestFinishClock || '—'}</strong>
        </div>
      </div>
    `;
  }

  private parseClockMinutes(clock: string): number {
    const match = clock.match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return -1;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  private formatCompactDuration(minutes: number): string {
    const rounded = Math.round(minutes);
    const h = Math.floor(rounded / 60);
    const m = rounded % 60;
    return h > 0 ? `${h}h ${m}m` : `${m} min`;
  }

  private renderDailyOrdersPanel(): string {
    const resolvedOrders = this.dailyOrders
      .map((order) => {
        const store = this.stores.find((s) => s.id === order.storeId);
        return store ? { store, weightKg: order.weightKg } : null;
      })
      .filter((item): item is { store: Store; weightKg: number } => Boolean(item))
      .sort((a, b) => b.weightKg - a.weightKg);

    const totalKg = resolvedOrders.reduce((sum, o) => sum + o.weightKg, 0);
    const totalStores = this.stores.length;
    const assignedStoreIds = new Set(
      this.rows.flatMap((row) => row.getFilledStoreIds())
    );

    const listHtml =
      resolvedOrders.length === 0
        ? `
          <div class="daily-orders-empty">
            <strong>Nenhum pedido simulado</strong>
            <p>Clique em <b>Simular</b> para sortear as lojas e pesos do dia.</p>
          </div>
        `
        : resolvedOrders
          .map(({ store, weightKg }) => {
            const isAssigned = assignedStoreIds.has(store.id);
            const receiving = store.receivingStartTime
              ? `<span class="daily-order-time">${this.escapeHtml(store.receivingStartTime)}</span>`
              : '';
            return `
                <li
                  class="daily-order-item daily-order-chip ${isAssigned ? 'is-assigned' : ''}"
                  data-daily-store-id="${store.id}"
                  data-daily-weight="${weightKg}"
                  title="${isAssigned ? 'Loja já alocada em um motorista (arraste para adicionar novamente)' : 'Arraste para um motorista'}"
                >
                  <div class="daily-order-info">
                    <strong class="daily-order-name">${this.escapeHtml(store.name)}</strong>
                    ${receiving}
                  </div>
                  <span class="daily-order-weight">${weightKg} kg</span>
                </li>
              `;
          })
          .join('');

    return `
      <aside class="daily-orders-panel" aria-label="Pedidos do dia">
        <div class="daily-orders-header">
          <div class="daily-orders-title-row">
            <h3>Pedidos do Dia</h3>
            <div class="daily-orders-title-actions">
              <span class="stops-count">${resolvedOrders.length}/${totalStores}</span>
              <button
                type="button"
                id="close-daily-orders-btn"
                class="map-close-btn"
                title="Fechar pedidos do dia"
                aria-label="Fechar pedidos do dia"
              >
                &times;
              </button>
            </div>
          </div>
          <div class="daily-orders-header-meta">
            <span class="daily-orders-total">
              Total: <strong>${totalKg.toLocaleString('pt-BR')} kg</strong>
            </span>
          </div>
        </div>

        <div class="daily-orders-actions">
          <button
            type="button"
            id="simulate-daily-orders-btn"
            class="btn-outline daily-orders-sim-btn"
            title="Simular lojas com pedido e pesos aleatórios (45% a 100%)"
          >
            Simular
          </button>
          <button
            type="button"
            id="view-daily-orders-map-btn"
            class="btn-outline daily-orders-sim-btn"
            title="Ver todas as lojas do dia no mapa sem rota"
          >
            Ver no mapa
          </button>
        </div>

        <ul class="daily-orders-list">${listHtml}</ul>
      </aside>
    `;
  }

  private computeWeightRange(): { min: number; max: number } {
    let min = Infinity;
    let max = 0;

    for (const row of this.rows) {
      for (const entry of row.getFilledEntries()) {
        if (entry.weightKg !== null && entry.weightKg > 0) {
          if (entry.weightKg < min) min = entry.weightKg;
          if (entry.weightKg > max) max = entry.weightKg;
        }
      }
    }

    return min === Infinity ? { min: 0, max: 0 } : { min, max };
  }

  private computeMatrixStopColumns(): number {
    const maxFilled = this.rows.reduce(
      (max, row) => Math.max(max, row.getFilledStoreIds().length),
      0
    );
    return Math.max(4, maxFilled + 1);
  }

  private renderMatrixGridHeader(stopColumns: number): string {
    const stopHeaders = Array.from(
      { length: stopColumns },
      (_, idx) => `<div class="matrix-grid-head-cell">Parada ${idx + 1}</div>`
    ).join('');

    return `
      <div class="matrix-grid-header" role="row">
        <div class="matrix-grid-head-driver">
          <span class="matrix-grid-head-index">#</span>
          <span class="matrix-grid-head-driver-label">Motorista</span>
          <span class="matrix-grid-head-info">Resumo</span>
        </div>
        <div class="matrix-grid-head-stops">${stopHeaders}</div>
      </div>
    `;
  }

  private computeStoreTotalCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const row of this.rows) {
      for (const storeId of row.getFilledStoreIds()) {
        counts.set(storeId, (counts.get(storeId) ?? 0) + 1);
      }
    }
    return counts;
  }

  private renderRow(
    row: DriverRouteAssignment,
    rowIndex: number,
    weightRange: { min: number; max: number },
    storeOccurrences: Map<string, number> = new Map(),
    matrixStopColumns = 6,
    storeTotalCounts: ReadonlyMap<string, number> = new Map()
  ): string {
    const isActive = row.id === this.activeRowId;
    const isThinking = this.optimizingRowIds.has(row.id);
    const isSettled = this.recentlySettledRowIds.has(row.id);
    const isComparisonOpen = this.expandedComparisonRowIds.has(row.id);
    const isOptimizeOpen = this.optimizePopoverRowId === row.id && !isThinking;
    const driver = this.drivers.find((d) => d.id === row.driverId);
    const historicalDriverName = this.historicalDriverNames[row.id];
    const driverLabel =
      (this.loadedItineraryDate ? historicalDriverName : undefined) ??
      driver?.name ??
      historicalDriverName ??
      'Selecionar motorista...';
    const hasAssignedDriver = Boolean(driver || historicalDriverName);
    const metrics = this.rowMetrics[row.id];
    const totalWeightKg = row.getTotalWeightKg();
    const capacityKg = driver ? driver.truckProfile.getCapacityKg() : null;
    const isOverloaded = capacityKg !== null && totalWeightKg > capacityKg;
    const usageRatio = capacityKg && capacityKg > 0 ? totalWeightKg / capacityKg : 0;
    const barStateClass = isOverloaded
      ? 'is-overloaded'
      : usageRatio >= 0.85
        ? 'is-high'
        : '';

    const kmText = metrics
      ? `${metrics.totalDistanceKm.toFixed(1)} km`
      : isThinking
        ? '0.0 km'
        : '—';
    const etaText = metrics?.estimatedFinishTime
      ? metrics.estimatedFinishTime
      : isThinking
        ? '00:00'
        : '—';
    const kgText =
      totalWeightKg > 0
        ? `${Math.round(totalWeightKg).toLocaleString('pt-BR')} kg`
        : isThinking
          ? '0 kg'
          : '—';
    const costText = metrics
      ? `R$ ${metrics.estimatedDieselCost.toFixed(2).replace('.', ',')}`
      : isThinking
        ? 'R$ 0,00'
        : '—';

    const isMetricUpdated = this.recentlyUpdatedMetricRowIds.has(row.id);
    const infoColumnHtml = `
      <div
        class="matrix-info-col ${this.layoutMode === 'columns' ? 'is-cards-info' : ''} ${isThinking ? 'is-ai-active' : ''} ${isMetricUpdated ? 'is-metric-updated' : ''}"
        data-info-row="${row.id}"
      >
        <div class="matrix-info-grid">
          <span class="matrix-info-item" title="Distância total">
            <svg class="matrix-info-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="6" cy="19" r="3"></circle>
              <path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"></path>
              <circle cx="18" cy="5" r="3"></circle>
            </svg>
            <span class="matrix-info-val" data-live-km="${row.id}">${kmText}</span>
          </span>
          <span class="matrix-info-item" title="Hora estimada de chegada/retorno">
            <svg class="matrix-info-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9"></circle>
              <polyline points="12 7 12 12 15.5 14"></polyline>
            </svg>
            <span class="matrix-info-val" data-live-eta="${row.id}">${this.escapeHtml(etaText)}</span>
          </span>
          <span class="matrix-info-item ${barStateClass}" title="${capacityKg ? `Carga: ${totalWeightKg} / ${capacityKg} kg (${Math.round(usageRatio * 100)}%)` : 'Peso total'}">
            <svg class="matrix-info-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="5" r="2.5"></circle>
              <path d="M6.5 8h11l1.5 11H5L6.5 8z"></path>
            </svg>
            <span class="matrix-info-val" data-live-kg="${row.id}">${kgText}</span>
          </span>
          <span class="matrix-info-item" title="Custo estimado de diesel">
            <svg class="matrix-info-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9"></circle>
              <path d="M14.5 9.5a2.5 2.5 0 0 0-2.5-1.5c-1.4 0-2.5.8-2.5 2s1.1 1.7 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2a2.5 2.5 0 0 1-2.5-1.5"></path>
              <line x1="12" y1="6.5" x2="12" y2="17.5"></line>
            </svg>
            <span class="matrix-info-val" data-live-cost="${row.id}">${costText}</span>
          </span>
        </div>
      </div>
    `;

    const filledEntries = row.getFilledEntries();
    const chipsHtml = filledEntries
      .map(({ storeId, weightKg }, index) => {
        const store = this.stores.find((s) => s.id === storeId);
        const historicalStoreName = this.historicalStoreNames[storeId];
        const storeName =
          (this.loadedItineraryDate ? historicalStoreName : undefined) ??
          store?.name ??
          historicalStoreName;
        if (!storeName) return '';
        const storeAddress = store?.address ?? '';
        const occurrence = storeOccurrences.get(storeId) ?? 0;
        storeOccurrences.set(storeId, occurrence + 1);
        const weight = weightKg !== null && weightKg > 0 ? weightKg : 0;
        const { percent, levelClass } = this.computeWeightIndicator(
          weight,
          weightRange
        );
        const weightTooltip =
          weight > 0 ? `${weight} kg` : 'Sem peso';
        const totalStoreCount = storeTotalCounts.get(storeId) ?? 1;
        const isDuplicate = totalStoreCount > 1;
        const duplicateIconHtml = isDuplicate
          ? `<span class="chip-duplicate-icon" title="Loja duplicada no itinerário (${totalStoreCount}x)" aria-label="Loja duplicada (${totalStoreCount}x)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                <line x1="12" y1="9" x2="12" y2="13"></line>
                <line x1="12" y1="17" x2="12.01" y2="17"></line>
              </svg>
            </span>`
          : '';
        return `
          <div
            class="store-chip ${isDuplicate ? 'is-duplicate-store' : ''}"
            data-chip-key="${storeId}#${occurrence}"
            data-chip-row="${row.id}"
            data-chip-index="${index}"
            data-store-search-text="${this.escapeHtml(`${storeName} ${storeAddress}`.toLowerCase())}"
          >
            <span class="chip-num">${index + 1}</span>
            <span class="chip-label">${this.escapeHtml(storeName)}</span>
            ${duplicateIconHtml}
            <button
              type="button"
              class="chip-weight-meter ${levelClass}"
              data-edit-weight-row="${row.id}"
              data-edit-weight-index="${index}"
              data-edit-weight-val="${weight > 0 ? weight : ''}"
              data-weight-tooltip="${this.escapeHtml(weightTooltip)}"
              aria-label="Peso: ${this.escapeHtml(weightTooltip)}"
            >
              <span class="chip-weight-track">
                <i style="width:${percent}%"></i>
              </span>
            </button>
            <button
              type="button"
              class="chip-remove"
              data-remove-chip-row="${row.id}"
              data-remove-chip-index="${index}"
              title="Remover loja"
            >
              &times;
            </button>
          </div>`;
      })
      .join('');

    const actionButtons = isThinking
      ? `<span class="row-thinking-badge is-style-07" title="IA otimizando esta rota...">
          <span class="ai-eq-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
          <span>Otimizando</span>
        </span>`
      : `<button
          type="button"
          class="row-map-btn ${isActive ? 'is-open' : ''}"
          data-open-map-row="${row.id}"
          title="Ver rota no mapa"
          aria-label="Ver rota no mapa"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon>
            <line x1="8" y1="2" x2="8" y2="18"></line>
            <line x1="16" y1="6" x2="16" y2="22"></line>
          </svg>
        </button>
        <button
          type="button"
          class="row-compare-btn ${isComparisonOpen ? 'is-open' : ''}"
          data-toggle-compare="${row.id}"
          title="Ver comparativo de km, diesel e horários"
          aria-label="Comparativo da rota"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="20" x2="18" y2="10"></line>
            <line x1="12" y1="20" x2="12" y2="4"></line>
            <line x1="6" y1="20" x2="6" y2="14"></line>
          </svg>
        </button>
        <button
          type="button"
          class="row-ai-btn ${isOptimizeOpen ? 'is-open' : ''}"
          data-optimize-row="${row.id}"
          title="Configurar e otimizar esta rota com IA"
          aria-label="Otimizar rota com IA"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" />
          </svg>
        </button>
        <button
          type="button"
          class="row-delete-btn"
          data-remove-row="${row.id}"
          title="Remover linha"
          aria-label="Remover linha"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
            <path d="M10 11v6"></path>
            <path d="M14 11v6"></path>
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
          </svg>
        </button>`;

    const comparisonDrawer = this.renderComparisonMatrix(
      row.id,
      driverLabel,
      metrics,
      this.rowTrials[row.id] ?? []
    );

    return `
      <div
        class="route-row-block ${isActive ? 'is-active' : ''} ${isComparisonOpen ? 'is-expanded' : ''}"
        data-row-index="${rowIndex}"
        data-row-block="${row.id}"
        data-driver-search-text="${this.escapeHtml(driverLabel.toLowerCase())}"
      >
        <div
          class="route-row ${isActive ? 'is-active' : ''} ${isThinking ? 'is-thinking' : ''} ${isSettled ? 'is-settled' : ''}"
          data-row-container="${row.id}"
        >
          <div class="route-row-driver">
            <span
              class="row-drag-handle ${isSettled ? 'is-settled' : ''}"
              data-row-drag-index="${rowIndex}"
              title="${isSettled ? 'Análise concluída' : 'Arraste para reordenar'}"
              aria-label="Arrastar card do motorista"
            >
              <svg class="drag-dots-icon" width="11" height="16" viewBox="0 0 12 16" fill="currentColor">
                <circle cx="3.5" cy="3.5" r="1.25" />
                <circle cx="8.5" cy="3.5" r="1.25" />
                <circle cx="3.5" cy="8" r="1.25" />
                <circle cx="8.5" cy="8" r="1.25" />
                <circle cx="3.5" cy="12.5" r="1.25" />
                <circle cx="8.5" cy="12.5" r="1.25" />
              </svg>
              <svg class="settled-check-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </span>
            ${this.layoutMode === 'rows'
        ? `<div class="matrix-row-index-cell" aria-label="Motorista ${rowIndex + 1}">${rowIndex + 1}</div>`
        : ''
      }
            <div class="driver-column-body">
              <div class="driver-header-row">
                ${this.layoutMode === 'columns'
        ? `<span class="driver-grid-index" aria-label="Motorista ${rowIndex + 1}">${rowIndex + 1}</span>`
        : ''
      }
                <button
                  type="button"
                  class="driver-select-btn ${hasAssignedDriver ? 'has-value' : 'is-empty'}"
                  data-driver-row-id="${row.id}"
                >
                  <span class="cell-text">${this.escapeHtml(driverLabel)}</span>
                  <svg class="cell-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
                    <polyline points="6 9 12 15 18 9"></polyline>
                  </svg>
                </button>
                <div class="row-actions-group">${actionButtons}</div>
              </div>
              ${this.layoutMode === 'columns' ? infoColumnHtml : ''}
            </div>
            ${this.layoutMode === 'rows' ? infoColumnHtml : ''}
          </div>

          <div class="chips-track" data-drop-row="${row.id}">
            ${chipsHtml}
            <button
              type="button"
              class="add-chip-btn"
              data-add-store-row="${row.id}"
              title="Adicionar loja"
            >
              + Loja
            </button>
            ${this.layoutMode === 'rows'
        ? Array.from(
            {
              length: Math.max(
                0,
                matrixStopColumns - filledEntries.length - 1
              ),
            },
            () => '<div class="matrix-empty-cell" aria-hidden="true"></div>'
          ).join('')
        : ''
      }
          </div>
        </div>
        <div class="drawer-collapse-wrap ${isComparisonOpen ? 'is-open' : ''}" data-drawer-wrap="${row.id}">
          <div class="drawer-collapse-inner">
            ${comparisonDrawer}
          </div>
        </div>
      </div>
    `;
  }

  private loadLayoutMode(): 'rows' | 'columns' {
    try {
      return window.localStorage.getItem('rumo:matrix-layout') === 'columns'
        ? 'columns'
        : 'rows';
    } catch {
      return 'rows';
    }
  }

  private saveLayoutMode(): void {
    try {
      window.localStorage.setItem('rumo:matrix-layout', this.layoutMode);
    } catch {
      // Ignore storage quota errors
    }
  }

  private applyStoreSearchFilter(): void {
    const query = this.storeSearchQuery.trim().toLowerCase();
    const hasQuery = query.length > 0;

    this.container
      .querySelectorAll<HTMLElement>('.route-row-block')
      .forEach((block) => {
        const driverText = block.dataset.driverSearchText ?? '';
        const chips = Array.from(
          block.querySelectorAll<HTMLElement>('.store-chip')
        );

        let hasMatch = !hasQuery || driverText.includes(query);

        chips.forEach((chip) => {
          const text = chip.dataset.storeSearchText ?? '';
          const matched = hasQuery && text.includes(query);
          chip.classList.toggle('is-search-match', matched);
          chip.classList.toggle('is-search-dimmed', hasQuery && !matched);
          if (matched) hasMatch = true;
        });

        block.classList.toggle('is-search-hidden', hasQuery && !hasMatch);
      });

    this.container
      .querySelectorAll<HTMLElement>('.daily-order-item')
      .forEach((item) => {
        const nameText =
          item.querySelector('.daily-order-name')?.textContent?.toLowerCase() ??
          '';
        item.classList.toggle(
          'is-search-hidden',
          hasQuery && !nameText.includes(query)
        );
      });
  }

  private bindDomEvents(): void {
    const matrixSearchInput = document.getElementById(
      'matrix-store-search-input'
    ) as HTMLInputElement | null;
    matrixSearchInput?.addEventListener('input', () => {
      this.storeSearchQuery = matrixSearchInput.value;
      this.applyStoreSearchFilter();
    });
    matrixSearchInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && matrixSearchInput.value) {
        matrixSearchInput.value = '';
        this.storeSearchQuery = '';
        this.applyStoreSearchFilter();
      }
    });

    const dateInput = document.getElementById(
      'itinerary-date-input'
    ) as HTMLInputElement | null;
    dateInput?.addEventListener('change', () => {
      this.requestDateChange(dateInput.value, dateInput);
    });
    document
      .getElementById('previous-itinerary-day-btn')
      ?.addEventListener('click', () => this.shiftSelectedDate(-1, dateInput));
    document
      .getElementById('next-itinerary-day-btn')
      ?.addEventListener('click', () => this.shiftSelectedDate(1, dateInput));

    document.getElementById('save-itinerary-btn')?.addEventListener('click', () => {
      if (!this.selectedDate) return;
      this.eventBus.emit('itinerary:save-requested', { date: this.selectedDate });
    });

    document.getElementById('randomize-weights-btn')?.addEventListener('click', () => {
      this.eventBus.emit('matrix:randomize-weights-requested', undefined);
    });

    document.getElementById('add-row-btn')?.addEventListener('click', () => {
      this.eventBus.emit('matrix:row-add-requested', undefined);
    });

    document
      .getElementById('toolbar-optimize-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('optimize:modal-open-requested', undefined);
      });

    document
      .getElementById('view-day-stores-map-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('matrix:view-day-stores-map-requested', undefined);
      });

    document
      .getElementById('view-daily-orders-map-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('matrix:view-day-stores-map-requested', undefined);
      });

    document
      .getElementById('toggle-matrix-layout-btn')
      ?.addEventListener('click', () => {
        this.layoutMode = this.layoutMode === 'columns' ? 'rows' : 'columns';
        this.saveLayoutMode();
        this.render();
      });

    document
      .getElementById('toggle-daily-orders-btn')
      ?.addEventListener('click', () => {
        this.isDailyOrdersOpen = !this.isDailyOrdersOpen;
        this.render();
      });

    document
      .getElementById('close-daily-orders-btn')
      ?.addEventListener('click', () => {
        this.isDailyOrdersOpen = false;
        this.render();
      });

    document
      .getElementById('simulate-daily-orders-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('matrix:simulate-daily-orders-requested', undefined);
      });

    this.bindDriverTriggers();
    this.bindChipActions();
    this.bindDragAndDrop();
    this.bindRowDragAndDrop();
  }

  private shiftSelectedDate(
    offsetDays: number,
    dateInput: HTMLInputElement | null
  ): void {
    if (!this.selectedDate) {
      const todayIso = new Date().toISOString().slice(0, 10);
      this.requestDateChange(todayIso, dateInput);
      return;
    }
    const targetDate = new Date(`${this.selectedDate}T00:00:00Z`);
    targetDate.setUTCDate(targetDate.getUTCDate() + offsetDays);
    this.requestDateChange(targetDate.toISOString().slice(0, 10), dateInput);
  }

  private requestDateChange(
    targetDate: string,
    dateInput: HTMLInputElement | null
  ): void {
    if (!targetDate) {
      this.selectedDate = '';
      this.loadedItineraryDate = null;
      this.render();
      return;
    }
    if (targetDate === this.selectedDate) return;

    const currentDate = this.selectedDate;
    if (dateInput) dateInput.value = currentDate;
    this.eventBus.emit('matrix:date-change-requested', {
      currentDate,
      targetDate,
    });
  }

  private bindDriverTriggers(root: HTMLElement = this.container): void {
    root
      .querySelectorAll<HTMLButtonElement>('[data-driver-row-id]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.driverRowId;
          if (!rowId) return;

          const row = this.rows.find((r) => r.id === rowId);

          const liveAnchor =
            this.container.querySelector<HTMLElement>(
              `[data-driver-row-id="${rowId}"]`
            ) ?? button;

          const usedDriverIds = new Set(
            this.rows
              .map((r) => r.driverId)
              .filter((id): id is string => Boolean(id))
          );

          const options: SelectOption[] = this.drivers.map((driver) => {
            const isAlreadyUsed = usedDriverIds.has(driver.id);
            return {
              value: driver.id,
              label: driver.name,
              dimmed: isAlreadyUsed,
              subtitle: [
                isAlreadyUsed ? 'Já escalado' : '',
                driver.plate,
                `CNH ${driver.licenseCategory}`,
                `${driver.truckProfile.getCapacityKg()} kg`,
              ]
                .filter(Boolean)
                .join(' · '),
            };
          });

          this.dropdown.open({
            anchor: liveAnchor,
            options,
            selectedValue: row?.driverId ?? null,
            placeholder: 'Buscar motorista...',
            emptyText: 'Cadastre motoristas na aba Motoristas',
            onSelect: (driverId) => {
              delete this.historicalDriverNames[rowId];
              this.eventBus.emit('matrix:row-driver-changed', { rowId, driverId });
            },
          });
        });
      });

    root
      .querySelectorAll<HTMLButtonElement>('[data-open-map-row]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.openMapRow;
          if (rowId) {
            this.dropdown.close();
            this.closeRowOptimizePopover();
            this.closeOtherComparisonDrawers(rowId);
            this.eventBus.emit('matrix:row-selected', { rowId });
          }
        });
      });

    root
      .querySelectorAll<HTMLButtonElement>('[data-toggle-compare]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.toggleCompare;
          if (!rowId) return;

          const willOpen = !this.expandedComparisonRowIds.has(rowId);

          if (willOpen) {
            this.closeRowOptimizePopover();
            this.closeOtherComparisonDrawers(rowId);
            if (this.activeRowId && this.activeRowId !== rowId) {
              this.eventBus.emit('map:close-requested', undefined);
            }
            this.expandedComparisonRowIds.add(rowId);
          } else {
            this.expandedComparisonRowIds.delete(rowId);
          }

          const block = this.container.querySelector<HTMLElement>(
            `[data-row-block="${rowId}"]`
          );
          const wrap = block?.querySelector<HTMLElement>(
            `[data-drawer-wrap="${rowId}"]`
          );
          const toggleBtn = block?.querySelector<HTMLElement>('.row-compare-btn');

          block?.classList.toggle('is-expanded', willOpen);
          wrap?.classList.toggle('is-open', willOpen);
          toggleBtn?.classList.toggle('is-open', willOpen);
        });
      });

    root
      .querySelectorAll<HTMLElement>('[data-apply-trial-row]')
      .forEach((card) => {
        card.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = card.dataset.applyTrialRow;
          const trialId = card.dataset.applyTrialId;
          if (!rowId || !trialId) return;

          const trial = (this.rowTrials[rowId] ?? []).find(
            (t) => t.id === trialId
          );
          if (trial && !trial.isChosen) {
            this.eventBus.emit('matrix:apply-trial-requested', {
              rowId,
              storeIds: trial.storeIds,
            });
          }
        });
      });

    root
      .querySelectorAll<HTMLButtonElement>('[data-optimize-row]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.optimizeRow;
          if (!rowId) return;
          if (this.optimizePopoverRowId === rowId) {
            this.closeRowOptimizePopover();
          } else {
            this.openRowOptimizePopover(button, rowId);
          }
        });
      });

    root
      .querySelectorAll<HTMLButtonElement>('[data-remove-row]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.removeRow;
          if (rowId) {
            this.eventBus.emit('matrix:row-remove-requested', { rowId });
          }
        });
      });
  }

  private openRowOptimizePopover(anchor: HTMLElement, rowId: string): void {
    this.closeRowOptimizePopover();
    this.dropdown.close();
    this.closeWeightPopover();

    const row = this.rows.find((r) => r.id === rowId);
    const driver = row
      ? this.drivers.find((d) => d.id === row.driverId)
      : undefined;
    const driverLabel =
      (this.loadedItineraryDate ? this.historicalDriverNames[rowId] : undefined) ??
      driver?.name ??
      this.historicalDriverNames[rowId] ??
      'Motorista';

    const priorityOptionsHtml = PRIORITY_OPTIONS.map(
      (opt) =>
        `<option value="${opt.value}" ${this.optimizationPriority === opt.value ? 'selected' : ''}>${opt.label}</option>`
    ).join('');

    const popover = document.createElement('div');
    popover.className = 'optimize-popover is-row-optimize-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', `Otimizar rota de ${driverLabel}`);
    popover.innerHTML = `
      <header class="optimize-popover-header">
        <div class="optimize-popover-title">
          <strong>Otimizar Rota</strong>
          <span>${this.escapeHtml(driverLabel)}</span>
        </div>
        <button type="button" class="map-close-btn" data-row-opt-close title="Fechar" aria-label="Fechar">
          &times;
        </button>
      </header>

      <div class="optimize-popover-body">
        <label class="optimize-popover-field">
          <span class="optimize-sub-label">Prioridade</span>
          <select class="toolbar-priority-select optimize-popover-select" data-row-opt-priority>
            ${priorityOptionsHtml}
          </select>
        </label>

        <div class="optimize-thinking-box">
          <div class="optimize-thinking-head">
            <span class="optimize-sub-label">Nível de pensamento</span>
            <span class="optimize-thinking-pill" data-row-opt-pill>
              ${this.thinkingEffort}/5 · ${THINKING_LEVEL_META[this.thinkingEffort].label}
            </span>
          </div>
          <input
            class="optimize-thinking-slider"
            type="range"
            min="1"
            max="5"
            step="1"
            value="${this.thinkingEffort}"
            data-row-opt-thinking
            style="--slider-pct: ${((this.thinkingEffort - 1) / 4) * 100}%"
          />
          <div class="optimize-thinking-ticks" aria-hidden="true">
            <span>Rápido</span>
            <span>Balanceado</span>
            <span>Máximo</span>
          </div>
          <span class="optimize-thinking-hint" data-row-opt-hint>
            ${THINKING_LEVEL_META[this.thinkingEffort].hint}
          </span>
        </div>

        <label class="optimize-toggle-row">
          <div class="optimize-toggle-copy">
            <strong>Respeitar horário das lojas</strong>
            <span>Atende primeiro quem abre mais cedo e evita espera</span>
          </div>
          <span class="optimize-switch">
            <input
              type="checkbox"
              data-row-opt-hours
              ${this.respectReceivingHours ? 'checked' : ''}
            />
            <span class="optimize-switch-track"></span>
          </span>
        </label>
      </div>

      <footer class="optimize-popover-footer is-single-action">
        <button type="button" class="btn-ai-sm optimize-popover-action-btn" data-row-opt-run>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" />
          </svg>
          Otimizar Rota
        </button>
      </footer>
    `;

    document.body.appendChild(popover);
    this.optimizePopoverEl = popover;
    this.optimizePopoverRowId = rowId;
    anchor.classList.add('is-open');

    const rect = anchor.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const margin = 12;
    let left = Math.round(rect.left - 24);
    let top = Math.round(rect.bottom + 8);
    if (left + popRect.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - popRect.width - margin);
    }
    if (left < margin) left = margin;
    if (top + popRect.height > window.innerHeight - margin) {
      top = Math.max(margin, Math.round(rect.top - popRect.height - 8));
    }
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;

    popover
      .querySelector('[data-row-opt-close]')
      ?.addEventListener('click', () => this.closeRowOptimizePopover());

    popover
      .querySelector<HTMLSelectElement>('[data-row-opt-priority]')
      ?.addEventListener('change', (e) => {
        const value = (e.currentTarget as HTMLSelectElement)
          .value as OptimizationPriority;
        this.optimizationPriority = value;
        this.suppressNextFlip = true;
        this.eventBus.emit('matrix:optimization-priority-changed', {
          priority: value,
        });
      });

    const slider = popover.querySelector<HTMLInputElement>(
      '[data-row-opt-thinking]'
    );
    slider?.addEventListener('input', () => {
      const level = Math.max(
        1,
        Math.min(5, Math.round(slider.valueAsNumber || 3))
      ) as ThinkingEffortLevel;
      this.thinkingEffort = level;
      slider.style.setProperty('--slider-pct', `${((level - 1) / 4) * 100}%`);
      const pill = popover.querySelector('[data-row-opt-pill]');
      if (pill) pill.textContent = `${level}/5 · ${THINKING_LEVEL_META[level].label}`;
      const hint = popover.querySelector('[data-row-opt-hint]');
      if (hint) hint.textContent = THINKING_LEVEL_META[level].hint;
    });
    slider?.addEventListener('change', () => {
      const level = Math.max(
        1,
        Math.min(5, Math.round(slider.valueAsNumber || 3))
      ) as ThinkingEffortLevel;
      this.suppressNextFlip = true;
      this.eventBus.emit('matrix:thinking-effort-changed', {
        thinkingEffort: level,
      });
    });

    popover
      .querySelector<HTMLInputElement>('[data-row-opt-hours]')
      ?.addEventListener('change', (e) => {
        const checked = (e.currentTarget as HTMLInputElement).checked;
        this.respectReceivingHours = checked;
        this.suppressNextFlip = true;
        this.eventBus.emit('matrix:respect-receiving-hours-changed', {
          respectReceivingHours: checked,
        });
      });

    popover
      .querySelector('[data-row-opt-run]')
      ?.addEventListener('click', () => {
        this.closeRowOptimizePopover();
        this.eventBus.emit('matrix:row-optimize-requested', { rowId });
      });

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') this.closeRowOptimizePopover();
    };
    const onOutsideMouseDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null;
      if (!target || !this.optimizePopoverEl) return;
      if (this.optimizePopoverEl.contains(target)) return;
      if (target.closest(`[data-optimize-row="${rowId}"]`)) return;
      this.closeRowOptimizePopover();
    };

    (popover as HTMLElement & { __cleanup?: () => void }).__cleanup = () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onOutsideMouseDown);
    };

    window.addEventListener('keydown', onKeyDown);
    window.setTimeout(() => {
      document.addEventListener('mousedown', onOutsideMouseDown);
    }, 0);
  }

  private closeRowOptimizePopover(): void {
    const prevRowId = this.optimizePopoverRowId;
    if (this.optimizePopoverEl) {
      const pop = this.optimizePopoverEl as HTMLElement & {
        __cleanup?: () => void;
      };
      pop.__cleanup?.();
      pop.remove();
      this.optimizePopoverEl = null;
    }
    this.optimizePopoverRowId = null;
    if (prevRowId) {
      this.container
        .querySelector(`[data-optimize-row="${prevRowId}"]`)
        ?.classList.remove('is-open');
    }
  }

  private closeOtherComparisonDrawers(exceptRowId?: string): void {
    if (this.expandedComparisonRowIds.size === 0) return;

    Array.from(this.expandedComparisonRowIds).forEach((openId) => {
      if (openId === exceptRowId) return;
      const prevBlock = this.container.querySelector<HTMLElement>(
        `[data-row-block="${openId}"]`
      );
      const prevWrap = prevBlock?.querySelector<HTMLElement>(
        `[data-drawer-wrap="${openId}"]`
      );
      const prevBtn = prevBlock?.querySelector<HTMLElement>('.row-compare-btn');
      prevBlock?.classList.remove('is-expanded');
      prevWrap?.classList.remove('is-open');
      prevBtn?.classList.remove('is-open');
      this.expandedComparisonRowIds.delete(openId);
    });
  }

  private bindChipActions(root: HTMLElement = this.container): void {
    root
      .querySelectorAll<HTMLButtonElement>('[data-add-store-row]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.addStoreRow;
          if (!rowId) return;

          const usedStoreIds = new Set(
            this.rows.flatMap((r) => r.getFilledStoreIds())
          );

          const options: SelectOption[] = this.stores.map((store) => {
            const isAlreadyUsed = usedStoreIds.has(store.id);
            return {
              value: store.id,
              label: store.name,
              dimmed: isAlreadyUsed,
              subtitle: [
                isAlreadyUsed ? 'Já na rota' : '',
                store.receivingStartTime ? `Recebe ${store.receivingStartTime}` : '',
                store.address,
              ]
                .filter(Boolean)
                .join(' · '),
            };
          });

          this.dropdown.open({
            anchor: button,
            options,
            selectedValue: null,
            placeholder: 'Buscar loja para adicionar...',
            emptyText: 'Cadastre lojas na aba Lojas',
            onSelect: (storeId) => {
              if (storeId) {
                this.suppressNextFlip = true;
                this.eventBus.emit('matrix:store-append-requested', {
                  rowId,
                  storeId,
                });
              }
            },
          });
        });
      });

    root
      .querySelectorAll<HTMLButtonElement>('.chip-weight-meter')
      .forEach((button) => {
        button.addEventListener('mousedown', (event) => event.stopPropagation());
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.editWeightRow;
          const storeIndex = Number(button.dataset.editWeightIndex);
          const currentVal = button.dataset.editWeightVal ?? '';
          if (!rowId || Number.isNaN(storeIndex)) return;
          this.openWeightPopover(button, rowId, storeIndex, currentVal);
        });
      });

    root
      .querySelectorAll<HTMLButtonElement>('[data-remove-chip-row]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const rowId = button.dataset.removeChipRow;
          const storeIndex = Number(button.dataset.removeChipIndex);
          if (rowId && !Number.isNaN(storeIndex)) {
            this.eventBus.emit('matrix:store-remove-requested', {
              rowId,
              storeIndex,
            });
          }
        });
      });
  }

  private bindDragAndDrop(root: HTMLElement = this.container): void {
    root
      .querySelectorAll<HTMLElement>('.store-chip')
      .forEach((chip) => {
        chip.addEventListener('mousedown', (event) => {
          if (event.button !== 0) return;
          if ((event.target as HTMLElement).closest('.chip-remove, .chip-weight-meter')) {
            return;
          }

          const rowId = chip.dataset.chipRow;
          const storeIndex = Number(chip.dataset.chipIndex);
          if (!rowId || Number.isNaN(storeIndex)) return;

          const rect = chip.getBoundingClientRect();
          event.preventDefault();
          this.dragState = {
            source: 'matrix',
            fromRowId: rowId,
            fromIndex: storeIndex,
            startX: event.clientX,
            startY: event.clientY,
            grabOffsetX: event.clientX - rect.left,
            grabOffsetY: event.clientY - rect.top,
            isDragging: false,
            sourceEl: chip,
            ghostEl: null,
            placeholderEl: null,
            targetRowId: null,
            targetIndex: null,
          };
        });
      });

    root
      .querySelectorAll<HTMLElement>('.daily-order-chip')
      .forEach((chip) => {
        chip.addEventListener('mousedown', (event) => {
          if (event.button !== 0) return;

          const storeId = chip.dataset.dailyStoreId;
          const weightVal = Number(chip.dataset.dailyWeight);
          if (!storeId) return;

          const rect = chip.getBoundingClientRect();
          event.preventDefault();
          this.dragState = {
            source: 'daily-order',
            fromRowId: '',
            fromIndex: -1,
            dailyStoreId: storeId,
            dailyWeightKg: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : null,
            startX: event.clientX,
            startY: event.clientY,
            grabOffsetX: event.clientX - rect.left,
            grabOffsetY: event.clientY - rect.top,
            isDragging: false,
            sourceEl: chip,
            ghostEl: null,
            placeholderEl: null,
            targetRowId: null,
            targetIndex: null,
          };
        });
      });
  }

  private registerGlobalPointerListeners(): void {
    window.addEventListener('mousemove', (event) => {
      if (this.dragState) {
        this.handlePointerMove(event);
      } else if (this.rowDragState) {
        this.handleRowPointerMove(event);
      }
    });

    window.addEventListener('mouseup', () => {
      if (this.dragState) {
        this.finishPointerDrag();
      } else if (this.rowDragState) {
        this.finishRowPointerDrag();
      }
    });
  }

  private bindRowDragAndDrop(root: HTMLElement = this.container): void {
    const startCardDrag = (
      event: MouseEvent,
      card: HTMLElement,
      fromIndex: number
    ): void => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const rect = card.getBoundingClientRect();
      this.rowDragState = {
        fromIndex,
        startX: event.clientX,
        startY: event.clientY,
        grabOffsetX: event.clientX - rect.left,
        grabOffsetY: event.clientY - rect.top,
        width: rect.width,
        isDragging: false,
        sourceEl: card,
        ghostEl: null,
        placeholderEl: null,
        targetIndex: fromIndex,
      };
    };

    root
      .querySelectorAll<HTMLElement>('.row-drag-handle')
      .forEach((handle) => {
        handle.addEventListener('mousedown', (event) => {
          const fromIndex = Number(handle.dataset.rowDragIndex);
          const card = handle.closest<HTMLElement>('.route-row-block');
          if (!card || Number.isNaN(fromIndex)) return;
          startCardDrag(event, card, fromIndex);
        });
      });

    if (this.layoutMode === 'columns') {
      const blocks = root.matches('.route-row-block')
        ? [root]
        : Array.from(root.querySelectorAll<HTMLElement>('.route-row-block'));

      blocks.forEach((card) => {
        card.addEventListener('mousedown', (event) => {
          const target = event.target as HTMLElement | null;
          if (
            target?.closest(
              'button, input, select, a, .store-chip, .drawer-collapse-wrap'
            )
          ) {
            return;
          }
          const fromIndex = Number(card.dataset.rowIndex);
          if (Number.isNaN(fromIndex)) return;
          startCardDrag(event, card, fromIndex);
        });
      });
    } else {
      root
        .querySelectorAll<HTMLElement>('.route-row-driver')
        .forEach((driverCell) => {
          driverCell.addEventListener('mousedown', (event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest('button, input, select, a')) return;
            const card = driverCell.closest<HTMLElement>('.route-row-block');
            if (!card) return;
            const fromIndex = Number(card.dataset.rowIndex);
            if (Number.isNaN(fromIndex)) return;
            startCardDrag(event, card, fromIndex);
          });
        });
    }
  }

  private handleRowPointerMove(event: MouseEvent): void {
    const state = this.rowDragState;
    if (!state) return;

    if (!state.isDragging) {
      const distance = Math.hypot(
        event.clientX - state.startX,
        event.clientY - state.startY
      );
      if (distance < 4) return;

      state.isDragging = true;
      document.body.classList.add('is-chip-dragging');
      this.dropdown.close();
      this.closeWeightPopover();

      const ghost = state.sourceEl.cloneNode(true) as HTMLElement;
      ghost.classList.add('row-card-ghost');
      ghost.style.width = `${state.width}px`;
      document.body.appendChild(ghost);
      state.ghostEl = ghost;

      const placeholder = document.createElement('div');
      placeholder.className = 'row-card-placeholder';
      placeholder.style.height = `${state.sourceEl.getBoundingClientRect().height}px`;
      state.placeholderEl = placeholder;

      state.sourceEl.parentElement?.insertBefore(placeholder, state.sourceEl);
      state.sourceEl.classList.add('is-row-drag-source-hidden');
    }

    if (state.ghostEl) {
      state.ghostEl.style.left = `${event.clientX - state.grabOffsetX}px`;
      state.ghostEl.style.top = `${event.clientY - state.grabOffsetY}px`;
    }

    const scrollContainer = this.container.querySelector<HTMLElement>(
      '.routes-board-scroll'
    );
    if (!scrollContainer || !state.placeholderEl) return;

    const cards = Array.from(
      scrollContainer.querySelectorAll<HTMLElement>(
        '.route-row-block:not(.is-row-drag-source-hidden):not(.is-search-hidden)'
      )
    );

    let insertIndex = cards.length;
    if (this.layoutMode === 'columns') {
      for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        const isAboveRow = event.clientY < rect.top;
        const isSameRowBeforeMid =
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom &&
          event.clientX < rect.left + rect.width / 2;

        if (isAboveRow || isSameRowBeforeMid) {
          insertIndex = i;
          break;
        }
      }
    } else {
      for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        if (event.clientY < rect.top + rect.height / 2) {
          insertIndex = i;
          break;
        }
      }
    }

    state.targetIndex = insertIndex;
    const addDriverEl = scrollContainer.querySelector<HTMLElement>('#add-row-btn');
    const referenceNode = cards[insertIndex] ?? addDriverEl ?? null;
    if (
      state.placeholderEl.parentElement !== scrollContainer ||
      state.placeholderEl.nextElementSibling !== referenceNode
    ) {
      if (referenceNode) {
        scrollContainer.insertBefore(state.placeholderEl, referenceNode);
      } else {
        scrollContainer.appendChild(state.placeholderEl);
      }
    }
  }

  private finishRowPointerDrag(): void {
    const state = this.rowDragState;
    this.rowDragState = null;
    if (!state) return;

    const shouldReorder = state.isDragging && state.fromIndex !== state.targetIndex;
    if (shouldReorder && state.placeholderEl) {
      state.placeholderEl.replaceWith(state.sourceEl);
    } else {
      state.placeholderEl?.remove();
    }

    state.sourceEl.classList.remove('is-row-drag-source-hidden');
    state.ghostEl?.remove();
    document.body.classList.remove('is-chip-dragging');

    if (!shouldReorder) return;

    this.suppressNextFlip = true;
    this.eventBus.emit('matrix:row-reorder-requested', {
      fromIndex: state.fromIndex,
      toIndex: state.targetIndex,
    });
  }

  private handlePointerMove(event: MouseEvent): void {
    const state = this.dragState;
    if (!state) return;

    if (!state.isDragging) {
      const distance = Math.hypot(
        event.clientX - state.startX,
        event.clientY - state.startY
      );
      if (distance < 5) return;

      state.isDragging = true;
      document.body.classList.add('is-chip-dragging');
      this.dropdown.close();

      const ghost = state.sourceEl.cloneNode(true) as HTMLElement;
      ghost.classList.add('store-chip-ghost');
      ghost.style.width = `${state.sourceEl.getBoundingClientRect().width}px`;
      document.body.appendChild(ghost);
      state.ghostEl = ghost;

      const placeholder = state.sourceEl.cloneNode(true) as HTMLElement;
      placeholder.classList.remove('store-chip', 'daily-order-chip', 'daily-order-item');
      placeholder.classList.add('store-chip-placeholder');
      state.placeholderEl = placeholder;

      if (state.source === 'matrix') {
        state.sourceEl.parentElement?.insertBefore(placeholder, state.sourceEl);
        state.sourceEl.classList.add('is-drag-source-hidden');
      }
    }

    if (state.ghostEl) {
      state.ghostEl.style.left = `${event.clientX - state.grabOffsetX}px`;
      state.ghostEl.style.top = `${event.clientY - state.grabOffsetY}px`;
    }

    this.updateDropTarget(event.clientX, event.clientY);
  }

  private updateDropTarget(clientX: number, clientY: number): void {
    const state = this.dragState;
    if (!state || !state.placeholderEl) return;

    const hovered = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const targetTrack = hovered?.closest<HTMLElement>('.chips-track');
    if (!targetTrack) return;

    const toRowId = targetTrack.dataset.dropRow;
    if (!toRowId) return;

    const visibleChips = Array.from(
      targetTrack.querySelectorAll<HTMLElement>('.store-chip:not(.is-drag-source-hidden)')
    );

    let insertBeforeEl: HTMLElement | null =
      targetTrack.querySelector<HTMLElement>('.add-chip-btn');
    let targetIndex = visibleChips.length;

    for (let i = 0; i < visibleChips.length; i++) {
      const rect = visibleChips[i].getBoundingClientRect();
      const shouldInsertBefore =
        this.layoutMode === 'columns'
          ? clientY < rect.top + rect.height / 2
          : clientY < rect.top ||
          (clientY >= rect.top &&
            clientY <= rect.bottom &&
            clientX < rect.left + rect.width / 2);

      if (shouldInsertBefore) {
        insertBeforeEl = visibleChips[i];
        targetIndex = i;
        break;
      }
    }

    if (state.placeholderEl.parentElement !== targetTrack || state.placeholderEl.nextElementSibling !== insertBeforeEl) {
      targetTrack.insertBefore(state.placeholderEl, insertBeforeEl);
    }

    state.targetRowId = toRowId;
    state.targetIndex = targetIndex;
  }

  private finishPointerDrag(): void {
    const state = this.dragState;
    this.dragState = null;
    if (!state) return;

    if (state.source === 'daily-order') {
      state.placeholderEl?.remove();
      state.ghostEl?.remove();
      document.body.classList.remove('is-chip-dragging');

      if (!state.isDragging && state.dailyStoreId) {
        this.keepDailyOrdersOpenOnNextMapOpen = true;
        this.eventBus.emit('matrix:daily-order-inspected', {
          storeId: state.dailyStoreId,
          weightKg: state.dailyWeightKg ?? null,
        });
        return;
      }

      if (
        !state.isDragging ||
        !state.dailyStoreId ||
        !state.targetRowId ||
        state.targetIndex === null
      ) {
        return;
      }

      this.suppressNextFlip = true;
      this.eventBus.emit('matrix:store-insert-requested', {
        rowId: state.targetRowId,
        storeId: state.dailyStoreId,
        index: state.targetIndex,
        weightKg: state.dailyWeightKg ?? null,
      });
      return;
    }

    const shouldMove =
      state.isDragging &&
      Boolean(state.targetRowId) &&
      state.targetIndex !== null &&
      !(
        state.fromRowId === state.targetRowId &&
        state.fromIndex === state.targetIndex
      );

    if (shouldMove && state.placeholderEl) {
      state.placeholderEl.replaceWith(state.sourceEl);
    } else {
      state.placeholderEl?.remove();
    }

    state.sourceEl.classList.remove('is-drag-source-hidden');
    state.ghostEl?.remove();
    document.body.classList.remove('is-chip-dragging');

    if (!state.isDragging) {
      this.closeOtherComparisonDrawers(state.fromRowId);
      this.eventBus.emit('matrix:store-inspected', {
        rowId: state.fromRowId,
        storeIndex: state.fromIndex,
      });
      return;
    }

    if (!shouldMove || !state.targetRowId || state.targetIndex === null) {
      return;
    }

    this.suppressNextFlip = true;
    this.eventBus.emit('matrix:store-move-requested', {
      fromRowId: state.fromRowId,
      fromIndex: state.fromIndex,
      toRowId: state.targetRowId,
      toIndex: state.targetIndex,
    });
  }

  private syncThinkingSimulations(): void {
    this.syncLiveMetricsTicker();

    const isFleetSimulation =
      this.redistributeAcrossDrivers && this.optimizingRowIds.size >= 2;

    if (isFleetSimulation) {
      this.thinkingTimers.forEach((timerId) => window.clearInterval(timerId));
      this.thinkingTimers.clear();

      if (this.fleetThinkingTimer === null) {
        this.fleetThinkingTimer = window.setInterval(() => {
          this.animateCrossDriverTransfer();
        }, 520);
        this.animateCrossDriverTransfer();
      }
      return;
    }

    if (this.fleetThinkingTimer !== null) {
      window.clearInterval(this.fleetThinkingTimer);
      this.fleetThinkingTimer = null;
    }

    this.thinkingTimers.forEach((timerId, rowId) => {
      if (!this.optimizingRowIds.has(rowId)) {
        window.clearInterval(timerId);
        this.thinkingTimers.delete(rowId);
      }
    });

    this.optimizingRowIds.forEach((rowId) => {
      if (this.thinkingTimers.has(rowId)) return;

      const timerId = window.setInterval(() => {
        this.animateCandidateRouteSwap(rowId);
      }, 480);

      this.thinkingTimers.set(rowId, timerId);
      this.animateCandidateRouteSwap(rowId);
    });
  }

  private syncLiveMetricsTicker(): void {
    if (this.optimizingRowIds.size === 0) {
      if (this.liveMetricsTimer !== null) {
        window.clearInterval(this.liveMetricsTimer);
        this.liveMetricsTimer = null;
      }
      this.liveMetricsState.clear();
      return;
    }

    this.liveMetricsState.forEach((_, rowId) => {
      if (!this.optimizingRowIds.has(rowId)) {
        this.liveMetricsState.delete(rowId);
      }
    });

    this.optimizingRowIds.forEach((rowId) => {
      if (this.liveMetricsState.has(rowId)) return;
      const row = this.rows.find((r) => r.id === rowId);
      const driver = row?.driverId
        ? this.drivers.find((d) => d.id === row.driverId)
        : undefined;
      const metrics = this.rowMetrics[rowId];
      const capKg = driver?.truckProfile.getCapacityKg() ?? 2000;
      const baseKg = row ? row.getTotalWeightKg() : 0;
      const seedKg =
        baseKg > 0 ? baseKg : Math.round(capKg * (0.42 + Math.random() * 0.36));
      const seedKm =
        metrics && metrics.totalDistanceKm > 0
          ? metrics.totalDistanceKm
          : 48 + Math.random() * 140;
      const seedCost =
        metrics && metrics.estimatedDieselCost > 0
          ? metrics.estimatedDieselCost
          : seedKm * 0.92;
      const seedEtaMin = 11 * 60 + 30 + Math.round(Math.random() * 180);
      this.liveMetricsState.set(rowId, {
        km: seedKm,
        cost: seedCost,
        kg: seedKg,
        etaMin: seedEtaMin,
        capKg,
        plate: driver?.plate ?? '',
      });
    });

    if (this.liveMetricsTimer === null) {
      this.tickLiveMetrics();
      this.liveMetricsTimer = window.setInterval(() => {
        this.tickLiveMetrics();
      }, 180);
    }
  }

  private tickLiveMetrics(): void {
    this.optimizingRowIds.forEach((rowId) => {
      const state = this.liveMetricsState.get(rowId);
      if (!state) return;

      const row = this.rows.find((r) => r.id === rowId);
      const realKg = row ? row.getTotalWeightKg() : 0;
      const kmDelta = (Math.random() - 0.52) * Math.max(4.5, state.km * 0.08);
      state.km = Math.max(12, state.km + kmDelta);
      state.cost = Math.max(10, state.km * (0.84 + Math.random() * 0.16));
      state.etaMin = Math.max(
        8 * 60,
        Math.min(19 * 60, state.etaMin + Math.round((Math.random() - 0.5) * 18))
      );

      if (realKg > 0) {
        const kgJitter = Math.round(
          (Math.random() - 0.5) * Math.max(40, realKg * 0.08)
        );
        state.kg = Math.max(80, Math.min(state.capKg, realKg + kgJitter));
      } else {
        const kgDelta = Math.round((Math.random() - 0.48) * 140);
        state.kg = Math.max(
          Math.round(state.capKg * 0.25),
          Math.min(Math.round(state.capKg * 0.96), state.kg + kgDelta)
        );
      }

      const hh = String(Math.floor(state.etaMin / 60)).padStart(2, '0');
      const mm = String(state.etaMin % 60).padStart(2, '0');

      const kmEl = this.container.querySelector<HTMLElement>(
        `[data-live-km="${rowId}"]`
      );
      if (kmEl) kmEl.textContent = `${state.km.toFixed(1)} km`;

      const etaEl = this.container.querySelector<HTMLElement>(
        `[data-live-eta="${rowId}"]`
      );
      if (etaEl) etaEl.textContent = `${hh}:${mm}`;

      const kgEl = this.container.querySelector<HTMLElement>(
        `[data-live-kg="${rowId}"]`
      );
      if (kgEl) kgEl.textContent = `${Math.round(state.kg).toLocaleString('pt-BR')} kg`;

      const costEl = this.container.querySelector<HTMLElement>(
        `[data-live-cost="${rowId}"]`
      );
      if (costEl) {
        costEl.textContent = `R$ ${state.cost.toFixed(2).replace('.', ',')}`;
      }
    });
  }

  private animateCrossDriverTransfer(): void {
    if (!this.redistributeAcrossDrivers || this.optimizingRowIds.size < 2) {
      return;
    }

    const activeTracks = Array.from(this.optimizingRowIds)
      .map((rowId) =>
        this.container.querySelector<HTMLElement>(
          `.chips-track[data-drop-row="${rowId}"]`
        )
      )
      .filter(
        (track): track is HTMLElement =>
          track !== null && track.querySelectorAll('.store-chip').length > 0
      );

    if (activeTracks.length < 2) return;

    const trackA = activeTracks[Math.floor(Math.random() * activeTracks.length)];
    const otherTracks = activeTracks.filter((t) => t !== trackA);
    const trackB = otherTracks[Math.floor(Math.random() * otherTracks.length)];

    const chipsA = Array.from(trackA.querySelectorAll<HTMLElement>('.store-chip'));
    const chipsB = Array.from(trackB.querySelectorAll<HTMLElement>('.store-chip'));
    if (chipsA.length === 0 || chipsB.length === 0) return;

    const chipA = chipsA[Math.floor(Math.random() * chipsA.length)];
    const chipB = chipsB[Math.floor(Math.random() * chipsB.length)];

    this.swapChipContentsWithSlotRoll(chipA, chipB);
  }

  private animateCandidateRouteSwap(rowId: string): void {
    if (!this.optimizingRowIds.has(rowId)) return;

    const track = this.container.querySelector<HTMLElement>(
      `.chips-track[data-drop-row="${rowId}"]`
    );
    if (!track) return;

    const chips = Array.from(track.querySelectorAll<HTMLElement>('.store-chip'));
    if (chips.length < 2) return;

    const firstIndex = Math.floor(Math.random() * chips.length);
    let secondIndex = Math.floor(Math.random() * chips.length);
    if (secondIndex === firstIndex) {
      secondIndex = (firstIndex + 1) % chips.length;
    }

    this.swapChipContentsWithSlotRoll(chips[firstIndex], chips[secondIndex]);
  }

  private swapChipContentsWithSlotRoll(
    chipA: HTMLElement,
    chipB: HTMLElement
  ): void {
    if (
      chipA.classList.contains('is-slot-rolling') ||
      chipB.classList.contains('is-slot-rolling')
    ) {
      return;
    }

    const labelA = chipA.querySelector('.chip-label')?.textContent ?? '';
    const labelB = chipB.querySelector('.chip-label')?.textContent ?? '';
    const barA = chipA.querySelector<HTMLElement>('.chip-weight-track i')?.style.width ?? '';
    const barB = chipB.querySelector<HTMLElement>('.chip-weight-track i')?.style.width ?? '';

    ChipFlipAnimator.rollChipInPlace(chipA, () => {
      const lbl = chipA.querySelector('.chip-label');
      if (lbl) lbl.textContent = labelB;
      const bar = chipA.querySelector<HTMLElement>('.chip-weight-track i');
      if (bar && barB) bar.style.width = barB;
    }, 0);

    ChipFlipAnimator.rollChipInPlace(chipB, () => {
      const lbl = chipB.querySelector('.chip-label');
      if (lbl) lbl.textContent = labelA;
      const bar = chipB.querySelector<HTMLElement>('.chip-weight-track i');
      if (bar && barA) bar.style.width = barA;
    }, 35);
  }

  private renderComparisonMatrix(
    rowId: string,
    driverLabel: string,
    metrics?: RowRouteMetrics,
    trials: ReadonlyArray<RouteTrialEntry> = []
  ): string {
    const ownerHeader = `
      <div class="drawer-owner-bar">
        <span class="drawer-owner-label">
          Alternativas · <strong>${this.escapeHtml(driverLabel)}</strong>
        </span>
        <button
          type="button"
          class="drawer-collapse-btn"
          data-toggle-compare="${rowId}"
          title="Recolher alternativas"
        >
          Recolher
        </button>
      </div>
    `;

    if (!metrics && trials.length === 0) {
      return `
        <div class="row-comparison-drawer">
          ${ownerHeader}
          <div class="trials-empty-bar">
            <span>Nenhuma alternativa calculada para este motorista.</span>
            <button type="button" class="trial-run-btn" data-optimize-row="${rowId}">
              Simular alternativas
            </button>
          </div>
        </div>
      `;
    }

    if (trials.length === 0 && metrics) {
      const row = this.rows.find((r) => r.id === rowId);
      const names = (row?.getFilledStoreIds() ?? [])
        .map((id) => this.stores.find((s) => s.id === id)?.name)
        .filter((n): n is string => Boolean(n));

      return `
        <div class="row-comparison-drawer">
          ${ownerHeader}
          <div class="trials-empty-bar">
            <div class="trials-current-summary">
              <strong>${metrics.totalDistanceKm.toFixed(1)} km</strong>
              <span class="summary-sep">·</span>
              <span>R$ ${metrics.estimatedDieselCost.toFixed(2).replace('.', ',')}</span>
              <span class="summary-sep">·</span>
              <span>${this.formatDuration(metrics.estimatedDurationMinutes)}</span>
              <span class="summary-sep">·</span>
              <span>~${metrics.estimatedTrafficLights} faróis</span>
              <span class="summary-sep">·</span>
              <span>término ${metrics.estimatedFinishTime}</span>
              ${names.length > 0 ? `<span class="summary-sep">—</span><span class="summary-Muted">${this.escapeHtml(names.join(' → '))}</span>` : ''}
            </div>
            <button type="button" class="trial-run-btn" data-optimize-row="${rowId}">
              Comparar rotas
            </button>
          </div>
        </div>
      `;
    }

    const bestKm = Math.min(...trials.map((t) => t.totalDistanceKm));

    const cardsHtml = trials
      .map((trial) => {
        const diesel = trial.estimatedDieselCost.toFixed(2).replace('.', ',');
        const showBest = trials.length > 1 && trial.isBest;
        const deltaKm = trial.totalDistanceKm - bestKm;
        const deltaTag =
          deltaKm >= 0.1
            ? `<span class="trial-delta">+${deltaKm.toFixed(1)} km</span>`
            : '';

        const stopsHtml = trial.storeNames
          .map((name) => `<span class="trial-stop-name">${this.escapeHtml(name)}</span>`)
          .join('<span class="trial-arrow">→</span>');

        const reasonHtml =
          trial.isBest && trial.bestReason
            ? `<span class="trial-best-reason">${this.escapeHtml(trial.bestReason)}</span>`
            : '';

        return `
          <div
            class="trial-option-card ${trial.isChosen ? 'is-selected' : ''}"
            data-apply-trial-row="${rowId}"
            data-apply-trial-id="${trial.id}"
            role="button"
            tabindex="0"
            title="${trial.isChosen ? 'Rota em uso' : 'Clique para usar esta rota'}"
          >
            <div class="trial-radio">
              <span class="trial-radio-dot"></span>
            </div>

            <div class="trial-option-body">
              <div class="trial-option-head">
                <span class="trial-strategy-name">${this.escapeHtml(trial.label)}</span>
                ${showBest ? '<span class="trial-best-pill">Melhor opção</span>' : ''}
                ${reasonHtml}
              </div>
              <div class="trial-stops-flow">${stopsHtml}</div>
            </div>

            <div class="trial-option-metrics">
              <div class="trial-metric-primary">
                ${deltaTag}
                <strong>${trial.totalDistanceKm.toFixed(1)} km</strong>
                <span class="trial-cost">R$ ${diesel}</span>
              </div>
              <div class="trial-metric-secondary">
                <span>${this.formatDuration(trial.estimatedDurationMinutes)}</span>
                <span>·</span>
                <span>~${trial.estimatedTrafficLights} faróis</span>
                <span>·</span>
                <span>chega ${trial.estimatedFinishTime}</span>
              </div>
            </div>
          </div>`;
      })
      .join('');

    return `
      <div class="row-comparison-drawer">
        ${ownerHeader}
        <div class="trials-cards-list">
          ${cardsHtml}
        </div>
      </div>
    `;
  }

  private formatDuration(totalMinutes: number): string {
    const rounded = Math.round(totalMinutes);
    const hours = Math.floor(rounded / 60);
    const minutes = rounded % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes} min`;
  }

  private computeWeightIndicator(
    weight: number,
    range: { min: number; max: number }
  ): { percent: number; levelClass: string } {
    if (weight <= 0 || range.max <= 0) {
      return { percent: 0, levelClass: 'is-empty' };
    }
    if (range.max === range.min) {
      return { percent: 65, levelClass: 'is-medium' };
    }

    const ratio = Math.max(
      0,
      Math.min(1, (weight - range.min) / (range.max - range.min))
    );
    const percent = Math.round(22 + ratio * 78);
    const levelClass =
      ratio >= 0.72 ? 'is-heavy' : ratio >= 0.35 ? 'is-medium' : 'is-light';

    return { percent, levelClass };
  }

  private openWeightPopover(
    anchor: HTMLElement,
    rowId: string,
    storeIndex: number,
    currentVal: string
  ): void {
    this.closeWeightPopover();

    const rect = anchor.getBoundingClientRect();
    const popover = document.createElement('div');
    popover.className = 'weight-edit-popover';
    popover.style.left = `${Math.min(rect.left, window.innerWidth - 150)}px`;
    popover.style.top = `${rect.bottom + 6}px`;
    popover.innerHTML = `
      <input
        type="text"
        inputmode="numeric"
        maxlength="5"
        class="weight-popover-input"
        value="${this.escapeHtml(currentVal)}"
        placeholder="0"
        aria-label="Peso em kg"
      />
      <span class="weight-popover-unit">kg</span>
    `;

    const input = popover.querySelector<HTMLInputElement>('.weight-popover-input');
    const commitAndClose = (): void => {
      const digits = (input?.value ?? '').replace(/\D/g, '').slice(0, 5);
      const parsed = digits ? Number(digits) : null;
      this.closeWeightPopover();
      this.eventBus.emit('matrix:store-weight-changed', {
        rowId,
        storeIndex,
        weightKg: parsed,
      });
      this.rows = this.rows.map((r) =>
        r.id === rowId ? r.withWeightAtFilledIndex(storeIndex, parsed) : r
      );
      this.render();
    };

    const handleOutside = (event: MouseEvent): void => {
      if (!popover.contains(event.target as Node)) {
        document.removeEventListener('mousedown', handleOutside);
        commitAndClose();
      }
    };

    input?.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '').slice(0, 5);
      if (input.value !== digits) input.value = digits;
    });

    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        document.removeEventListener('mousedown', handleOutside);
        commitAndClose();
      } else if (event.key === 'Escape') {
        document.removeEventListener('mousedown', handleOutside);
        this.closeWeightPopover();
      }
    });

    document.body.appendChild(popover);
    this.weightPopoverEl = popover;
    input?.focus();
    input?.select();

    window.setTimeout(() => {
      document.addEventListener('mousedown', handleOutside);
    }, 0);
  }

  private closeWeightPopover(): void {
    this.weightPopoverEl?.remove();
    this.weightPopoverEl = null;
  }

  private buildChipLayoutSignature(
    rows: ReadonlyArray<DriverRouteAssignment>
  ): string {
    return rows
      .map((row) => `${row.id}:${row.getFilledStoreIds().join(',')}`)
      .join('|');
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
