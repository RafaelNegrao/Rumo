import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { DailyItinerary } from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';
import { DriverRouteAssignment } from '../domain/models/DriverRouteAssignment';
import { Store } from '../domain/models/Store';
import { PanelResizer } from './components/PanelResizer';

const PREVIEW_DEBOUNCE_MS = 650;

export class StoresView {
  private readonly container: HTMLElement;
  private stores: ReadonlyArray<Store> = [];
  private drivers: ReadonlyArray<Driver> = [];
  private matrixRows: ReadonlyArray<DriverRouteAssignment> = [];
  private itineraries: ReadonlyArray<DailyItinerary> = [];
  private editingStoreId: string | null = null;
  private debounceTimer: number | null = null;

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
    this.renderShell();
    this.setupResizer();
    this.bindFormEvents();
    this.registerBusListeners();
  }

  private setupResizer(): void {
    const form = document.getElementById('store-form');
    const handle = document.getElementById('store-split-resizer');
    if (!form || !handle) return;

    const resizer = new PanelResizer({
      handle,
      target: form,
      direction: 'right',
      minWidth: 280,
      maxWidth: () => Math.max(380, this.container.clientWidth * 0.65),
      storageKey: 'rumo:store-form-width',
    });
    resizer.applySavedWidth();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.container.classList.toggle('is-hidden', tab !== 'stores');
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      this.stores = stores;
      this.renderListOnly();
    });

    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
      this.renderListOnly();
    });

    this.eventBus.on('matrix:changed', ({ rows }) => {
      this.matrixRows = rows;
      this.renderListOnly();
    });

    this.eventBus.on('itineraries:changed', ({ itineraries }) => {
      this.itineraries = itineraries;
      this.renderListOnly();
    });

    this.eventBus.on('store:address-resolved', ({ fullAddress }) => {
      const resolvedEl = document.getElementById('store-resolved-preview');
      if (resolvedEl) {
        resolvedEl.textContent = fullAddress;
        resolvedEl.classList.remove('is-hidden');
      }
    });
  }

  private renderShell(): void {
    this.container.innerHTML = `
      <div class="workspace-header">
        <h2>Lojas</h2>
        <span id="stores-count-badge" class="stops-count">0 lojas</span>
      </div>

      <div class="crud-split">
        <form id="store-form" class="crud-card crud-form-pane entity-form">
          <h3 id="store-form-title">Nova Loja</h3>
          <input
            id="store-name"
            type="text"
            placeholder="Nome da loja (ex: CH9)"
            required
          />
          <div class="address-field-row">
            <input
              id="store-address"
              type="text"
              placeholder="CEP ou endereço"
              required
            />
            <input
              id="store-number"
              class="input-street-number"
              type="text"
              placeholder="Nº"
              title="Número do imóvel"
            />
            <button
              type="button"
              id="store-preview-btn"
              class="btn-icon-square"
              title="Localizar no mapa"
              aria-label="Localizar no mapa"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon>
                <line x1="8" y1="2" x2="8" y2="18"></line>
                <line x1="16" y1="6" x2="16" y2="22"></line>
              </svg>
            </button>
          </div>
          <div id="store-resolved-preview" class="resolved-address-box is-hidden"></div>
          <label class="metric-input">
            <span>Início do recebimento (opcional)</span>
            <input
              id="store-receiving-time"
              type="time"
              title="Horário em que a loja começa a receber pedidos"
            />
          </label>
          <div id="store-frequent-driver-field" class="readonly-preview-field is-hidden">
            <span class="readonly-label">Motorista habitual (prévia)</span>
            <strong id="store-frequent-driver-value">—</strong>
          </div>
          <div class="form-actions-row">
            <button type="submit" id="store-submit-btn" class="btn-optimize">Cadastrar Loja</button>
            <button type="button" id="store-cancel-btn" class="btn-outline is-hidden">Cancelar</button>
          </div>
        </form>

        <div id="store-split-resizer" class="panel-resizer" title="Arraste para redimensionar"></div>

        <div class="crud-card crud-list-card">
          <h3>Lojas Cadastradas</h3>
          <div id="stores-list-slot" class="entity-list-slot"></div>
        </div>
      </div>
    `;
  }

  private renderListOnly(): void {
    const badge = document.getElementById('stores-count-badge');
    if (badge) {
      badge.textContent = `${this.stores.length} ${this.stores.length === 1 ? 'loja' : 'lojas'}`;
    }

    const slot = document.getElementById('stores-list-slot');
    if (!slot) return;

    if (this.stores.length === 0) {
      slot.innerHTML = `
        <div class="empty-card">
          <strong>Nenhuma loja cadastrada</strong>
          <p>Cadastre suas lojas ao lado para selecioná-las na matriz de rotas.</p>
        </div>
      `;
      return;
    }

    const items = this.stores
      .map((store) => {
        const frequentDriver = this.findMostFrequentDriverName(store.id);
        const isEditing = store.id === this.editingStoreId;

        return `
        <li class="entity-card ${isEditing ? 'is-editing' : ''}">
          <div class="entity-info">
            <div class="entity-title-row">
              <strong class="entity-title">${this.escapeHtml(store.name)}</strong>
              ${
                store.receivingStartTime
                  ? `<span class="time-badge" title="Recebe a partir das ${this.escapeHtml(store.receivingStartTime)}">Recebe ${this.escapeHtml(store.receivingStartTime)}</span>`
                  : ''
              }
            </div>
            <span class="entity-sub" title="${this.escapeHtml(store.address)}">
              ${this.escapeHtml(store.address)}
            </span>
            <span class="entity-driver-preview">
              Motorista habitual: <strong>${this.escapeHtml(frequentDriver ?? 'Sem histórico')}</strong>
            </span>
          </div>
          <div class="entity-actions">
            <button
              type="button"
              class="entity-edit"
              data-edit-store-id="${store.id}"
              title="Editar loja"
              aria-label="Editar loja"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 20h9"></path>
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
              </svg>
            </button>
            <button
              type="button"
              class="entity-delete"
              data-delete-store-id="${store.id}"
              title="Excluir loja"
            >
              &times;
            </button>
          </div>
        </li>`;
      })
      .join('');

    slot.innerHTML = `<ul class="entity-list">${items}</ul>`;

    slot
      .querySelectorAll<HTMLButtonElement>('[data-edit-store-id]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const store = this.stores.find(
            (s) => s.id === button.dataset.editStoreId
          );
          if (store) this.enterEditMode(store);
        });
      });

    slot
      .querySelectorAll<HTMLButtonElement>('[data-delete-store-id]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const storeId = button.dataset.deleteStoreId;
          if (!storeId) return;
          if (this.editingStoreId === storeId) this.exitEditMode();
          this.eventBus.emit('store:delete-requested', { storeId });
        });
      });
  }

  private findMostFrequentDriverName(storeId: string): string | null {
    const counts = new Map<string, number>();

    for (const row of this.matrixRows) {
      if (!row.driverId || !row.getFilledStoreIds().includes(storeId)) continue;
      const driver = this.drivers.find((d) => d.id === row.driverId);
      if (driver) {
        counts.set(driver.name, (counts.get(driver.name) ?? 0) + 1);
      }
    }

    for (const itinerary of this.itineraries) {
      for (const route of itinerary.routes) {
        if (!route.storeIds.includes(storeId)) continue;
        if (!route.driverName || route.driverName === 'Motorista não definido') continue;
        counts.set(route.driverName, (counts.get(route.driverName) ?? 0) + 1);
      }
    }

    let topDriver: string | null = null;
    let maxCount = 0;
    counts.forEach((count, name) => {
      if (count > maxCount) {
        maxCount = count;
        topDriver = name;
      }
    });

    return topDriver;
  }

  private enterEditMode(store: Store): void {
    this.editingStoreId = store.id;

    const title = document.getElementById('store-form-title');
    const submitBtn = document.getElementById('store-submit-btn');
    const cancelBtn = document.getElementById('store-cancel-btn');
    const nameInput = document.getElementById('store-name') as HTMLInputElement | null;
    const addressInput = document.getElementById('store-address') as HTMLInputElement | null;
    const numberInput = document.getElementById('store-number') as HTMLInputElement | null;
    const receivingInput = document.getElementById('store-receiving-time') as HTMLInputElement | null;
    const freqField = document.getElementById('store-frequent-driver-field');
    const freqValue = document.getElementById('store-frequent-driver-value');

    if (title) title.textContent = 'Editar Loja';
    if (submitBtn) submitBtn.textContent = 'Salvar Alterações';
    cancelBtn?.classList.remove('is-hidden');

    if (nameInput) nameInput.value = store.name;
    if (addressInput) addressInput.value = store.address;
    if (numberInput) numberInput.value = '';
    if (receivingInput) receivingInput.value = store.receivingStartTime ?? '';

    if (freqField && freqValue) {
      freqValue.textContent =
        this.findMostFrequentDriverName(store.id) ?? 'Ainda sem histórico';
      freqField.classList.remove('is-hidden');
    }

    this.renderListOnly();
    nameInput?.focus();
  }

  private exitEditMode(): void {
    this.editingStoreId = null;

    const title = document.getElementById('store-form-title');
    const submitBtn = document.getElementById('store-submit-btn');
    const cancelBtn = document.getElementById('store-cancel-btn');
    const form = document.getElementById('store-form') as HTMLFormElement | null;
    const resolvedEl = document.getElementById('store-resolved-preview');
    const freqField = document.getElementById('store-frequent-driver-field');

    if (title) title.textContent = 'Nova Loja';
    if (submitBtn) submitBtn.textContent = 'Cadastrar Loja';
    cancelBtn?.classList.add('is-hidden');
    freqField?.classList.add('is-hidden');
    form?.reset();
    if (resolvedEl) {
      resolvedEl.textContent = '';
      resolvedEl.classList.add('is-hidden');
    }

    this.renderListOnly();
  }

  private bindFormEvents(): void {
    const form = document.getElementById('store-form') as HTMLFormElement | null;
    const nameInput = document.getElementById('store-name') as HTMLInputElement | null;
    const addressInput = document.getElementById('store-address') as HTMLInputElement | null;
    const numberInput = document.getElementById('store-number') as HTMLInputElement | null;
    const receivingInput = document.getElementById(
      'store-receiving-time'
    ) as HTMLInputElement | null;
    const previewBtn = document.getElementById('store-preview-btn');
    const cancelBtn = document.getElementById('store-cancel-btn');

    const triggerPreview = (): void => {
      const address = addressInput?.value.trim() ?? '';
      const name = nameInput?.value.trim() ?? '';
      const streetNumber = numberInput?.value.trim() ?? '';
      if (address.length < 4) return;
      this.eventBus.emit('store:address-preview-requested', {
        name,
        address,
        streetNumber,
      });
    };

    const schedulePreview = (): void => {
      if (this.debounceTimer !== null) {
        window.clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = window.setTimeout(triggerPreview, PREVIEW_DEBOUNCE_MS);
    };

    addressInput?.addEventListener('input', schedulePreview);
    numberInput?.addEventListener('input', schedulePreview);
    previewBtn?.addEventListener('click', triggerPreview);
    cancelBtn?.addEventListener('click', () => this.exitEditMode());

    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = nameInput?.value.trim() ?? '';
      const address = addressInput?.value.trim() ?? '';
      const streetNumber = numberInput?.value.trim() ?? '';
      const receivingStartTime = receivingInput?.value.trim() ?? '';
      if (!name || !address) return;

      if (this.editingStoreId) {
        this.eventBus.emit('store:update-requested', {
          storeId: this.editingStoreId,
          name,
          address,
          streetNumber,
          receivingStartTime,
        });
      } else {
        this.eventBus.emit('store:create-requested', {
          name,
          address,
          streetNumber,
          receivingStartTime,
        });
      }

      this.exitEditMode();
    });
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
