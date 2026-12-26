import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { Driver } from '../domain/models/Driver';
import {
  DEFAULT_VEHICLE_CAPACITY_KG,
  TruckProfile,
} from '../domain/models/TruckProfile';
import { PanelResizer } from './components/PanelResizer';

export class DriversView {
  private readonly container: HTMLElement;
  private drivers: ReadonlyArray<Driver> = [];
  private editingDriverId: string | null = null;
  private searchQuery = '';
  private defaultVehicleCapacityKg = DEFAULT_VEHICLE_CAPACITY_KG;
  private defaultDepartureTime = '06:00';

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
    const form = document.getElementById('driver-form');
    const handle = document.getElementById('driver-split-resizer');
    if (!form || !handle) return;

    const resizer = new PanelResizer({
      handle,
      target: form,
      direction: 'right',
      minWidth: 280,
      maxWidth: () => Math.max(380, this.container.clientWidth * 0.65),
      storageKey: 'rumo:driver-form-width',
    });
    resizer.applySavedWidth();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.container.classList.toggle('is-hidden', tab !== 'drivers');
    });

    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
      if (
        this.editingDriverId &&
        !drivers.some((d) => d.id === this.editingDriverId)
      ) {
        this.exitEditMode();
      }
      this.renderListOnly();
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      this.defaultVehicleCapacityKg = settings.defaultVehicleCapacityKg;
      this.defaultDepartureTime = settings.defaultDepartureTime;
      const hint = document.getElementById('driver-departure-default-hint');
      if (hint) {
        hint.textContent = `Horário de partida (padrão: ${this.defaultDepartureTime})`;
      }
      if (!this.editingDriverId) {
        this.setInput('driver-weight', String(this.defaultVehicleCapacityKg));
      }
      this.renderListOnly();
    });
  }

  private renderShell(): void {
    this.container.innerHTML = `
      <div class="workspace-header">
        <h2>Motoristas</h2>
        <span id="drivers-count-badge" class="stops-count">0 motoristas</span>
      </div>

      <div class="crud-split">
        <form id="driver-form" class="crud-card crud-form-pane entity-form">
          <h3 id="driver-form-title">Novo Motorista</h3>
          <label class="metric-input">
            <span>Nome completo</span>
            <input
              id="driver-name"
              type="text"
              placeholder="Ex: João Silva"
              required
            />
          </label>
          <div class="form-row-2">
            <label class="metric-input">
              <span>Placa (opcional)</span>
              <input
                id="driver-plate"
                type="text"
                placeholder="Ex: ABC-1D23"
              />
            </label>
            <label class="metric-input">
              <span>Categoria CNH</span>
              <select id="driver-cnh">
                <option value="C">CNH Cat. C</option>
                <option value="D">CNH Cat. D</option>
                <option value="E" selected>CNH Cat. E</option>
              </select>
            </label>
          </div>
          <label class="metric-input">
            <span>Telefone / WhatsApp (opcional)</span>
            <input
              id="driver-phone"
              type="tel"
              placeholder="(11) 99999-9999"
            />
          </label>

          <div class="form-row-2">
            <label class="metric-input">
              <span>Peso suportado pelo veículo</span>
              <div class="input-unit">
                <input id="driver-weight" type="number" step="1" min="1" value="${this.defaultVehicleCapacityKg}" />
                <em>kg</em>
              </div>
            </label>
            <label class="metric-input">
              <span id="driver-departure-default-hint">Horário de partida (padrão: ${this.defaultDepartureTime})</span>
              <input
                id="driver-departure-time"
                type="time"
                title="Deixe em branco para usar o horário padrão definido em Configurações"
              />
            </label>
          </div>

          <div class="form-actions-row">
            <button type="submit" id="driver-submit-btn" class="btn-optimize">Cadastrar Motorista</button>
            <button type="button" id="driver-cancel-btn" class="btn-outline is-hidden">Cancelar</button>
          </div>
        </form>

        <div id="driver-split-resizer" class="panel-resizer" title="Arraste para redimensionar"></div>

        <div class="crud-card crud-list-card">
          <h3>Motoristas Cadastrados</h3>
          <div class="entity-search-wrap">
            <svg class="entity-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              id="drivers-search-input"
              type="search"
              class="entity-search-input"
              placeholder="Buscar motorista por nome, placa ou CNH..."
              aria-label="Buscar motoristas"
            />
          </div>
          <div id="drivers-list-slot" class="entity-list-slot"></div>
        </div>
      </div>
    `;
  }

  private renderListOnly(): void {
    const query = this.searchQuery.trim().toLowerCase();
    const filteredDrivers = query
      ? this.drivers.filter(
          (driver) =>
            driver.name.toLowerCase().includes(query) ||
            driver.plate.toLowerCase().includes(query) ||
            driver.licenseCategory.toLowerCase().includes(query) ||
            driver.phone.toLowerCase().includes(query)
        )
      : this.drivers;

    const badge = document.getElementById('drivers-count-badge');
    if (badge) {
      badge.textContent = query
        ? `${filteredDrivers.length}/${this.drivers.length}`
        : `${this.drivers.length} ${this.drivers.length === 1 ? 'motorista' : 'motoristas'}`;
    }

    const slot = document.getElementById('drivers-list-slot');
    if (!slot) return;

    if (this.drivers.length === 0) {
      slot.innerHTML = `
        <div class="empty-card">
          <strong>Nenhum motorista cadastrado</strong>
          <p>Cadastre seus motoristas e veículos ao lado para montar as rotas.</p>
        </div>
      `;
      return;
    }

    if (filteredDrivers.length === 0) {
      slot.innerHTML = `
        <div class="empty-card">
          <strong>Nenhum motorista encontrado</strong>
          <p>Tente buscar por outro nome, placa, CNH ou telefone.</p>
        </div>
      `;
      return;
    }

    const items = filteredDrivers
      .map((driver) => {
        const departureLabel = driver.departureTime
          ? `Saída ${driver.departureTime}`
          : `Saída ${this.defaultDepartureTime} (padrão)`;
        const meta = [
          driver.plate,
          `CNH ${driver.licenseCategory}`,
          `Capacidade ${driver.truckProfile.getCapacityKg()} kg`,
          departureLabel,
        ]
          .filter(Boolean)
          .join(' · ');

        const isEditing = driver.id === this.editingDriverId;

        return `
          <li class="entity-card ${isEditing ? 'is-editing' : ''}">
            <div class="entity-info">
              <strong class="entity-title">${this.escapeHtml(driver.name)}</strong>
              <span class="entity-sub">${this.escapeHtml(meta)}</span>
            </div>
            <div class="entity-actions">
              <button
                type="button"
                class="entity-edit"
                data-edit-driver-id="${driver.id}"
                title="Editar motorista"
                aria-label="Editar motorista"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 20h9"></path>
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                </svg>
              </button>
              <button
                type="button"
                class="entity-delete"
                data-delete-driver-id="${driver.id}"
                title="Excluir motorista"
                aria-label="Excluir motorista"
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

    slot
      .querySelectorAll<HTMLButtonElement>('[data-edit-driver-id]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const driver = this.drivers.find(
            (d) => d.id === button.dataset.editDriverId
          );
          if (driver) this.enterEditMode(driver);
        });
      });

    slot
      .querySelectorAll<HTMLButtonElement>('[data-delete-driver-id]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const driverId = button.dataset.deleteDriverId;
          if (!driverId) return;
          const driver = this.drivers.find((d) => d.id === driverId);
          if (!driver) return;
          this.eventBus.emit('driver:delete-confirmation-needed', {
            driverId: driver.id,
            name: driver.name,
            plate: driver.plate,
          });
        });
      });
  }

  private enterEditMode(driver: Driver): void {
    this.editingDriverId = driver.id;

    const title = document.getElementById('driver-form-title');
    const submitBtn = document.getElementById('driver-submit-btn');
    const cancelBtn = document.getElementById('driver-cancel-btn');

    if (title) title.textContent = 'Editar Motorista';
    if (submitBtn) submitBtn.textContent = 'Salvar Alterações';
    cancelBtn?.classList.remove('is-hidden');

    this.setInput('driver-name', driver.name);
    this.setInput('driver-plate', driver.plate);
    this.setInput('driver-cnh', driver.licenseCategory);
    this.setInput('driver-phone', driver.phone);
    this.setInput('driver-weight', String(driver.truckProfile.getCapacityKg()));
    this.setInput('driver-departure-time', driver.departureTime ?? '');

    this.renderListOnly();
    document.getElementById('driver-name')?.focus();
  }

  private exitEditMode(): void {
    this.editingDriverId = null;

    const title = document.getElementById('driver-form-title');
    const submitBtn = document.getElementById('driver-submit-btn');
    const cancelBtn = document.getElementById('driver-cancel-btn');
    const form = document.getElementById('driver-form') as HTMLFormElement | null;

    if (title) title.textContent = 'Novo Motorista';
    if (submitBtn) submitBtn.textContent = 'Cadastrar Motorista';
    cancelBtn?.classList.add('is-hidden');
    form?.reset();
    this.setInput('driver-weight', String(this.defaultVehicleCapacityKg));

    this.renderListOnly();
  }

  private bindFormEvents(): void {
    const form = document.getElementById('driver-form') as HTMLFormElement | null;
    const cancelBtn = document.getElementById('driver-cancel-btn');
    const searchInput = document.getElementById(
      'drivers-search-input'
    ) as HTMLInputElement | null;

    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.renderListOnly();
    });

    cancelBtn?.addEventListener('click', () => this.exitEditMode());

    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = this.readInput('driver-name');
      const plate = this.readInput('driver-plate');
      const licenseCategory = this.readInput('driver-cnh') || 'E';
      const phone = this.readInput('driver-phone');
      if (!name) return;

      const capacityKg = this.readNumber(
        'driver-weight',
        this.defaultVehicleCapacityKg
      );
      const departureTime = this.readInput('driver-departure-time');
      const truckProfile = TruckProfile.fromCapacityKg(capacityKg);

      if (this.editingDriverId) {
        this.eventBus.emit('driver:update-requested', {
          driverId: this.editingDriverId,
          name,
          licenseCategory,
          plate,
          phone,
          truckProfile,
          originAddress: '',
          originNumber: '',
          departureTime,
        });
      } else {
        this.eventBus.emit('driver:create-requested', {
          name,
          licenseCategory,
          plate,
          phone,
          truckProfile,
          originAddress: '',
          originNumber: '',
          departureTime,
        });
      }

      this.exitEditMode();
    });
  }

  private setInput(id: string, value: string): void {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.value = value;
  }

  private readInput(id: string): string {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    return el?.value.trim() ?? '';
  }

  private readNumber(id: string, fallback: number): number {
    const parsed = Number(this.readInput(id));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
