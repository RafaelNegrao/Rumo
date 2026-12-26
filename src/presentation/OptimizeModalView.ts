import {
  AppEvents,
  DailyOrderItem,
  OptimizationPriority,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';

const PRIORITY_OPTIONS: ReadonlyArray<{
  value: OptimizationPriority;
  label: string;
}> = [
  { value: 'balanced', label: 'Melhor rota' },
  { value: 'shortest', label: 'Menor rota (km)' },
  { value: 'cheapest', label: 'Menor valor (R$)' },
  { value: 'fewest-lights', label: 'Menos semáforos' },
  { value: 'fastest', label: 'Mais rápida (tempo)' },
];

export class OptimizeModalView {
  private popoverEl: HTMLElement | null = null;
  private redistributeAcrossDrivers = false;
  private optimizationPriority: OptimizationPriority = 'balanced';
  private respectReceivingHours = true;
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
        respectReceivingHours,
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
        this.respectReceivingHours = respectReceivingHours;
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
    if (this.matrixDriverRowsCount > 0) {
      return this.matrixDriverRowsCount;
    }
    return this.estimateRequiredVehicles(this.dailyOrders);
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

        <label class="optimize-popover-field" for="modal-priority-select">
          <span class="optimize-popover-label">Critério principal</span>
          <select id="modal-priority-select" class="toolbar-priority-select optimize-popover-select">
            ${priorityOptionsHtml}
          </select>
        </label>

        <label class="optimize-toggle-row" for="modal-respect-hours-toggle">
          <div class="optimize-toggle-copy">
            <strong>Verificar horário das lojas</strong>
            <span>Evita chegada antes da abertura de recebimento</span>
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
            <label class="optimize-popover-label" for="modal-vehicle-count">Quantidade de carros</label>
            <div class="optimize-cars-stepper">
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
          </div>
        </div>
      </div>

      <footer class="optimize-popover-footer">
        <button
          type="button"
          id="modal-organize-orders-btn"
          class="btn-outline optimize-popover-action-btn"
          ${!hasOrders || this.isOptimizing ? 'disabled' : ''}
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
      .querySelector<HTMLInputElement>('#modal-respect-hours-toggle')
      ?.addEventListener('change', (event) => {
        const checked = (event.currentTarget as HTMLInputElement).checked;
        this.respectReceivingHours = checked;
        this.eventBus.emit('matrix:respect-receiving-hours-changed', {
          respectReceivingHours: checked,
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
    };

    vehicleInput?.addEventListener('input', () => {
      const value = vehicleInput.valueAsNumber;
      if (Number.isSafeInteger(value) && value >= 1) {
        this.vehicleCount = value;
        this.hasCustomVehicleCount = true;
      }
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
      .querySelector('#modal-organize-orders-btn')
      ?.addEventListener('click', () => {
        const count = vehicleInput?.valueAsNumber ?? this.vehicleCount;
        if (!Number.isSafeInteger(count) || count < 1) {
          this.eventBus.emit('app:error', {
            message: 'Informe um número inteiro de carros, no mínimo 1.',
          });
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
  }
}
