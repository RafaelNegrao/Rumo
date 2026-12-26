import { APP_INFO } from '../core/AppInfo';
import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { AppSettings } from '../domain/models/AppSettings';
import { Store } from '../domain/models/Store';
import { BrazilianCityCatalog } from '../infrastructure/geocoding/BrazilianCityCatalog';
import { SearchableDropdown, SelectOption } from './components/SearchableSelect';

const PREVIEW_DEBOUNCE_MS = 650;

type SettingsSubTab = 'general' | 'operation' | 'about';

export class SettingsView {
  private readonly container: HTMLElement;
  private readonly dropdown = new SearchableDropdown();
  private readonly cityCatalog = new BrazilianCityCatalog();
  private settings: AppSettings = AppSettings.createDefault();
  private stores: ReadonlyArray<Store> = [];
  private globalStartId = 'headquarters';
  private globalEndId = 'headquarters';
  private debounceTimer: number | null = null;
  private activeSubTab: SettingsSubTab = 'general';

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
    this.bindFormEvents();
    this.registerBusListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.dropdown.close();
      this.container.classList.toggle('is-hidden', tab !== 'settings');
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      this.settings = settings;
      this.renderCurrentHeadquarters();
      this.renderEndpointsState();
      this.syncFuelInputs();
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      this.stores = stores;
      this.renderEndpointsState();
    });

    this.eventBus.on('matrix:changed', ({ globalStartId, globalEndId }) => {
      this.globalStartId = globalStartId;
      this.globalEndId = globalEndId;
      this.renderEndpointsState();
    });

    this.eventBus.on('settings:hq-resolved', ({ fullAddress }) => {
      const resolvedEl = document.getElementById('hq-resolved-preview');
      if (resolvedEl) {
        resolvedEl.textContent = fullAddress;
        resolvedEl.classList.remove('is-hidden');
      }
    });
  }

  private renderShell(): void {
    this.container.innerHTML = `
      <div class="workspace-header">
        <h2>Configurações</h2>
      </div>

      <div class="settings-scroll">
        <div class="settings-tabbed-shell">
          <aside class="settings-tabs-nav" role="tablist" aria-label="Categorias de configurações">
            <button
              type="button"
              class="settings-tab-btn is-active"
              role="tab"
              aria-selected="true"
              data-settings-tab="general"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
                <polyline points="9 22 9 12 15 12 15 22"></polyline>
              </svg>
              <span>Matriz e Rotas</span>
            </button>
            <button
              type="button"
              class="settings-tab-btn"
              role="tab"
              aria-selected="false"
              data-settings-tab="operation"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="4" y1="21" x2="4" y2="14"></line>
                <line x1="4" y1="10" x2="4" y2="3"></line>
                <line x1="12" y1="21" x2="12" y2="12"></line>
                <line x1="12" y1="8" x2="12" y2="3"></line>
                <line x1="20" y1="21" x2="20" y2="16"></line>
                <line x1="20" y1="12" x2="20" y2="3"></line>
                <line x1="1" y1="14" x2="7" y2="14"></line>
                <line x1="9" y1="8" x2="15" y2="8"></line>
                <line x1="17" y1="16" x2="23" y2="16"></line>
              </svg>
              <span>Operação e Mapa</span>
            </button>
            <button
              type="button"
              class="settings-tab-btn"
              role="tab"
              aria-selected="false"
              data-settings-tab="about"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="12" y1="16" x2="12" y2="12"></line>
                <line x1="12" y1="8" x2="12.01" y2="8"></line>
              </svg>
              <span>Sobre</span>
            </button>
          </aside>

          <div class="settings-tabs-content">
            <div class="settings-tab-panel" data-settings-panel="general">
              <section class="crud-card settings-card">
                <div class="settings-card-header">
                  <h3>Matriz</h3>
                </div>
                <div id="hq-current-slot"></div>
                <form id="hq-form" class="entity-form">
                  <label class="metric-input">
                    <span>Nome da Matriz</span>
                    <input
                      id="hq-name"
                      type="text"
                      placeholder="Ex: Matriz / CD Central"
                      value="Matriz"
                    />
                  </label>
                  <div class="metric-input">
                    <label for="hq-address"><span>CEP ou endereço da Matriz</span></label>
                    <div class="address-field-row">
                      <input
                        id="hq-address"
                        type="text"
                        placeholder="Digite o CEP ou endereço"
                        required
                      />
                      <input
                        id="hq-number"
                        class="input-street-number"
                        type="text"
                        placeholder="Nº"
                        title="Número"
                      />
                      <button
                        type="button"
                        id="hq-preview-btn"
                        class="btn-icon-square"
                        title="Localizar Matriz no mapa"
                        aria-label="Localizar Matriz no mapa"
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon>
                          <line x1="8" y1="2" x2="8" y2="18"></line>
                          <line x1="16" y1="6" x2="16" y2="22"></line>
                        </svg>
                      </button>
                    </div>
                  </div>
                  <div id="hq-resolved-preview" class="resolved-address-box is-hidden"></div>
                  <div class="settings-actions-right">
                    <button type="submit" class="btn-primary-sm">Salvar Matriz</button>
                  </div>
                </form>
              </section>

              <section class="crud-card settings-card">
                <div class="settings-card-header">
                  <h3>Saída e Retorno Padrão</h3>
                </div>
                <div class="settings-endpoints-grid">
                  <div class="settings-endpoint-field">
                    <span class="endpoint-field-label">
                      <i class="endpoint-dot endpoint-dot-start"></i>
                      Início (Saída)
                    </span>
                    <button type="button" id="settings-start-btn" class="endpoint-trigger endpoint-trigger-full">
                      <span id="settings-start-label">Matriz</span>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
                        <polyline points="6 9 12 15 18 9"></polyline>
                      </svg>
                    </button>
                  </div>

                  <div class="settings-endpoint-field">
                    <span class="endpoint-field-label">
                      <i class="endpoint-dot endpoint-dot-end"></i>
                      Fim (Retorno)
                    </span>
                    <button type="button" id="settings-end-btn" class="endpoint-trigger endpoint-trigger-full">
                      <span id="settings-end-label">Matriz</span>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
                        <polyline points="6 9 12 15 18 9"></polyline>
                      </svg>
                    </button>
                  </div>
                </div>
              </section>
            </div>

            <div class="settings-tab-panel is-hidden" data-settings-panel="operation">
              <section class="crud-card settings-card">
                <div class="settings-card-header">
                  <h3>Operação, Diesel e Mapa</h3>
                  <span id="fuel-saved-badge" class="fuel-saved-badge is-hidden">Salvo</span>
                </div>
                <form id="fuel-form" class="entity-form">
                  <div class="settings-ops-grid">
                    <label class="metric-input">
                      <span>Preço do Diesel</span>
                      <div class="input-unit">
                        <input id="fuel-price" type="number" step="any" min="0.01" value="6.20" />
                        <em>R$/L</em>
                      </div>
                    </label>
                    <label class="metric-input">
                      <span>Consumo médio</span>
                      <div class="input-unit">
                        <input id="fuel-km-per-liter" type="number" step="any" min="0.1" value="3.5" />
                        <em>km/L</em>
                      </div>
                    </label>
                    <label class="metric-input">
                      <span>Descarregamento / loja</span>
                      <div class="input-unit">
                        <input id="unloading-minutes" type="number" step="1" min="0" value="20" />
                        <em>min</em>
                      </div>
                    </label>
                    <label class="metric-input">
                      <span>Capacidade padrão do veículo</span>
                      <div class="input-unit">
                        <input id="default-vehicle-capacity" type="number" step="1" min="1" value="2000" />
                        <em>kg</em>
                      </div>
                    </label>
                    <label class="metric-input">
                      <span>Horário de saída padrão</span>
                      <input id="default-departure-time" type="time" value="06:00" />
                    </label>
                    <label class="metric-input">
                      <span>Cidade padrão do mapa</span>
                      <div class="gmaps-autocomplete-wrap">
                        <input
                          id="default-map-city"
                          type="text"
                          autocomplete="off"
                          placeholder="Buscar cidade (ex: Campinas, SP)"
                          value="São Paulo, SP"
                        />
                        <div
                          id="default-map-city-suggestions"
                          class="gmaps-suggestions-menu is-hidden"
                        ></div>
                      </div>
                    </label>
                  </div>
                  <div class="settings-actions-right">
                    <button type="submit" class="btn-primary-sm">Salvar</button>
                  </div>
                </form>
              </section>
            </div>

            <div class="settings-tab-panel is-hidden" data-settings-panel="about">
              <section class="crud-card settings-card about-app-card">
                <div class="settings-card-header">
                  <h3>Sobre o aplicativo</h3>
                  <span class="about-version-pill">v${APP_INFO.version}</span>
                </div>
                <div class="about-app-hero">
                  <div class="about-app-mark" aria-hidden="true">
                    <img
                      src="/app-icon.png"
                      alt="${APP_INFO.name}"
                      class="about-app-icon-img"
                      draggable="false"
                    />
                  </div>
                  <div class="about-app-copy">
                    <strong class="about-app-name">${APP_INFO.name}</strong>
                    <span class="about-app-tagline">${APP_INFO.tagline}</span>
                  </div>
                </div>
                <p class="about-app-desc">${APP_INFO.description}</p>
                <div class="about-meta-grid">
                  <div class="about-meta-item">
                    <span class="about-meta-label">Versão</span>
                    <strong class="about-meta-value">v${APP_INFO.version}</strong>
                  </div>
                  <div class="about-meta-item">
                    <span class="about-meta-label">Plataforma</span>
                    <strong class="about-meta-value">${APP_INFO.platform}</strong>
                  </div>
                  <div class="about-meta-item">
                    <span class="about-meta-label">Roteirização</span>
                    <strong class="about-meta-value">${APP_INFO.routingEngine}</strong>
                  </div>
                  <div class="about-meta-item">
                    <span class="about-meta-label">Mapas</span>
                    <strong class="about-meta-value">${APP_INFO.mapsEngine}</strong>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderCurrentHeadquarters(): void {
    const slot = document.getElementById('hq-current-slot');
    if (!slot) return;

    const hq = this.settings.headquarters;
    if (!hq) {
      slot.innerHTML = '';
      return;
    }

    slot.innerHTML = `
      <div class="entity-card">
        <div class="entity-info">
          <div class="entity-title-row">
            <strong class="entity-title">${this.escapeHtml(hq.label)}</strong>
            <span class="time-badge">Ativa</span>
          </div>
          <span class="entity-sub" title="${this.escapeHtml(hq.address)}">
            ${this.escapeHtml(hq.address)}
          </span>
        </div>
        <div class="entity-actions">
          <button
            type="button"
            id="hq-clear-btn"
            class="entity-delete"
            title="Remover Matriz"
            aria-label="Remover Matriz"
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
      </div>
    `;

    document.getElementById('hq-clear-btn')?.addEventListener('click', () => {
      this.eventBus.emit('settings:hq-clear-requested', undefined);
    });
  }

  private renderEndpointsState(): void {
    const startLabel = document.getElementById('settings-start-label');
    const endLabel = document.getElementById('settings-end-label');

    if (startLabel) {
      startLabel.textContent = this.resolveEndpointLabel(
        this.globalStartId,
        'Sem saída fixa'
      );
    }
    if (endLabel) {
      endLabel.textContent = this.resolveEndpointLabel(
        this.globalEndId,
        'Sem retorno'
      );
    }
  }

  private syncFuelInputs(): void {
    const priceInput = document.getElementById('fuel-price') as HTMLInputElement | null;
    const kmInput = document.getElementById(
      'fuel-km-per-liter'
    ) as HTMLInputElement | null;
    const unloadInput = document.getElementById(
      'unloading-minutes'
    ) as HTMLInputElement | null;
    const capacityInput = document.getElementById(
      'default-vehicle-capacity'
    ) as HTMLInputElement | null;
    const departureInput = document.getElementById(
      'default-departure-time'
    ) as HTMLInputElement | null;
    const mapCityInput = document.getElementById(
      'default-map-city'
    ) as HTMLInputElement | null;
    if (priceInput) priceInput.value = String(this.settings.dieselPricePerLiter);
    if (kmInput) kmInput.value = String(this.settings.truckKmPerLiter);
    if (unloadInput) {
      unloadInput.value = String(this.settings.unloadingMinutesPerStore);
    }
    if (capacityInput) {
      capacityInput.value = String(this.settings.defaultVehicleCapacityKg);
    }
    if (departureInput) {
      departureInput.value = this.settings.defaultDepartureTime;
    }
    if (mapCityInput) {
      mapCityInput.value = this.settings.defaultMapCity;
    }
  }

  private bindFormEvents(): void {
    this.container
      .querySelectorAll<HTMLButtonElement>('[data-settings-tab]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset.settingsTab as SettingsSubTab | undefined;
          if (tab) this.switchSubTab(tab);
        });
      });

    const form = document.getElementById('hq-form') as HTMLFormElement | null;
    const nameInput = document.getElementById('hq-name') as HTMLInputElement | null;
    const addressInput = document.getElementById('hq-address') as HTMLInputElement | null;
    const numberInput = document.getElementById('hq-number') as HTMLInputElement | null;
    const previewBtn = document.getElementById('hq-preview-btn');
    const resolvedEl = document.getElementById('hq-resolved-preview');

    const triggerPreview = (): void => {
      const address = addressInput?.value.trim() ?? '';
      const name = nameInput?.value.trim() || 'Matriz';
      const streetNumber = numberInput?.value.trim() ?? '';
      if (address.length < 4) return;

      this.eventBus.emit('settings:hq-preview-requested', {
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

    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = nameInput?.value.trim() || 'Matriz';
      const address = addressInput?.value.trim() ?? '';
      const streetNumber = numberInput?.value.trim() ?? '';
      if (!address) return;

      this.eventBus.emit('settings:hq-save-requested', {
        name,
        address,
        streetNumber,
      });

      if (addressInput) addressInput.value = '';
      if (numberInput) numberInput.value = '';
      if (resolvedEl) {
        resolvedEl.textContent = '';
        resolvedEl.classList.add('is-hidden');
      }
    });

    document
      .getElementById('settings-start-btn')
      ?.addEventListener('click', (event) => {
        event.stopPropagation();
        const anchor = event.currentTarget as HTMLElement;
        this.dropdown.open({
          anchor,
          options: this.buildEndpointOptions('Sem saída fixa'),
          selectedValue: this.globalStartId,
          placeholder: 'Buscar local de saída...',
          emptyText: 'Nenhum local encontrado',
          onSelect: (value) => {
            this.eventBus.emit('matrix:endpoints-changed', {
              startId: value ?? 'none',
              endId: this.globalEndId,
            });
          },
        });
      });

    document
      .getElementById('settings-end-btn')
      ?.addEventListener('click', (event) => {
        event.stopPropagation();
        const anchor = event.currentTarget as HTMLElement;
        this.dropdown.open({
          anchor,
          options: this.buildEndpointOptions('Sem retorno'),
          selectedValue: this.globalEndId,
          placeholder: 'Buscar local de retorno...',
          emptyText: 'Nenhum local encontrado',
          onSelect: (value) => {
            this.eventBus.emit('matrix:endpoints-changed', {
              startId: this.globalStartId,
              endId: value ?? 'none',
            });
          },
        });
      });

    const mapCityInput = document.getElementById(
      'default-map-city'
    ) as HTMLInputElement | null;
    const mapCityMenu = document.getElementById('default-map-city-suggestions');

    const hideCitySuggestions = (): void => {
      mapCityMenu?.classList.add('is-hidden');
    };

    const showCitySuggestions = async (query: string): Promise<void> => {
      if (!mapCityMenu) return;
      const matches = await this.cityCatalog.search(query, 8);
      if (matches.length === 0) {
        mapCityMenu.classList.add('is-hidden');
        return;
      }
      mapCityMenu.innerHTML = matches
        .map(
          (city) => `
          <button
            type="button"
            class="gmaps-suggestion-item"
            data-city-option="${this.escapeHtml(city)}"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
              <circle cx="12" cy="10" r="3"></circle>
            </svg>
            <span class="gmaps-suggestion-text">
              <strong>${this.escapeHtml(city)}</strong>
            </span>
          </button>`
        )
        .join('');
      mapCityMenu.classList.remove('is-hidden');

      mapCityMenu
        .querySelectorAll<HTMLButtonElement>('[data-city-option]')
        .forEach((btn) => {
          btn.addEventListener('mousedown', (event) => {
            event.preventDefault();
            const chosen = btn.dataset.cityOption;
            if (chosen && mapCityInput) {
              mapCityInput.value = chosen;
            }
            hideCitySuggestions();
          });
        });
    };

    mapCityInput?.addEventListener('focus', () => {
      void showCitySuggestions(mapCityInput.value);
    });
    mapCityInput?.addEventListener('input', () => {
      void showCitySuggestions(mapCityInput.value);
    });
    mapCityInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') hideCitySuggestions();
    });
    mapCityInput?.addEventListener('blur', () => {
      window.setTimeout(hideCitySuggestions, 120);
    });

    const fuelForm = document.getElementById('fuel-form') as HTMLFormElement | null;
    fuelForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      const price = Number(
        (document.getElementById('fuel-price') as HTMLInputElement | null)?.value
      );
      const kmPerLiter = Number(
        (document.getElementById('fuel-km-per-liter') as HTMLInputElement | null)
          ?.value
      );
      const unloadingMinutes = Number(
        (document.getElementById('unloading-minutes') as HTMLInputElement | null)
          ?.value
      );
      const defaultVehicleCapacityKg = Number(
        (
          document.getElementById(
            'default-vehicle-capacity'
          ) as HTMLInputElement | null
        )?.value
      );
      const defaultDepartureTime =
        (
          document.getElementById(
            'default-departure-time'
          ) as HTMLInputElement | null
        )?.value.trim() || '06:00';
      const defaultMapCity =
        (
          document.getElementById('default-map-city') as HTMLInputElement | null
        )?.value.trim() || 'São Paulo, SP';
      if (!Number.isFinite(price) || price <= 0) return;
      if (!Number.isFinite(kmPerLiter) || kmPerLiter <= 0) return;
      if (!Number.isFinite(unloadingMinutes) || unloadingMinutes < 0) return;
      if (!Number.isFinite(defaultVehicleCapacityKg) || defaultVehicleCapacityKg <= 0) {
        return;
      }

      this.eventBus.emit('settings:fuel-save-requested', {
        dieselPricePerLiter: price,
        truckKmPerLiter: kmPerLiter,
        unloadingMinutesPerStore: unloadingMinutes,
        defaultVehicleCapacityKg: Math.round(defaultVehicleCapacityKg),
        defaultDepartureTime,
        defaultMapCity,
      });

      const badge = document.getElementById('fuel-saved-badge');
      if (badge) {
        badge.classList.remove('is-hidden');
        window.setTimeout(() => badge.classList.add('is-hidden'), 1800);
      }
    });
  }

  private switchSubTab(tab: SettingsSubTab): void {
    this.activeSubTab = tab;
    this.dropdown.close();

    this.container
      .querySelectorAll<HTMLButtonElement>('[data-settings-tab]')
      .forEach((btn) => {
        const isActive = btn.dataset.settingsTab === this.activeSubTab;
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      });

    this.container
      .querySelectorAll<HTMLElement>('[data-settings-panel]')
      .forEach((panel) => {
        const isActive = panel.dataset.settingsPanel === this.activeSubTab;
        panel.classList.toggle('is-hidden', !isActive);
      });
  }

  private buildEndpointOptions(noneLabel: string): SelectOption[] {
    const hqLabel = this.settings.headquarters?.label ?? 'Matriz (não definida)';
    return [
      {
        value: 'headquarters',
        label: hqLabel,
        subtitle: 'Matriz configurada acima',
      },
      { value: 'none', label: noneLabel, subtitle: 'Não incluir ponto fixo' },
      ...this.stores.map((store) => ({
        value: store.id,
        label: store.name,
        subtitle: store.address,
      })),
    ];
  }

  private resolveEndpointLabel(endpointId: string, noneLabel: string): string {
    if (endpointId === 'none') return noneLabel;
    if (endpointId === 'headquarters') {
      return this.settings.headquarters?.label ?? 'Matriz (não definida)';
    }
    return this.stores.find((s) => s.id === endpointId)?.name ?? noneLabel;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
