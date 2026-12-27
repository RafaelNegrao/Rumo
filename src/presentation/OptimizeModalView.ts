import {
  AppEvents,
  DailyOrderItem,
  OptimizationPriority,
  ThinkingEffortLevel,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import {
  PRIORITY_OPTIONS,
  THINKING_LEVEL_META,
} from './components/OptimizationCriteriaCatalog';

export class OptimizeModalView {
  private popoverEl: HTMLElement | null = null;
  private redistributeAcrossDrivers = false;
  private optimizationPriority: OptimizationPriority = 'balanced';
  private thinkingEffort: ThinkingEffortLevel = 3;
  private respectReceivingHours = true;
  private keepSameRegion = true;
  private balanceStoresAcrossDrivers = true;
  private preferHabitualDriver = true;
  private learnFromHistory = true;
  private dailyOrders: ReadonlyArray<DailyOrderItem> = [];
  private selectedDate = new Date().toISOString().slice(0, 10);
  private defaultVehicleCapacityKg = 2000;
  private matrixDriverRowsCount = 0;
  private vehicleCount = 1;
  private hasCustomVehicleCount = false;
  private isOptimizing = false;

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      this.close();
    }
  };

  private readonly handleOutsideClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (!target || !this.popoverEl) return;
    if (this.popoverEl.contains(target)) return;
    if (target.closest('#toolbar-optimize-btn')) return;
    this.close();
  };

  private readonly handleViewportChange = (): void => {
    this.positionPopover();
  };

  constructor(private readonly eventBus: EventBus<AppEvents>) {
    this.registerBusListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('optimize:modal-open-requested', () => {
      if (this.popoverEl) {
        this.close();
      } else {
        this.open();
      }
    });

    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      if (tab !== 'routes') {
        this.close();
      }
    });

    this.eventBus.on(
      'matrix:changed',
      ({
        rows,
        redistributeAcrossDrivers,
        optimizationPriority,
        thinkingEffort,
        respectReceivingHours,
        keepSameRegion,
        balanceStoresAcrossDrivers,
        preferHabitualDriver,
        learnFromHistory,
        optimizingRowIds,
      }) => {
        const hasDefinedMatrix =
          rows.length > 1 ||
          rows.some(
            (row) => Boolean(row.driverId) || row.getFilledStoreIds().length > 0
          );
        this.matrixDriverRowsCount = hasDefinedMatrix ? rows.length : 0;
        if (!this.hasCustomVehicleCount) {
          this.vehicleCount = this.resolveDefaultVehicleCount();
        }
        this.redistributeAcrossDrivers = redistributeAcrossDrivers;
        this.optimizationPriority = optimizationPriority;
        this.thinkingEffort = thinkingEffort;
        this.respectReceivingHours = respectReceivingHours;
        this.keepSameRegion = keepSameRegion;
        this.balanceStoresAcrossDrivers = balanceStoresAcrossDrivers;
        this.preferHabitualDriver = preferHabitualDriver;
        this.learnFromHistory = learnFromHistory;
        this.isOptimizing = optimizingRowIds.length > 0;
        if (this.popoverEl) {
          this.renderContent();
        }
      }
    );

    this.eventBus.on('matrix:daily-orders-changed', ({ orders }) => {
      this.dailyOrders = orders;
      if (!this.hasCustomVehicleCount) {
        this.vehicleCount = this.resolveDefaultVehicleCount();
      }
      if (this.popoverEl) {
        this.updateOrdersSummaryOnly();
      }
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      this.defaultVehicleCapacityKg = settings.defaultVehicleCapacityKg;
      if (!this.hasCustomVehicleCount) {
        this.vehicleCount = this.resolveDefaultVehicleCount();
      }
    });

    this.eventBus.on('itinerary:loaded', ({ date }) => {
      this.selectedDate = date;
      this.hasCustomVehicleCount = false;
      this.vehicleCount = this.resolveDefaultVehicleCount();
    });

    this.eventBus.on('matrix:date-changed', ({ date }) => {
      this.selectedDate = date;
      this.hasCustomVehicleCount = false;
      this.vehicleCount = this.resolveDefaultVehicleCount();
    });
  }

  private resolveDefaultVehicleCount(): number {
    const required = this.estimateRequiredVehicles(this.dailyOrders);
    if (this.dailyOrders.length > 0) {
      return Math.max(this.matrixDriverRowsCount, required);
    }
    return this.matrixDriverRowsCount > 0 ? this.matrixDriverRowsCount : required;
  }

  private estimateRequiredVehicles(
    orders: ReadonlyArray<DailyOrderItem>
  ): number {
    const totalKg = orders.reduce((sum, item) => sum + item.weightKg, 0);
    if (totalKg <= 0 || this.defaultVehicleCapacityKg <= 0) return 1;
    return Math.max(1, Math.ceil(totalKg / this.defaultVehicleCapacityKg));
  }

  private open(): void {
    if (this.popoverEl) return;

    const popover = document.createElement('div');
    popover.className = 'optimize-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Opções de otimização');

    document.body.appendChild(popover);
    this.popoverEl = popover;
    this.renderContent();
    this.positionPopover();

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('resize', this.handleViewportChange);
    window.setTimeout(() => {
      document.addEventListener('mousedown', this.handleOutsideClick);
    }, 0);
  }

  private close(): void {
    if (!this.popoverEl) return;
    this.popoverEl.remove();
    this.popoverEl = null;
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('resize', this.handleViewportChange);
    document.removeEventListener('mousedown', this.handleOutsideClick);
  }

  private positionPopover(): void {
    if (!this.popoverEl) return;
    const anchor = document.getElementById('toolbar-optimize-btn');
    const popoverWidth = 356;

    if (!anchor) {
      this.popoverEl.style.top = '72px';
      this.popoverEl.style.right = '24px';
      this.popoverEl.style.left = 'auto';
      return;
    }

    const rect = anchor.getBoundingClientRect();
    const margin = 12;
    const top = Math.round(rect.bottom + 8);
    let left = Math.round(rect.right - popoverWidth);
    if (left < margin) left = margin;
    if (left + popoverWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - popoverWidth - margin);
    }

    this.popoverEl.style.top = `${top}px`;
    this.popoverEl.style.left = `${left}px`;
  }

  private renderContent(): void {
    if (!this.popoverEl) return;

    const hasOrders = this.dailyOrders.length > 0;
    const totalOrdersKg = this.dailyOrders.reduce(
      (sum, item) => sum + item.weightKg,
      0
    );

    const priorityOptionsHtml = PRIORITY_OPTIONS.map(
      (opt) =>
        `<option value="${opt.value}" ${this.optimizationPriority === opt.value ? 'selected' : ''}>${opt.label}</option>`
    ).join('');

    this.popoverEl.innerHTML = `
      <header class="optimize-popover-header">
        <div class="optimize-popover-title">
          <strong>Otimizar Rotas</strong>
          <span>Configure o critério e execute</span>
        </div>
        <button
          type="button"
          class="map-close-btn optimize-popover-close"
          title="Fechar"
          aria-label="Fechar"
        >
          &times;
        </button>
      </header>

      <div class="optimize-popover-body">
        <div class="optimize-popover-field">
          <span class="optimize-popover-label">Distribuição</span>
          <div class="segmented-mode optimize-modal-segmented" role="group" aria-label="Modo de otimização">
            <button
              type="button"
              class="seg-btn ${!this.redistributeAcrossDrivers ? 'is-active' : ''}"
              data-modal-mode="driver"
            >
              Por motorista
            </button>
            <button
              type="button"
              class="seg-btn ${this.redistributeAcrossDrivers ? 'is-active' : ''}"
              data-modal-mode="general"
            >
              Geral
            </button>
          </div>
        </div>

        <div class="optimize-criteria-card">
          <div class="optimize-criteria-header">
            <span class="optimize-popover-label">Critérios de otimização</span>
            <span class="optimize-criteria-scope">Aplicado a todas as ações</span>
          </div>

          <label class="optimize-popover-field" for="modal-priority-select">
            <span class="optimize-sub-label">Prioridade</span>
            <select id="modal-priority-select" class="toolbar-priority-select optimize-popover-select">
              ${priorityOptionsHtml}
            </select>
          </label>

          <div class="optimize-thinking-box">
            <div class="optimize-thinking-head">
              <label class="optimize-sub-label" for="modal-thinking-slider">Nível de pensamento</label>
              <span id="modal-thinking-pill" class="optimize-thinking-pill">
                ${this.thinkingEffort}/5 · ${THINKING_LEVEL_META[this.thinkingEffort].label}
              </span>
            </div>
            <input
              id="modal-thinking-slider"
              class="optimize-thinking-slider"
              type="range"
              min="1"
              max="5"
              step="1"
              value="${this.thinkingEffort}"
              style="--slider-pct: ${((this.thinkingEffort - 1) / 4) * 100}%"
            />
            <div class="optimize-thinking-ticks" aria-hidden="true">
              <span>Rápido</span>
              <span>Balanceado</span>
              <span>Máximo</span>
            </div>
            <span id="modal-thinking-hint" class="optimize-thinking-hint">
              ${THINKING_LEVEL_META[this.thinkingEffort].hint}
            </span>
          </div>

          <label class="optimize-toggle-row" for="modal-respect-hours-toggle">
            <div class="optimize-toggle-copy">
              <strong>Respeitar horário das lojas</strong>
              <span>Atende primeiro quem abre mais cedo e evita espera</span>
            </div>
            <span class="optimize-switch">
              <input
                id="modal-respect-hours-toggle"
                type="checkbox"
                ${this.respectReceivingHours ? 'checked' : ''}
              />
              <span class="optimize-switch-track"></span>
            </span>
          </label>

          <label class="optimize-toggle-row" for="modal-keep-region-toggle">
            <div class="optimize-toggle-copy">
              <strong>Manter na mesma região</strong>
              <span>Agrupa por corredor e evita cruzar regiões opostas</span>
            </div>
            <span class="optimize-switch">
              <input
                id="modal-keep-region-toggle"
                type="checkbox"
                ${this.keepSameRegion ? 'checked' : ''}
              />
              <span class="optimize-switch-track"></span>
            </span>
          </label>

          <label class="optimize-toggle-row" for="modal-balance-stores-toggle">
            <div class="optimize-toggle-copy">
              <strong>Balancear lojas por motorista</strong>
              <span>Equilibra entregas para não deixar muitas em um e 1 em outro</span>
            </div>
            <span class="optimize-switch">
              <input
                id="modal-balance-stores-toggle"
                type="checkbox"
                ${this.balanceStoresAcrossDrivers ? 'checked' : ''}
              />
              <span class="optimize-switch-track"></span>
            </span>
          </label>

          <label class="optimize-toggle-row" for="modal-prefer-habitual-toggle">
            <div class="optimize-toggle-copy">
              <strong>Priorizar motorista habitual</strong>
              <span>Direciona cada loja ao motorista que normalmente a atende</span>
            </div>
            <span class="optimize-switch">
              <input
                id="modal-prefer-habitual-toggle"
                type="checkbox"
                ${this.preferHabitualDriver ? 'checked' : ''}
              />
              <span class="optimize-switch-track"></span>
            </span>
          </label>

          <label class="optimize-toggle-row" for="modal-learn-history-toggle">
            <div class="optimize-toggle-copy">
              <strong>Aprender com o histórico</strong>
              <span>Agrupa lojas que costumam ir juntas nos itinerários salvos</span>
            </div>
            <span class="optimize-switch">
              <input
                id="modal-learn-history-toggle"
                type="checkbox"
                ${this.learnFromHistory ? 'checked' : ''}
              />
              <span class="optimize-switch-track"></span>
            </span>
          </label>
        </div>

        <div class="optimize-popover-divider"></div>

        <div class="optimize-popover-orders-section">
          <div class="optimize-orders-section-head">
            <span class="optimize-popover-label">Pedidos do Dia</span>
            <span class="optimize-orders-summary-pill">
              ${
                hasOrders
                  ? `${this.dailyOrders.length} lojas · ${totalOrdersKg.toLocaleString('pt-BR')} kg`
                  : 'Nenhum pedido'
              }
            </span>
          </div>

          <div class="optimize-popover-field">
            <div class="optimize-cars-head">
              <label class="optimize-popover-label" for="modal-vehicle-count">Quantidade de carros</label>
              <span id="modal-min-vehicles-hint" class="optimize-min-vehicles-hint ${hasOrders ? '' : 'is-hidden'}">
                Mín. recomendado: <strong>${this.estimateRequiredVehicles(this.dailyOrders)}</strong>
              </span>
            </div>
            <div id="modal-cars-stepper" class="optimize-cars-stepper ${hasOrders && this.vehicleCount < this.estimateRequiredVehicles(this.dailyOrders) ? 'is-insufficient' : ''}">
              <button
                type="button"
                id="modal-vehicle-dec-btn"
                class="optimize-cars-step-btn"
                aria-label="Diminuir carros"
                title="Diminuir carros"
              >
                &minus;
              </button>
              <input
                id="modal-vehicle-count"
                type="number"
                min="1"
                step="1"
                value="${this.vehicleCount}"
              />
              <button
                type="button"
                id="modal-vehicle-inc-btn"
                class="optimize-cars-step-btn"
                aria-label="Aumentar carros"
                title="Aumentar carros"
              >
                +
              </button>
            </div>
            <div
              id="modal-vehicle-warning"
              class="optimize-vehicle-warning ${hasOrders && this.vehicleCount < this.estimateRequiredVehicles(this.dailyOrders) ? '' : 'is-hidden'}"
              role="alert"
            >
              <span id="modal-vehicle-warning-text">
                Capacidade insuficiente para ${totalOrdersKg.toLocaleString('pt-BR')} kg. Use pelo menos ${this.estimateRequiredVehicles(this.dailyOrders)} ${this.estimateRequiredVehicles(this.dailyOrders) === 1 ? 'carro' : 'carros'}.
              </span>
              <button
                type="button"
                id="modal-use-min-vehicles-btn"
                class="optimize-use-min-btn"
              >
                Usar ${this.estimateRequiredVehicles(this.dailyOrders)}
              </button>
            </div>
          </div>
        </div>
      </div>

      <footer class="optimize-popover-footer">
        <button
          type="button"
          id="modal-organize-orders-btn"
          class="btn-outline optimize-popover-action-btn"
          ${!hasOrders || this.isOptimizing || this.vehicleCount < this.estimateRequiredVehicles(this.dailyOrders) ? 'disabled' : ''}
          title="Distribuir todos os pedidos do dia entre os carros e salvar o itinerário"
        >
          Organizar Pedidos
        </button>
        <button
          type="button"
          id="modal-optimize-matrix-btn"
          class="btn-ai-sm optimize-popover-action-btn"
          ${this.isOptimizing ? 'disabled' : ''}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" />
          </svg>
          Otimizar Matriz
        </button>
      </footer>
    `;

    this.bindPopoverEvents();
  }

  private bindPopoverEvents(): void {
    if (!this.popoverEl) return;

    this.popoverEl
      .querySelector('.optimize-popover-close')
      ?.addEventListener('click', () => this.close());

    this.popoverEl
      .querySelectorAll<HTMLButtonElement>('[data-modal-mode]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const isGeneral = button.dataset.modalMode === 'general';
          if (isGeneral === this.redistributeAcrossDrivers) return;
          this.eventBus.emit('matrix:optimize-mode-changed', {
            redistributeAcrossDrivers: isGeneral,
          });
        });
      });

    this.popoverEl
      .querySelector<HTMLSelectElement>('#modal-priority-select')
      ?.addEventListener('change', (event) => {
        const value = (event.currentTarget as HTMLSelectElement)
          .value as OptimizationPriority;
        this.eventBus.emit('matrix:optimization-priority-changed', {
          priority: value,
        });
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-thinking-slider')
      ?.addEventListener('input', (event) => {
        const slider = event.currentTarget as HTMLInputElement;
        const level = Math.max(
          1,
          Math.min(5, Math.round(slider.valueAsNumber || 3))
        ) as ThinkingEffortLevel;
        this.thinkingEffort = level;
        slider.style.setProperty('--slider-pct', `${((level - 1) / 4) * 100}%`);
        const pill = this.popoverEl?.querySelector('#modal-thinking-pill');
        if (pill) {
          pill.textContent = `${level}/5 · ${THINKING_LEVEL_META[level].label}`;
        }
        const hint = this.popoverEl?.querySelector('#modal-thinking-hint');
        if (hint) {
          hint.textContent = THINKING_LEVEL_META[level].hint;
        }
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-thinking-slider')
      ?.addEventListener('change', (event) => {
        const slider = event.currentTarget as HTMLInputElement;
        const level = Math.max(
          1,
          Math.min(5, Math.round(slider.valueAsNumber || 3))
        ) as ThinkingEffortLevel;
        this.thinkingEffort = level;
        this.eventBus.emit('matrix:thinking-effort-changed', {
          thinkingEffort: level,
        });
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-respect-hours-toggle')
      ?.addEventListener('change', (event) => {
        const checked = (event.currentTarget as HTMLInputElement).checked;
        this.respectReceivingHours = checked;
        this.eventBus.emit('matrix:respect-receiving-hours-changed', {
          respectReceivingHours: checked,
        });
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-keep-region-toggle')
      ?.addEventListener('change', (event) => {
        const checked = (event.currentTarget as HTMLInputElement).checked;
        this.keepSameRegion = checked;
        this.eventBus.emit('matrix:keep-same-region-changed', {
          keepSameRegion: checked,
        });
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-balance-stores-toggle')
      ?.addEventListener('change', (event) => {
        const checked = (event.currentTarget as HTMLInputElement).checked;
        this.balanceStoresAcrossDrivers = checked;
        this.eventBus.emit('matrix:balance-stores-changed', {
          balanceStoresAcrossDrivers: checked,
        });
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-prefer-habitual-toggle')
      ?.addEventListener('change', (event) => {
        const checked = (event.currentTarget as HTMLInputElement).checked;
        this.preferHabitualDriver = checked;
        this.eventBus.emit('matrix:prefer-habitual-driver-changed', {
          preferHabitualDriver: checked,
        });
      });

    this.popoverEl
      .querySelector<HTMLInputElement>('#modal-learn-history-toggle')
      ?.addEventListener('change', (event) => {
        const checked = (event.currentTarget as HTMLInputElement).checked;
        this.learnFromHistory = checked;
        this.eventBus.emit('matrix:learn-from-history-changed', {
          learnFromHistory: checked,
        });
      });

    const vehicleInput = this.popoverEl.querySelector<HTMLInputElement>(
      '#modal-vehicle-count'
    );
    const setVehicleCount = (next: number): void => {
      const clamped = Math.max(1, Math.round(next));
      this.vehicleCount = clamped;
      this.hasCustomVehicleCount = true;
      if (vehicleInput) vehicleInput.value = String(clamped);
      this.syncVehicleValidationUi();
    };

    vehicleInput?.addEventListener('input', () => {
      const value = vehicleInput.valueAsNumber;
      if (Number.isSafeInteger(value) && value >= 1) {
        this.vehicleCount = value;
        this.hasCustomVehicleCount = true;
      }
      this.syncVehicleValidationUi();
    });

    this.popoverEl
      .querySelector('#modal-vehicle-dec-btn')
      ?.addEventListener('click', () => {
        setVehicleCount((vehicleInput?.valueAsNumber || this.vehicleCount) - 1);
      });

    this.popoverEl
      .querySelector('#modal-vehicle-inc-btn')
      ?.addEventListener('click', () => {
        setVehicleCount((vehicleInput?.valueAsNumber || this.vehicleCount) + 1);
      });

    this.popoverEl
      .querySelector('#modal-use-min-vehicles-btn')
      ?.addEventListener('click', () => {
        setVehicleCount(this.estimateRequiredVehicles(this.dailyOrders));
      });

    this.popoverEl
      .querySelector('#modal-organize-orders-btn')
      ?.addEventListener('click', () => {
        const count = vehicleInput?.valueAsNumber ?? this.vehicleCount;
        const minRequired = this.estimateRequiredVehicles(this.dailyOrders);
        if (!Number.isSafeInteger(count) || count < minRequired) {
          this.syncVehicleValidationUi();
          vehicleInput?.focus();
          return;
        }
        this.vehicleCount = count;
        this.hasCustomVehicleCount = true;
        this.close();
        this.eventBus.emit('matrix:daily-orders-organize-requested', {
          date: this.selectedDate,
          vehicleCount: count,
        });
      });

    this.popoverEl
      .querySelector('#modal-optimize-matrix-btn')
      ?.addEventListener('click', () => {
        this.close();
        this.eventBus.emit('matrix:optimize-all-requested', undefined);
      });
  }

  private updateOrdersSummaryOnly(): void {
    if (!this.popoverEl) return;
    const hasOrders = this.dailyOrders.length > 0;
    const totalOrdersKg = this.dailyOrders.reduce(
      (sum, item) => sum + item.weightKg,
      0
    );
    const metaSpan = this.popoverEl.querySelector(
      '.optimize-orders-summary-pill'
    );
    if (metaSpan) {
      metaSpan.textContent = hasOrders
        ? `${this.dailyOrders.length} lojas · ${totalOrdersKg.toLocaleString('pt-BR')} kg`
        : 'Nenhum pedido';
    }
    const ordersBtn = this.popoverEl.querySelector<HTMLButtonElement>(
      '#modal-organize-orders-btn'
    );
    if (ordersBtn) {
      ordersBtn.disabled = !hasOrders || this.isOptimizing;
    }
    const vehicleInput = this.popoverEl.querySelector<HTMLInputElement>(
      '#modal-vehicle-count'
    );
    if (vehicleInput && !this.hasCustomVehicleCount) {
      vehicleInput.value = String(this.vehicleCount);
    }
    this.syncVehicleValidationUi();
  }

  private syncVehicleValidationUi(): void {
    if (!this.popoverEl) return;
    const hasOrders = this.dailyOrders.length > 0;
    const totalOrdersKg = this.dailyOrders.reduce(
      (sum, item) => sum + item.weightKg,
      0
    );
    const minRequired = this.estimateRequiredVehicles(this.dailyOrders);
    const vehicleInput = this.popoverEl.querySelector<HTMLInputElement>(
      '#modal-vehicle-count'
    );
    const rawCount = vehicleInput?.valueAsNumber ?? this.vehicleCount;
    const isInvalidCount = !Number.isSafeInteger(rawCount) || rawCount < 1;
    const isInsufficient = hasOrders && (isInvalidCount || rawCount < minRequired);

    const minHintEl = this.popoverEl.querySelector('#modal-min-vehicles-hint');
    if (minHintEl) {
      minHintEl.classList.toggle('is-hidden', !hasOrders);
      minHintEl.innerHTML = `Mín. recomendado: <strong>${minRequired}</strong>`;
    }

    const stepperEl = this.popoverEl.querySelector('#modal-cars-stepper');
    stepperEl?.classList.toggle('is-insufficient', isInsufficient);

    const warningEl = this.popoverEl.querySelector('#modal-vehicle-warning');
    warningEl?.classList.toggle('is-hidden', !isInsufficient);

    const warningTextEl = this.popoverEl.querySelector(
      '#modal-vehicle-warning-text'
    );
    if (warningTextEl) {
      warningTextEl.textContent = `Capacidade insuficiente para ${totalOrdersKg.toLocaleString('pt-BR')} kg. Use pelo menos ${minRequired} ${minRequired === 1 ? 'carro' : 'carros'}.`;
    }

    const useMinBtn = this.popoverEl.querySelector('#modal-use-min-vehicles-btn');
    if (useMinBtn) {
      useMinBtn.textContent = `Usar ${minRequired}`;
    }

    const ordersBtn = this.popoverEl.querySelector<HTMLButtonElement>(
      '#modal-organize-orders-btn'
    );
    if (ordersBtn) {
      ordersBtn.disabled = !hasOrders || this.isOptimizing || isInsufficient;
      ordersBtn.title = isInsufficient
        ? `Selecione pelo menos ${minRequired} carros para atender ${totalOrdersKg.toLocaleString('pt-BR')} kg`
        : 'Distribuir todos os pedidos do dia entre os carros e salvar o itinerário';
    }
  }
}
