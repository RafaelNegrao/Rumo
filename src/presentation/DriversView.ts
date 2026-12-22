import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { Driver } from '../domain/models/Driver';
import { TruckProfile } from '../domain/models/TruckProfile';
import { PanelResizer } from './components/PanelResizer';

const PREVIEW_DEBOUNCE_MS = 650;

export class DriversView {
  private readonly container: HTMLElement;
  private drivers: ReadonlyArray<Driver> = [];
  private editingDriverId: string | null = null;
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
      this.renderListOnly();
    });

    this.eventBus.on('driver:origin-resolved', ({ fullAddress }) => {
      const resolvedEl = document.getElementById('driver-origin-resolved');
      if (resolvedEl) {
        resolvedEl.textContent = fullAddress;
        resolvedEl.classList.remove('is-hidden');
      }
    });
  }

  private renderShell(): void {
    const defaults = TruckProfile.createDefault();

    this.container.innerHTML = `
      <div class="workspace-header">
        <h2>Motoristas</h2>
        <span id="drivers-count-badge" class="stops-count">0 motoristas</span>
      </div>

      <div class="crud-split">
        <form id="driver-form" class="crud-card crud-form-pane entity-form">
          <h3 id="driver-form-title">Novo Motorista</h3>
          <input
            id="driver-name"
            type="text"
            placeholder="Nome completo do motorista"
            required
          />
          <div class="form-row-2">
            <input
              id="driver-plate"
              type="text"
              placeholder="Placa (opcional)"
            />
            <select id="driver-cnh">
              <option value="C">CNH Cat. C</option>
              <option value="D">CNH Cat. D</option>
              <option value="E" selected>CNH Cat. E</option>
            </select>
          </div>
          <input
            id="driver-phone"
            type="tel"
            placeholder="Telefone / WhatsApp (opcional)"
          />

          <div class="truck-subblock">
            <label class="metric-input">
              <span>Peso suportado pelo caminhão</span>
              <div class="input-unit">
                <input id="driver-weight" type="number" step="any" min="0" value="${defaults.weightTons}" />
                <em>t</em>
              </div>
            </label>
          </div>

          <div class="truck-subblock">
            <span class="truck-drawer-header">Local de saída próprio (opcional)</span>
            <div class="address-field-row">
              <input
                id="driver-origin-address"
                type="text"
                placeholder="CEP ou endereço (vazio = Matriz)"
              />
              <input
                id="driver-origin-number"
                class="input-street-number"
                type="text"
                placeholder="Nº"
              />
              <button
                type="button"
                id="driver-origin-preview-btn"
                class="btn-icon-square"
                title="Ver local de saída no mapa"
                aria-label="Ver local de saída no mapa"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon>
                  <line x1="8" y1="2" x2="8" y2="18"></line>
                  <line x1="16" y1="6" x2="16" y2="22"></line>
                </svg>
              </button>
            </div>
            <div id="driver-origin-resolved" class="resolved-address-box is-hidden"></div>
          </div>

          <div class="form-actions-row">
            <button type="submit" id="driver-submit-btn" class="btn-optimize">Cadastrar Motorista</button>
            <button type="button" id="driver-cancel-btn" class="btn-outline is-hidden">Cancelar</button>
          </div>
        </form>

        <div id="driver-split-resizer" class="panel-resizer" title="Arraste para redimensionar"></div>

        <div class="crud-card crud-list-card">
          <h3>Motoristas Cadastrados</h3>
          <div id="drivers-list-slot" class="entity-list-slot"></div>
        </div>
      </div>
    `;
  }

  private renderListOnly(): void {
    const badge = document.getElementById('drivers-count-badge');
    if (badge) {
      badge.textContent = `${this.drivers.length} ${this.drivers.length === 1 ? 'motorista' : 'motoristas'}`;
    }

    const slot = document.getElementById('drivers-list-slot');
    if (!slot) return;

    if (this.drivers.length === 0) {
      slot.innerHTML = `
        <div class="empty-card">
          <strong>Nenhum motorista cadastrado</strong>
          <p>Cadastre seus motoristas e caminhões ao lado para montar as rotas.</p>
        </div>
      `;
      return;
    }

    const items = this.drivers
      .map((driver) => {
        const meta = [
          driver.plate,
          `CNH ${driver.licenseCategory}`,
          `Capacidade ${driver.truckProfile.weightTons}t`,
        ]
          .filter(Boolean)
          .join(' · ');

        const originText = driver.customOrigin
          ? `Saída própria: ${driver.customOrigin.address}`
          : 'Saída: Matriz padrão';
        const isEditing = driver.id === this.editingDriverId;

        return `
          <li class="entity-card ${isEditing ? 'is-editing' : ''}">
            <div class="entity-info">
              <strong class="entity-title">${this.escapeHtml(driver.name)}</strong>
              <span class="entity-sub">${this.escapeHtml(meta)}</span>
              <span class="entity-sub" title="${this.escapeHtml(originText)}">${this.escapeHtml(originText)}</span>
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
              >
                &times;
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
          if (this.editingDriverId === driverId) this.exitEditMode();
          this.eventBus.emit('driver:delete-requested', { driverId });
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
    this.setInput('driver-weight', String(driver.truckProfile.weightTons));
    this.setInput('driver-origin-address', driver.customOrigin?.address ?? '');
    this.setInput('driver-origin-number', '');

    this.renderListOnly();
    document.getElementById('driver-name')?.focus();
  }

  private exitEditMode(): void {
    this.editingDriverId = null;

    const title = document.getElementById('driver-form-title');
    const submitBtn = document.getElementById('driver-submit-btn');
    const cancelBtn = document.getElementById('driver-cancel-btn');
    const form = document.getElementById('driver-form') as HTMLFormElement | null;
    const resolvedEl = document.getElementById('driver-origin-resolved');

    if (title) title.textContent = 'Novo Motorista';
    if (submitBtn) submitBtn.textContent = 'Cadastrar Motorista';
    cancelBtn?.classList.add('is-hidden');
    form?.reset();
    if (resolvedEl) {
      resolvedEl.textContent = '';
      resolvedEl.classList.add('is-hidden');
    }

    this.renderListOnly();
  }

  private bindFormEvents(): void {
    const form = document.getElementById('driver-form') as HTMLFormElement | null;
    const originAddrInput = document.getElementById(
      'driver-origin-address'
    ) as HTMLInputElement | null;
    const originNumInput = document.getElementById(
      'driver-origin-number'
    ) as HTMLInputElement | null;
    const previewBtn = document.getElementById('driver-origin-preview-btn');
    const cancelBtn = document.getElementById('driver-cancel-btn');

    const triggerPreview = (): void => {
      const address = originAddrInput?.value.trim() ?? '';
      const streetNumber = originNumInput?.value.trim() ?? '';
      if (address.length < 4) return;
      this.eventBus.emit('driver:origin-preview-requested', {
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

    originAddrInput?.addEventListener('input', schedulePreview);
    originNumInput?.addEventListener('input', schedulePreview);
    previewBtn?.addEventListener('click', triggerPreview);
    cancelBtn?.addEventListener('click', () => this.exitEditMode());

    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = this.readInput('driver-name');
      const plate = this.readInput('driver-plate');
      const licenseCategory = this.readInput('driver-cnh') || 'E';
      const phone = this.readInput('driver-phone');
      const originAddress = this.readInput('driver-origin-address');
      const originNumber = this.readInput('driver-origin-number');
      if (!name) return;

      const truckProfile = new TruckProfile({
        weightTons: this.readNumber('driver-weight', 23),
      });

      if (this.editingDriverId) {
        this.eventBus.emit('driver:update-requested', {
          driverId: this.editingDriverId,
          name,
          licenseCategory,
          plate,
          phone,
          truckProfile,
          originAddress,
          originNumber,
        });
      } else {
        this.eventBus.emit('driver:create-requested', {
          name,
          licenseCategory,
          plate,
          phone,
          truckProfile,
          originAddress,
          originNumber,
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
