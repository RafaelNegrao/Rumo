import { StoreDriverHistoryCalculator } from '../application/StoreDriverHistoryCalculator';
import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { GeocodingSuggestion } from '../domain/interfaces/IGeocoder';
import { DailyItinerary } from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';
import { Store } from '../domain/models/Store';
import { BrazilianAddressFormatter } from '../infrastructure/geocoding/BrazilianAddressFormatter';
import { PanelResizer } from './components/PanelResizer';

const PREVIEW_DEBOUNCE_MS = 650;

export class StoresView {
  private readonly container: HTMLElement;
  private readonly historyCalculator = new StoreDriverHistoryCalculator();
  private stores: ReadonlyArray<Store> = [];
  private drivers: ReadonlyArray<Driver> = [];
  private itineraries: ReadonlyArray<DailyItinerary> = [];
  private editingStoreId: string | null = null;
  private pendingCepAutofill = false;
  private searchQuery = '';
  private currentSuggestions: ReadonlyArray<GeocodingSuggestion> = [];
  private debounceTimer: number | null = null;
  private suggestTimer: number | null = null;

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
      const isStores = tab === 'stores';
      this.container.classList.toggle('is-hidden', !isStores);
      if (!isStores && this.editingStoreId !== null) {
        this.exitEditMode();
      }
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      this.stores = stores;
      if (
        this.editingStoreId &&
        !stores.some((s) => s.id === this.editingStoreId)
      ) {
        this.exitEditMode();
      }
      this.renderListOnly();
    });

    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
      this.renderListOnly();
      if (this.editingStoreId) this.renderDriverHistoryForStore(this.editingStoreId);
    });

    this.eventBus.on('itineraries:changed', ({ itineraries }) => {
      this.itineraries = itineraries;
      this.renderListOnly();
      if (this.editingStoreId) this.renderDriverHistoryForStore(this.editingStoreId);
    });

    this.eventBus.on('store:address-picked-from-map', ({ fullAddress }) => {
      if (this.debounceTimer !== null) {
        window.clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      this.applyParsedAddressToInputs(fullAddress, true);
    });

    this.eventBus.on('store:address-resolved', ({ fullAddress }) => {
      const parsed = this.parseAddressFields(fullAddress);
      const cepInput = document.getElementById('store-cep') as HTMLInputElement | null;
      if (cepInput && parsed.cep) {
        cepInput.value = parsed.cep;
      }

      if (this.pendingCepAutofill) {
        this.pendingCepAutofill = false;
        const streetInput = document.getElementById('store-street') as HTMLInputElement | null;
        const districtInput = document.getElementById('store-district') as HTMLInputElement | null;
        const cityInput = document.getElementById('store-city') as HTMLInputElement | null;
        const numberInput = document.getElementById('store-number') as HTMLInputElement | null;

        if (streetInput) streetInput.value = parsed.street;
        if (districtInput) districtInput.value = parsed.district;
        if (cityInput && parsed.city) cityInput.value = parsed.city;
        if (numberInput && !numberInput.value.trim()) {
          numberInput.focus();
        }
      }
    });

    this.eventBus.on('store:address-suggestions-updated', ({ suggestions }) => {
      this.currentSuggestions = suggestions;
      this.renderAddressSuggestions();
    });
  }

  private renderShell(): void {
    this.container.innerHTML = `
      <div class="crud-split">
        <form id="store-form" class="crud-card crud-form-pane entity-form">
          <h3 id="store-form-title">Nova Loja</h3>

          <div class="form-section-group">
            <span class="form-section-title">Identificação</span>
            <label class="metric-input">
              <span>Nome da loja</span>
              <input
                id="store-name"
                type="text"
                placeholder="Ex: CH9"
                required
              />
            </label>
          </div>

          <div class="form-section-group">
            <span class="form-section-title">Endereço</span>
            <div class="gmaps-autocomplete-wrap">
              <label class="metric-input">
                <span>Buscar endereço ou local no mapa</span>
                <div class="entity-search-wrap">
                  <svg class="entity-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                    <circle cx="12" cy="10" r="3"></circle>
                  </svg>
                  <input
                    id="store-gmaps-search"
                    type="text"
                    autocomplete="off"
                    class="entity-search-input gmaps-search-input"
                    placeholder="Ex: Estrada de Cabreúva, 42 ou Supermercado..."
                  />
                </div>
              </label>
              <div id="store-gmaps-suggestions" class="gmaps-suggestions-menu is-hidden"></div>
            </div>

            <div class="store-cep-row">
              <label class="metric-input">
                <span>CEP</span>
                <input
                  id="store-cep"
                  type="text"
                  inputmode="numeric"
                  maxlength="9"
                  placeholder="00000-000"
                />
              </label>
              <label class="metric-input">
                <span>Nº</span>
                <input
                  id="store-number"
                  type="text"
                  placeholder="Ex: 309"
                  title="Número do imóvel"
                />
              </label>
            </div>

            <label class="metric-input">
              <span>Logradouro / Rua</span>
              <input
                id="store-street"
                type="text"
                placeholder="Ex: Av. Waldemar Carlos Pereira"
              />
            </label>

            <div class="form-row-2">
              <label class="metric-input">
                <span>Bairro</span>
                <input
                  id="store-district"
                  type="text"
                  placeholder="Ex: Vila Dalila"
                />
              </label>
              <label class="metric-input">
                <span>Cidade / UF</span>
                <input
                  id="store-city"
                  type="text"
                  placeholder="Ex: São Paulo - SP"
                />
              </label>
            </div>
          </div>

          <div class="form-section-group">
            <span class="form-section-title">Operação</span>
            <label class="metric-input">
              <span>Início do recebimento (opcional)</span>
              <input
                id="store-receiving-time"
                type="time"
                title="Horário em que a loja começa a receber pedidos"
              />
            </label>
            <div id="store-frequent-driver-field" class="readonly-preview-field store-history-preview-field is-hidden">
              <span class="readonly-label">Motoristas que já atenderam esta loja</span>
              <div id="store-frequent-driver-value"></div>
            </div>
          </div>

          <div class="form-actions-row">
            <button type="submit" id="store-submit-btn" class="btn-optimize">Cadastrar Loja</button>
            <button type="button" id="store-cancel-btn" class="btn-outline is-hidden">Cancelar</button>
          </div>
        </form>

        <div id="store-split-resizer" class="panel-resizer" title="Arraste para redimensionar"></div>

        <div class="crud-card crud-list-card">
          <div class="crud-card-header">
            <h3>Lojas Cadastradas</h3>
            <span id="stores-count-badge" class="stops-count">0 lojas</span>
          </div>
          <div class="entity-search-wrap">
            <svg class="entity-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              id="stores-search-input"
              type="search"
              class="entity-search-input"
              placeholder="Buscar loja por nome, endereço ou CEP..."
              aria-label="Buscar lojas"
            />
          </div>
          <div id="stores-list-slot" class="entity-list-slot"></div>
        </div>
      </div>
    `;
  }

  private renderListOnly(): void {
    const query = this.searchQuery.trim().toLowerCase();
    const filteredStores = query
      ? this.stores.filter((store) => {
          const driverName = this.findMostFrequentDriverName(store.id) ?? '';
          return (
            store.name.toLowerCase().includes(query) ||
            store.address.toLowerCase().includes(query) ||
            driverName.toLowerCase().includes(query)
          );
        })
      : this.stores;

    const badge = document.getElementById('stores-count-badge');
    if (badge) {
      badge.textContent = query
        ? `${filteredStores.length}/${this.stores.length}`
        : `${this.stores.length} ${this.stores.length === 1 ? 'loja' : 'lojas'}`;
    }

    const slot = document.getElementById('stores-list-slot');
    if (!slot) return;
    const prevList = slot.querySelector<HTMLElement>('.entity-list');
    const prevCard = slot.closest<HTMLElement>('.crud-list-card');
    const savedSlotScroll = slot.scrollTop;
    const savedListScroll = prevList?.scrollTop ?? 0;
    const savedCardScroll = prevCard?.scrollTop ?? 0;

    if (this.stores.length === 0) {
      slot.innerHTML = `
        <div class="empty-card">
          <strong>Nenhuma loja cadastrada</strong>
          <p>Cadastre suas lojas ao lado para selecioná-las na matriz de rotas.</p>
        </div>
      `;
      return;
    }

    if (filteredStores.length === 0) {
      slot.innerHTML = `
        <div class="empty-card">
          <strong>Nenhuma loja encontrada</strong>
          <p>Tente buscar por outro nome, rua, bairro ou CEP.</p>
        </div>
      `;
      return;
    }

    const items = filteredStores
      .map((store) => {
        const frequentDriver = this.findMostFrequentDriverName(store.id);
        const isEditing = store.id === this.editingStoreId;

        return `
        <li class="entity-card ${isEditing ? 'is-editing' : ''}" data-store-card-id="${store.id}">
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
              aria-label="Excluir loja"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                <path d="M10 11v6"></path>
                <path d="M14 11v6"></path>
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
              </svg>
            </button>
          </div>
        </li>`;
      })
      .join('');

    slot.innerHTML = `<ul class="entity-list">${items}</ul>`;
    slot.scrollTop = savedSlotScroll;
    const nextList = slot.querySelector<HTMLElement>('.entity-list');
    if (nextList) nextList.scrollTop = savedListScroll;
    if (prevCard) prevCard.scrollTop = savedCardScroll;

    slot
      .querySelectorAll<HTMLButtonElement>('[data-edit-store-id]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const store = this.stores.find(
            (s) => s.id === button.dataset.editStoreId
          );
          if (store) {
            this.enterEditMode(store);
          }
        });
      });

    slot
      .querySelectorAll<HTMLButtonElement>('[data-delete-store-id]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const storeId = button.dataset.deleteStoreId;
          if (!storeId) return;
          const store = this.stores.find((s) => s.id === storeId);
          if (!store) return;
          this.eventBus.emit('store:delete-confirmation-needed', {
            storeId: store.id,
            name: store.name,
            address: store.address,
          });
        });
      });
  }

  private findMostFrequentDriverName(storeId: string): string | null {
    const history = this.historyCalculator.computeForStore({
      storeId,
      itineraries: this.itineraries,
      drivers: this.drivers,
    });
    return history[0]?.driverName ?? null;
  }

  private renderDriverHistoryForStore(storeId: string): void {
    const freqField = document.getElementById('store-frequent-driver-field');
    const freqValue = document.getElementById('store-frequent-driver-value');
    if (!freqField || !freqValue) return;

    const history = this.historyCalculator.computeForStore({
      storeId,
      itineraries: this.itineraries,
      drivers: this.drivers,
    });

    if (history.length === 0) {
      freqValue.innerHTML =
        '<p class="store-driver-history-empty">Ainda sem histórico de motoristas.</p>';
    } else {
      freqValue.innerHTML = `
        <ul class="store-driver-history-list">
          ${history
            .map(
              (item) => `
            <li class="store-driver-history-item">
              <span class="store-driver-history-name">${this.escapeHtml(item.driverName)}</span>
              <span class="store-driver-history-count">${item.count} ${item.count === 1 ? 'vez' : 'vezes'}</span>
            </li>`
            )
            .join('')}
        </ul>
      `;
    }

    freqField.classList.remove('is-hidden');
  }

  private enterEditMode(store: Store): void {
    this.editingStoreId = store.id;

    const title = document.getElementById('store-form-title');
    const submitBtn = document.getElementById('store-submit-btn');
    const cancelBtn = document.getElementById('store-cancel-btn');
    const nameInput = document.getElementById('store-name') as HTMLInputElement | null;
    const cepInput = document.getElementById('store-cep') as HTMLInputElement | null;
    const streetInput = document.getElementById('store-street') as HTMLInputElement | null;
    const numberInput = document.getElementById('store-number') as HTMLInputElement | null;
    const districtInput = document.getElementById('store-district') as HTMLInputElement | null;
    const cityInput = document.getElementById('store-city') as HTMLInputElement | null;
    const receivingInput = document.getElementById('store-receiving-time') as HTMLInputElement | null;

    if (title) title.textContent = 'Editar Loja';
    if (submitBtn) submitBtn.textContent = 'Salvar Alterações';
    cancelBtn?.classList.remove('is-hidden');

    const parsed = this.parseAddressFields(store.address);
    if (nameInput) nameInput.value = store.name;
    if (cepInput) cepInput.value = parsed.cep;
    if (streetInput) streetInput.value = parsed.street;
    if (numberInput) numberInput.value = parsed.number;
    if (districtInput) districtInput.value = parsed.district;
    if (cityInput) cityInput.value = parsed.city;
    if (receivingInput) receivingInput.value = store.receivingStartTime ?? '';

    this.renderDriverHistoryForStore(store.id);

    this.syncEditingHighlightInPlace();
    this.eventBus.emit('store:editing-changed', {
      isEditing: true,
      storeId: store.id,
    });
    nameInput?.focus({ preventScroll: true });
  }

  private syncEditingHighlightInPlace(): void {
    const slot = document.getElementById('stores-list-slot');
    if (!slot) return;
    slot
      .querySelectorAll<HTMLElement>('[data-store-card-id]')
      .forEach((card) => {
        card.classList.toggle(
          'is-editing',
          card.dataset.storeCardId === this.editingStoreId
        );
      });
  }

  private exitEditMode(): void {
    this.editingStoreId = null;

    const title = document.getElementById('store-form-title');
    const submitBtn = document.getElementById('store-submit-btn');
    const cancelBtn = document.getElementById('store-cancel-btn');
    const form = document.getElementById('store-form') as HTMLFormElement | null;
    const freqField = document.getElementById('store-frequent-driver-field');

    if (title) title.textContent = 'Nova Loja';
    if (submitBtn) submitBtn.textContent = 'Cadastrar Loja';
    cancelBtn?.classList.add('is-hidden');
    freqField?.classList.add('is-hidden');
    form?.reset();
    this.hideAddressSuggestions();

    this.eventBus.emit('store:editing-changed', {
      isEditing: false,
      storeId: null,
    });
    this.renderListOnly();
  }

  private bindFormEvents(): void {
    const form = document.getElementById('store-form') as HTMLFormElement | null;
    const nameInput = document.getElementById('store-name') as HTMLInputElement | null;
    const cepInput = document.getElementById('store-cep') as HTMLInputElement | null;
    const streetInput = document.getElementById('store-street') as HTMLInputElement | null;
    const numberInput = document.getElementById('store-number') as HTMLInputElement | null;
    const districtInput = document.getElementById('store-district') as HTMLInputElement | null;
    const cityInput = document.getElementById('store-city') as HTMLInputElement | null;
    const receivingInput = document.getElementById(
      'store-receiving-time'
    ) as HTMLInputElement | null;
    const previewBtn = document.getElementById('store-preview-btn');
    const cancelBtn = document.getElementById('store-cancel-btn');
    const gmapsInput = document.getElementById(
      'store-gmaps-search'
    ) as HTMLInputElement | null;
    const searchInput = document.getElementById(
      'stores-search-input'
    ) as HTMLInputElement | null;

    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.renderListOnly();
    });

    gmapsInput?.addEventListener('input', () => {
      if (this.suggestTimer !== null) {
        window.clearTimeout(this.suggestTimer);
      }
      const query = gmapsInput.value.trim();
      if (query.length < 3) {
        this.hideAddressSuggestions();
        return;
      }
      this.suggestTimer = window.setTimeout(() => {
        this.eventBus.emit('store:address-suggest-requested', { query });
      }, 240);
    });

    gmapsInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const first = this.currentSuggestions[0];
        const name = nameInput?.value.trim() ?? '';
        if (first) {
          this.selectAddressSuggestion(first, name);
        } else if (gmapsInput.value.trim().length >= 4) {
          this.hideAddressSuggestions();
          this.eventBus.emit('store:address-preview-requested', {
            name,
            address: gmapsInput.value.trim(),
            streetNumber: numberInput?.value.trim() ?? '',
          });
        }
      } else if (event.key === 'Escape') {
        this.hideAddressSuggestions();
      }
    });

    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.gmaps-autocomplete-wrap')) {
        this.hideAddressSuggestions();
      }
    });

    const getComposedAddress = (): string =>
      this.composeAddressQuery({
        cep: cepInput?.value ?? '',
        street: streetInput?.value ?? '',
        number: numberInput?.value ?? '',
        district: districtInput?.value ?? '',
        city: cityInput?.value ?? '',
      });

    const triggerPreview = (): void => {
      const address = getComposedAddress();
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

    cepInput?.addEventListener('input', () => {
      const digits = cepInput.value.replace(/\D/g, '').slice(0, 8);
      cepInput.value =
        digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;

      if (digits.length === 8) {
        this.pendingCepAutofill = true;
        if (this.debounceTimer !== null) {
          window.clearTimeout(this.debounceTimer);
          this.debounceTimer = null;
        }
        const name = nameInput?.value.trim() ?? '';
        const streetNumber = numberInput?.value.trim() ?? '';
        this.eventBus.emit('store:address-preview-requested', {
          name,
          address: cepInput.value,
          streetNumber,
        });
      }
    });
    streetInput?.addEventListener('input', schedulePreview);
    numberInput?.addEventListener('input', schedulePreview);
    districtInput?.addEventListener('input', schedulePreview);
    cityInput?.addEventListener('input', schedulePreview);
    previewBtn?.addEventListener('click', triggerPreview);
    cancelBtn?.addEventListener('click', () => this.exitEditMode());

    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (this.debounceTimer !== null) {
        window.clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (this.suggestTimer !== null) {
        window.clearTimeout(this.suggestTimer);
        this.suggestTimer = null;
      }
      const name = nameInput?.value.trim() ?? '';
      const address = getComposedAddress();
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

  private applyParsedAddressToInputs(
    fullAddress: string,
    clearSearchBox = false
  ): void {
    const parsed = this.parseAddressFields(fullAddress);
    const cepInput = document.getElementById('store-cep') as HTMLInputElement | null;
    const streetInput = document.getElementById('store-street') as HTMLInputElement | null;
    const numberInput = document.getElementById('store-number') as HTMLInputElement | null;
    const districtInput = document.getElementById('store-district') as HTMLInputElement | null;
    const cityInput = document.getElementById('store-city') as HTMLInputElement | null;
    const gmapsInput = document.getElementById('store-gmaps-search') as HTMLInputElement | null;

    if (cepInput) cepInput.value = parsed.cep;
    if (streetInput) streetInput.value = parsed.street;
    if (numberInput && parsed.number) numberInput.value = parsed.number;
    if (districtInput) districtInput.value = parsed.district;
    if (cityInput) cityInput.value = parsed.city;
    if (clearSearchBox && gmapsInput) gmapsInput.value = '';
  }

  private renderAddressSuggestions(): void {
    const menu = document.getElementById('store-gmaps-suggestions');
    const nameInput = document.getElementById('store-name') as HTMLInputElement | null;
    if (!menu) return;

    if (this.currentSuggestions.length === 0) {
      menu.innerHTML = '';
      menu.classList.add('is-hidden');
      return;
    }

    menu.innerHTML = this.currentSuggestions
      .map(
        (item, index) => `
        <button
          type="button"
          class="gmaps-suggestion-item"
          data-suggestion-index="${index}"
        >
          <svg class="gmaps-suggestion-pin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
            <circle cx="12" cy="10" r="3"></circle>
          </svg>
          <span class="gmaps-suggestion-copy">
            <strong>${this.escapeHtml(item.label)}</strong>
            ${item.subtitle ? `<small>${this.escapeHtml(item.subtitle)}</small>` : ''}
          </span>
        </button>`
      )
      .join('');

    menu.classList.remove('is-hidden');

    menu
      .querySelectorAll<HTMLButtonElement>('[data-suggestion-index]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.suggestionIndex);
          const selected = this.currentSuggestions[idx];
          if (selected) {
            this.selectAddressSuggestion(
              selected,
              nameInput?.value.trim() ?? ''
            );
          }
        });
      });
  }

  private selectAddressSuggestion(
    suggestion: GeocodingSuggestion,
    storeName: string
  ): void {
    this.hideAddressSuggestions();
    this.applyParsedAddressToInputs(suggestion.fullAddress, true);
    this.eventBus.emit('store:address-suggestion-selected', {
      name: storeName,
      suggestion,
    });
  }

  private hideAddressSuggestions(): void {
    this.currentSuggestions = [];
    const menu = document.getElementById('store-gmaps-suggestions');
    if (menu) {
      menu.innerHTML = '';
      menu.classList.add('is-hidden');
    }
  }

  private composeAddressQuery(fields: {
    cep: string;
    street: string;
    number: string;
    district: string;
    city: string;
  }): string {
    const street = fields.street.trim();
    const number = fields.number.trim();
    const district = fields.district.trim();
    const city = fields.city.trim();
    const cep = fields.cep.trim();

    if (!street && !district && !city && cep) {
      return cep;
    }

    const head = [street, number].filter(Boolean).join(', ');
    const tail = [district, city, cep].filter(Boolean).join(', ');
    return [head, tail].filter(Boolean).join(' - ');
  }

  private parseAddressFields(raw: string): {
    cep: string;
    street: string;
    number: string;
    district: string;
    city: string;
  } {
    const parsed = BrazilianAddressFormatter.parseAddress(raw);
    const city = [parsed.city, parsed.state].filter(Boolean).join(' - ');
    return {
      cep: parsed.cep,
      street: parsed.street,
      number: parsed.number,
      district: parsed.district,
      city,
    };
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
