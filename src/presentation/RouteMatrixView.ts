import {
  AppEvents,
  RouteTrialEntry,
  RowRouteMetrics,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { Driver } from '../domain/models/Driver';
import { DriverRouteAssignment } from '../domain/models/DriverRouteAssignment';
import { Store } from '../domain/models/Store';
import { ChipFlipAnimator } from './components/ChipFlipAnimator';
import { SearchableDropdown, SelectOption } from './components/SearchableSelect';

interface PointerDragState {
  fromRowId: string;
  fromIndex: number;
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
  private rows: ReadonlyArray<DriverRouteAssignment> = [];
  private activeRowId: string | null = null;
  private optimizingRowIds = new Set<string>();
  private updatingMetricRowIds = new Set<string>();
  private recentlyUpdatedMetricRowIds = new Set<string>();
  private recentlySettledRowIds = new Set<string>();
  private expandedComparisonRowIds = new Set<string>();
  private rowMetrics: Record<string, RowRouteMetrics> = {};
  private rowTrials: Record<string, RouteTrialEntry[]> = {};
  private redistributeAcrossDrivers = false;
  private selectedDate = new Date().toISOString().slice(0, 10);
  private loadedItineraryDate: string | null = null;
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
    this.render();
    this.registerBusListeners();
    this.registerGlobalPointerListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.dropdown.close();
      this.closeWeightPopover();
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

        this.rows = rows;
        this.activeRowId = activeRowId;
        this.optimizingRowIds = nextOptimizing;
        this.updatingMetricRowIds = nextUpdatingMetrics;
        this.rowMetrics = rowMetrics;
        this.rowTrials = rowTrials;
        this.redistributeAcrossDrivers = redistributeAcrossDrivers;

        justFinished.forEach((id) => this.recentlySettledRowIds.add(id));
        justUpdatedMetrics.forEach((id) => this.recentlyUpdatedMetricRowIds.add(id));

        const patched = this.tryPatchNonOptimizingRows(
          prevOptimizing,
          chipsLayoutChanged
        );
        if (!patched) {
          this.render(chipsLayoutChanged);
        }
        this.syncThinkingSimulations();

        if (justFinished.length > 0) {
          window.setTimeout(() => {
            justFinished.forEach((id) => this.recentlySettledRowIds.delete(id));
            this.container
              .querySelectorAll('.route-row.is-settled')
              .forEach((el) => el.classList.remove('is-settled'));
          }, 900);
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

    this.eventBus.on('itinerary:loaded', ({ date }) => {
      this.selectedDate = date;
      this.loadedItineraryDate = date;
      this.render();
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

    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const stillOptimizing =
        prevOptimizing.has(row.id) && this.optimizingRowIds.has(row.id);

      // Leave still-optimizing cards untouched in the DOM so their animations never reset
      if (stillOptimizing) continue;

      const existingBlock = existingBlocks[i];
      const rowFlip = animateChips ? new ChipFlipAnimator() : null;
      rowFlip?.capture(existingBlock);

      const template = document.createElement('template');
      template.innerHTML = this.renderRow(row, i, weightRange).trim();
      const nextBlock = template.content.firstElementChild as HTMLElement | null;
      if (!nextBlock) continue;

      existingBlock.replaceWith(nextBlock);
      this.bindDriverTriggers(nextBlock);
      this.bindChipActions(nextBlock);
      this.bindDragAndDrop(nextBlock);
      this.bindRowDragAndDrop(nextBlock);
      rowFlip?.play(nextBlock);
    }

    return true;
  }

  private render(animateChips = false): void {
    if (animateChips) {
      this.flipAnimator.capture(this.container);
    }

    const prevScroll = this.container.querySelector<HTMLElement>('.routes-board-scroll');
    const savedScrollTop = prevScroll?.scrollTop ?? 0;

    const weightRange = this.computeWeightRange();
    const bodyRows = this.rows
      .map((row, rowIndex) => this.renderRow(row, rowIndex, weightRange))
      .join('');
    const loadedBadge = this.loadedItineraryDate
      ? `
        <span class="loaded-itinerary-badge" title="Itinerário carregado da data ${this.formatDateBr(this.loadedItineraryDate)}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
            <line x1="16" y1="2" x2="16" y2="6"></line>
            <line x1="8" y1="2" x2="8" y2="6"></line>
            <line x1="3" y1="10" x2="21" y2="10"></line>
          </svg>
          Itinerário de ${this.formatDateBr(this.loadedItineraryDate)}
        </span>
      `
      : '';

    this.container.innerHTML = `
      <div class="workspace-header">
        <div class="matrix-title-group">
          <h2>Matriz de Rotas</h2>
          ${loadedBadge}
        </div>
        <div class="workspace-toolbar">
          <div class="segmented-mode" role="group" aria-label="Modo de otimização">
            <button
              type="button"
              class="seg-btn ${!this.redistributeAcrossDrivers ? 'is-active' : ''}"
              data-set-mode="driver"
              title="Otimizar apenas dentro de cada motorista"
            >
              Por motorista
            </button>
            <button
              type="button"
              class="seg-btn ${this.redistributeAcrossDrivers ? 'is-active' : ''}"
              data-set-mode="general"
              title="IA pode redistribuir lojas entre motoristas"
            >
              Geral
            </button>
          </div>

          <button
            type="button"
            id="optimize-all-btn"
            class="btn-ai-sm"
            title="${this.redistributeAcrossDrivers ? 'Reorganizar todas as lojas entre motoristas com IA' : 'Otimizar a ordem das lojas de cada motorista com IA'}"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" />
            </svg>
            Otimizar
          </button>

          <div class="joined-save-control ${this.loadedItineraryDate ? 'is-loaded-date' : ''}">
            <input
              type="date"
              id="itinerary-date-input"
              class="joined-date-input"
              value="${this.selectedDate}"
              title="Data do itinerário"
            />
            <button type="button" id="save-itinerary-btn" class="joined-save-btn" title="Salvar itinerário do dia">
              Salvar
            </button>
          </div>

          <button
            type="button"
            id="randomize-weights-btn"
            class="btn-subtle-sm"
            title="Função temporária de teste: preencher pesos aleatórios entre 10 e 700 kg"
          >
            Pesos
          </button>

          <button type="button" id="add-row-btn" class="btn-subtle-primary-sm">
            + Motorista
          </button>
        </div>
      </div>

      <div class="routes-board-shell">
        <div class="routes-board-scroll">
          ${bodyRows}
        </div>
      </div>
    `;

    const nextScroll = this.container.querySelector<HTMLElement>('.routes-board-scroll');
    if (nextScroll) {
      nextScroll.scrollTop = savedScrollTop;
    }

    if (animateChips) {
      this.flipAnimator.play(this.container, 460);
    }

    this.bindDomEvents();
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

  private renderRow(
    row: DriverRouteAssignment,
    rowIndex: number,
    weightRange: { min: number; max: number }
  ): string {
    const isActive = row.id === this.activeRowId;
    const isThinking = this.optimizingRowIds.has(row.id);
    const isSettled = this.recentlySettledRowIds.has(row.id);
    const isComparisonOpen = this.expandedComparisonRowIds.has(row.id);
    const driver = this.drivers.find((d) => d.id === row.driverId);
    const driverLabel = driver ? driver.name : 'Selecionar motorista...';
    const metrics = this.rowMetrics[row.id];
    const totalWeightKg = row.getTotalWeightKg();
    const capacityKg = driver
      ? driver.truckProfile.weightTons <= 100
        ? Math.round(driver.truckProfile.weightTons * 1000)
        : Math.round(driver.truckProfile.weightTons)
      : null;
    const isOverloaded = capacityKg !== null && totalWeightKg > capacityKg;
    const usageRatio = capacityKg && capacityKg > 0 ? totalWeightKg / capacityKg : 0;
    const barPercent = Math.min(100, Math.round(usageRatio * 100));
    const barStateClass = isOverloaded
      ? 'is-overloaded'
      : usageRatio >= 0.85
        ? 'is-high'
        : '';

    const isMetricUpdating = this.updatingMetricRowIds.has(row.id) || isThinking;
    const isMetricUpdated = this.recentlyUpdatedMetricRowIds.has(row.id);
    const hasStores = row.getFilledStoreIds().length > 0;

    const statsLine = [
      driver?.plate ?? '',
      metrics ? `${metrics.totalDistanceKm.toFixed(1)} km` : '',
      metrics ? `R$ ${metrics.estimatedDieselCost.toFixed(2).replace('.', ',')}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    const metricClasses = [
      'driver-plate-tag',
      isMetricUpdating ? 'is-metric-updating' : '',
      isMetricUpdated ? 'is-metric-updated' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const statsHtml = statsLine
      ? `<span class="${metricClasses}">${this.escapeHtml(statsLine)}</span>`
      : hasStores
        ? `<span class="driver-plate-tag is-metric-skeleton" aria-label="Calculando rota"></span>`
        : '';

    const capacityHtml =
      totalWeightKg > 0
        ? `<div class="driver-capacity ${barStateClass}">
            ${
              capacityKg
                ? `<span class="capacity-track"><i style="width:${barPercent}%"></i></span>
                   <span class="capacity-text">${totalWeightKg} / ${capacityKg} kg</span>`
                : `<span class="capacity-text">${totalWeightKg} kg</span>`
            }
          </div>`
        : '';

    const filledEntries = row.getFilledEntries();
    const storeOccurrences = new Map<string, number>();
    const chipsHtml = filledEntries
      .map(({ storeId, weightKg }, index) => {
        const store = this.stores.find((s) => s.id === storeId);
        if (!store) return '';
        const occurrence = storeOccurrences.get(store.id) ?? 0;
        storeOccurrences.set(store.id, occurrence + 1);
        const weight = weightKg !== null && weightKg > 0 ? weightKg : 0;
        const { percent, levelClass } = this.computeWeightIndicator(
          weight,
          weightRange
        );
        const weightTooltip =
          weight > 0 ? `${weight} kg` : 'Sem peso';
        return `
          <div
            class="store-chip"
            data-chip-key="${row.id}:${store.id}#${occurrence}"
            data-chip-row="${row.id}"
            data-chip-index="${index}"
          >
            <span class="chip-num">${index + 1}</span>
            <span class="chip-label">${this.escapeHtml(store.name)}</span>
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
      ? `<span class="row-thinking-badge" title="IA otimizando esta rota...">
          <svg class="ai-sparkle-breathe" width="14" height="14" viewBox="0 0 24 24" fill="none">
            <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" fill="url(#aiGrad-${row.id})" />
            <defs>
              <linearGradient id="aiGrad-${row.id}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
                <stop stop-color="#1e2f24" />
                <stop offset="0.5" stop-color="#2d5a40" />
                <stop offset="1" stop-color="#34d399" />
              </linearGradient>
            </defs>
          </svg>
          <span class="ai-shimmer-text">Otimizando</span>
          <span class="ai-wave-dots"><i></i><i></i><i></i></span>
        </span>`
      : `<button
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
          class="row-ai-btn"
          data-optimize-row="${row.id}"
          title="Otimizar esta rota com IA"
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
        >
          &times;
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
      >
        <div
          class="route-row ${isActive ? 'is-active' : ''} ${isThinking ? 'is-thinking' : ''} ${isSettled ? 'is-settled' : ''}"
          data-row-container="${row.id}"
        >
          <div class="route-row-driver">
            <span
              class="row-drag-handle"
              data-row-drag-index="${rowIndex}"
              title="Arraste para reordenar"
              aria-label="Arrastar card do motorista"
            >
              <svg width="11" height="16" viewBox="0 0 12 16" fill="currentColor">
                <circle cx="3.5" cy="3.5" r="1.25" />
                <circle cx="8.5" cy="3.5" r="1.25" />
                <circle cx="3.5" cy="8" r="1.25" />
                <circle cx="8.5" cy="8" r="1.25" />
                <circle cx="3.5" cy="12.5" r="1.25" />
                <circle cx="8.5" cy="12.5" r="1.25" />
              </svg>
            </span>
            <button
              type="button"
              class="driver-select-btn ${driver ? 'has-value' : 'is-empty'}"
              data-driver-row-id="${row.id}"
            >
              <span class="driver-cell-content">
                <span class="cell-text">${this.escapeHtml(driverLabel)}</span>
                ${statsHtml}
                ${capacityHtml}
              </span>
              <svg class="cell-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div class="row-actions-group">${actionButtons}</div>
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

  private bindDomEvents(): void {
    const dateInput = document.getElementById(
      'itinerary-date-input'
    ) as HTMLInputElement | null;
    dateInput?.addEventListener('change', () => {
      if (dateInput.value) {
        this.selectedDate = dateInput.value;
        if (this.loadedItineraryDate && this.loadedItineraryDate !== dateInput.value) {
          this.loadedItineraryDate = null;
          this.render();
        }
      }
    });

    this.container
      .querySelectorAll<HTMLButtonElement>('[data-set-mode]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const isGeneral = button.dataset.setMode === 'general';
          if (isGeneral === this.redistributeAcrossDrivers) return;
          this.eventBus.emit('matrix:optimize-mode-changed', {
            redistributeAcrossDrivers: isGeneral,
          });
        });
      });

    document.getElementById('optimize-all-btn')?.addEventListener('click', () => {
      this.eventBus.emit('matrix:optimize-all-requested', undefined);
    });

    document.getElementById('save-itinerary-btn')?.addEventListener('click', () => {
      this.eventBus.emit('itinerary:save-requested', { date: this.selectedDate });
    });

    document.getElementById('randomize-weights-btn')?.addEventListener('click', () => {
      this.eventBus.emit('matrix:randomize-weights-requested', undefined);
    });

    document.getElementById('add-row-btn')?.addEventListener('click', () => {
      this.eventBus.emit('matrix:row-add-requested', undefined);
    });

    this.bindDriverTriggers();
    this.bindChipActions();
    this.bindDragAndDrop();
    this.bindRowDragAndDrop();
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
          const alreadyActive = this.activeRowId === rowId;
          const clickedCaret = Boolean(
            (event.target as HTMLElement).closest('.cell-caret')
          );

          this.eventBus.emit('matrix:row-selected', { rowId });

          if (row?.driverId && !alreadyActive && !clickedCaret) {
            this.dropdown.close();
            return;
          }

          const liveAnchor =
            this.container.querySelector<HTMLElement>(
              `[data-driver-row-id="${rowId}"]`
            ) ?? button;

          const options: SelectOption[] = this.drivers.map((driver) => ({
            value: driver.id,
            label: driver.name,
            subtitle: [
              driver.plate,
              `CNH ${driver.licenseCategory}`,
              `${driver.truckProfile.weightTons}t`,
            ]
              .filter(Boolean)
              .join(' · '),
          }));

          this.dropdown.open({
            anchor: liveAnchor,
            options,
            selectedValue: row?.driverId ?? null,
            placeholder: 'Buscar motorista...',
            emptyText: 'Cadastre motoristas na aba Motoristas',
            onSelect: (driverId) => {
              this.eventBus.emit('matrix:row-driver-changed', { rowId, driverId });
            },
          });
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
          if (rowId) {
            this.eventBus.emit('matrix:row-optimize-requested', { rowId });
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
    root
      .querySelectorAll<HTMLElement>('.row-drag-handle')
      .forEach((handle) => {
        handle.addEventListener('mousedown', (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();

          const fromIndex = Number(handle.dataset.rowDragIndex);
          const card = handle.closest<HTMLElement>('.route-row-block');
          if (!card || Number.isNaN(fromIndex)) return;

          const rect = card.getBoundingClientRect();
          this.rowDragState = {
            fromIndex,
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
        });
      });
  }

  private handleRowPointerMove(event: MouseEvent): void {
    const state = this.rowDragState;
    if (!state) return;

    if (!state.isDragging) {
      if (Math.abs(event.clientY - state.startY) < 4) return;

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
        '.route-row-block:not(.is-row-drag-source-hidden)'
      )
    );

    let insertIndex = cards.length;
    for (let i = 0; i < cards.length; i++) {
      const rect = cards[i].getBoundingClientRect();
      if (event.clientY < rect.top + rect.height / 2) {
        insertIndex = i;
        break;
      }
    }

    state.targetIndex = insertIndex;
    const referenceNode = cards[insertIndex] ?? null;
    if (referenceNode) {
      scrollContainer.insertBefore(state.placeholderEl, referenceNode);
    } else {
      scrollContainer.appendChild(state.placeholderEl);
    }
  }

  private finishRowPointerDrag(): void {
    const state = this.rowDragState;
    this.rowDragState = null;
    if (!state) return;

    state.sourceEl.classList.remove('is-row-drag-source-hidden');
    state.placeholderEl?.remove();
    state.ghostEl?.remove();
    document.body.classList.remove('is-chip-dragging');

    if (!state.isDragging || state.fromIndex === state.targetIndex) return;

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
      document.body.appendChild(ghost);
      state.ghostEl = ghost;

      const placeholder = state.sourceEl.cloneNode(true) as HTMLElement;
      placeholder.classList.remove('store-chip');
      placeholder.classList.add('store-chip-placeholder');
      state.sourceEl.parentElement?.insertBefore(placeholder, state.sourceEl);
      state.sourceEl.classList.add('is-drag-source-hidden');
      state.placeholderEl = placeholder;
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
      const isBeforeRow = clientY < rect.top;
      const isSameRowBeforeMid =
        clientY >= rect.top &&
        clientY <= rect.bottom &&
        clientX < rect.left + rect.width / 2;

      if (isBeforeRow || isSameRowBeforeMid) {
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

    state.sourceEl.classList.remove('is-drag-source-hidden');
    state.placeholderEl?.remove();
    state.ghostEl?.remove();
    document.body.classList.remove('is-chip-dragging');

    if (!state.isDragging) {
      this.eventBus.emit('matrix:store-inspected', {
        rowId: state.fromRowId,
        storeIndex: state.fromIndex,
      });
      return;
    }

    if (!state.targetRowId || state.targetIndex === null) {
      return;
    }

    if (
      state.fromRowId === state.targetRowId &&
      state.fromIndex === state.targetIndex
    ) {
      return;
    }

    this.eventBus.emit('matrix:store-move-requested', {
      fromRowId: state.fromRowId,
      fromIndex: state.fromIndex,
      toRowId: state.targetRowId,
      toIndex: state.targetIndex,
    });
  }

  private syncThinkingSimulations(): void {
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
      }, 620);

      this.thinkingTimers.set(rowId, timerId);
      window.setTimeout(() => this.animateCandidateRouteSwap(rowId), 120);
    });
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

    const aIdx = Math.min(firstIndex, secondIndex);
    const bIdx = Math.max(firstIndex, secondIndex);
    const chipA = chips[aIdx];
    const chipB = chips[bIdx];

    const rowFlip = new ChipFlipAnimator();
    rowFlip.capture(track);

    const nextOfB = chipB.nextElementSibling;
    track.insertBefore(chipB, chipA);
    track.insertBefore(chipA, nextOfB);

    const updatedChips = Array.from(track.querySelectorAll<HTMLElement>('.store-chip'));
    updatedChips.forEach((chip, idx) => {
      const numEl = chip.querySelector('.chip-num');
      if (numEl) numEl.textContent = String(idx + 1);
      chip.classList.remove('is-ai-testing');
    });

    chipA.classList.add('is-ai-testing');
    chipB.classList.add('is-ai-testing');

    rowFlip.play(track, 420);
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
          showBest && trial.bestReason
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

  private formatDateBr(isoDate: string): string {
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
