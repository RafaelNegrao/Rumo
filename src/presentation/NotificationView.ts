import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';

export class NotificationView {
  private activeBanner: HTMLElement | null = null;
  private autoDismissTimer: number | null = null;
  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      this.dismiss();
    }
  };

  constructor(private readonly eventBus: EventBus<AppEvents>) {
    this.registerBusListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on(
      'itinerary:overwrite-confirmation-needed',
      ({ date, existingKm, existingDiesel }) => {
        this.showOverwritePrompt(date, existingKm, existingDiesel);
      }
    );

    this.eventBus.on(
      'itinerary:delete-confirmation-needed',
      ({ itineraryId, date, totalKm, totalDiesel }) => {
        this.showDeletePrompt(itineraryId, date, totalKm, totalDiesel);
      }
    );

    this.eventBus.on(
      'store:delete-confirmation-needed',
      ({ storeId, name, address }) => {
        this.showEntityDeletePrompt({
          title: `Apagar loja "${name}"?`,
          description: `${address ? `${address}. ` : ''}Itinerários já salvos no histórico permanecem intactos.`,
          onConfirm: () =>
            this.eventBus.emit('store:delete-requested', { storeId }),
        });
      }
    );

    this.eventBus.on(
      'driver:delete-confirmation-needed',
      ({ driverId, name, plate }) => {
        this.showEntityDeletePrompt({
          title: `Apagar motorista "${name}"?`,
          description: `${plate ? `Placa ${plate}. ` : ''}Itinerários já salvos no histórico permanecem intactos.`,
          onConfirm: () =>
            this.eventBus.emit('driver:delete-requested', { driverId }),
        });
      }
    );

    this.eventBus.on(
      'itinerary:unsaved-changes-confirmation-needed',
      ({ currentDate, targetDate }) => {
        this.showUnsavedChangesPrompt(currentDate, targetDate);
      }
    );

    this.eventBus.on('itinerary:saved', ({ date, overwritten }) => {
      this.showSavedToast(date, overwritten);
    });

    this.eventBus.on('nav:tab-changed', () => {
      this.dismiss();
    });
  }

  private showSavedToast(date: string, overwritten: boolean): void {
    this.dismiss();

    const formattedDate = this.formatDateBr(date);
    const banner = document.createElement('div');
    banner.className = 'app-notification app-notification-toast';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    banner.innerHTML = `
      <div class="app-notification-icon app-notification-icon-ok" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      </div>
      <div class="app-notification-body">
        <strong class="app-notification-title">
          ${overwritten ? 'Itinerário sobrescrito' : 'Itinerário salvo'}
        </strong>
        <p class="app-notification-desc">Registrado para ${formattedDate}.</p>
      </div>
    `;

    document.body.appendChild(banner);
    this.activeBanner = banner;
    this.autoDismissTimer = window.setTimeout(() => this.dismiss(), 2600);
  }

  private showOverwritePrompt(
    date: string,
    existingKm: number,
    existingDiesel: number
  ): void {
    this.dismiss();

    const formattedDate = this.formatDateBr(date);
    const kmText = existingKm.toFixed(1);
    const dieselText = existingDiesel.toFixed(2).replace('.', ',');

    const banner = document.createElement('div');
    banner.className = 'app-notification';
    banner.setAttribute('role', 'alertdialog');
    banner.setAttribute('aria-live', 'assertive');
    banner.innerHTML = `
      <div class="app-notification-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
          <line x1="16" y1="2" x2="16" y2="6"></line>
          <line x1="8" y1="2" x2="8" y2="6"></line>
          <line x1="3" y1="10" x2="21" y2="10"></line>
        </svg>
      </div>
      <div class="app-notification-body">
        <strong class="app-notification-title">Já existe um itinerário em ${formattedDate}</strong>
        <p class="app-notification-desc">
          Atual: ${kmText} km · R$ ${dieselText}. Deseja sobrescrever com as rotas atuais?
        </p>
        <div class="app-notification-actions">
          <button type="button" class="btn-outline app-notif-cancel">Cancelar</button>
          <button type="button" class="btn-primary-sm app-notif-confirm">Sobrescrever</button>
        </div>
      </div>
    `;

    banner
      .querySelector('.app-notif-cancel')
      ?.addEventListener('click', () => this.dismiss());

    banner
      .querySelector('.app-notif-confirm')
      ?.addEventListener('click', () => {
        this.dismiss();
        this.eventBus.emit('itinerary:save-requested', {
          date,
          overwrite: true,
        });
      });

    document.body.appendChild(banner);
    this.positionNearAnchor(banner, '#save-itinerary-btn');
    this.activeBanner = banner;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private showDeletePrompt(
    itineraryId: string,
    date: string,
    totalKm: number,
    totalDiesel: number
  ): void {
    this.dismiss();

    const formattedDate = this.formatDateBr(date);
    const kmText = totalKm.toFixed(1);
    const dieselText = totalDiesel.toFixed(2).replace('.', ',');

    const banner = document.createElement('div');
    banner.className = 'app-notification';
    banner.setAttribute('role', 'alertdialog');
    banner.setAttribute('aria-live', 'assertive');
    banner.innerHTML = `
      <div class="app-notification-icon app-notification-icon-danger" aria-hidden="true">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6"></path>
          <path d="M14 11v6"></path>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
        </svg>
      </div>
      <div class="app-notification-body">
        <strong class="app-notification-title">Apagar itinerário de ${formattedDate}?</strong>
        <p class="app-notification-desc">
          ${kmText} km · R$ ${dieselText}. Essa ação não pode ser desfeita.
        </p>
        <div class="app-notification-actions">
          <button type="button" class="btn-outline app-notif-cancel">Cancelar</button>
          <button type="button" class="btn-primary-sm app-notif-danger">Apagar</button>
        </div>
      </div>
    `;

    banner
      .querySelector('.app-notif-cancel')
      ?.addEventListener('click', () => this.dismiss());

    banner
      .querySelector('.app-notif-danger')
      ?.addEventListener('click', () => {
        this.dismiss();
        this.eventBus.emit('itinerary:delete-requested', { itineraryId });
      });

    document.body.appendChild(banner);
    this.activeBanner = banner;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private showEntityDeletePrompt(params: {
    title: string;
    description: string;
    onConfirm: () => void;
  }): void {
    this.dismiss();

    const banner = document.createElement('div');
    banner.className = 'app-notification';
    banner.setAttribute('role', 'alertdialog');
    banner.setAttribute('aria-live', 'assertive');
    banner.innerHTML = `
      <div class="app-notification-icon app-notification-icon-danger" aria-hidden="true">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6"></path>
          <path d="M14 11v6"></path>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
        </svg>
      </div>
      <div class="app-notification-body">
        <strong class="app-notification-title">${this.escapeHtml(params.title)}</strong>
        <p class="app-notification-desc">${this.escapeHtml(params.description)}</p>
        <div class="app-notification-actions">
          <button type="button" class="btn-outline app-notif-cancel">Cancelar</button>
          <button type="button" class="btn-primary-sm app-notif-danger">Apagar</button>
        </div>
      </div>
    `;

    banner
      .querySelector('.app-notif-cancel')
      ?.addEventListener('click', () => this.dismiss());

    banner
      .querySelector('.app-notif-danger')
      ?.addEventListener('click', () => {
        this.dismiss();
        params.onConfirm();
      });

    document.body.appendChild(banner);
    this.activeBanner = banner;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private showUnsavedChangesPrompt(
    currentDate: string,
    targetDate: string
  ): void {
    this.dismiss();

    const currentLabel = this.formatDateBr(currentDate);
    const targetLabel = this.formatDateBr(targetDate);

    const banner = document.createElement('div');
    banner.className = 'app-notification';
    banner.setAttribute('role', 'alertdialog');
    banner.setAttribute('aria-live', 'assertive');
    banner.innerHTML = `
      <div class="app-notification-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
          <line x1="12" y1="9" x2="12" y2="13"></line>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
      </div>
      <div class="app-notification-body">
        <strong class="app-notification-title">Alterações não salvas em ${currentLabel}</strong>
        <p class="app-notification-desc">
          Deseja salvar o itinerário atual antes de mudar para ${targetLabel}?
        </p>
        <div class="app-notification-actions">
          <button type="button" class="btn-outline app-notif-cancel">Cancelar</button>
          <button type="button" class="btn-outline app-notif-discard">Descartar</button>
          <button type="button" class="btn-primary-sm app-notif-confirm">Salvar</button>
        </div>
      </div>
    `;

    banner
      .querySelector('.app-notif-cancel')
      ?.addEventListener('click', () => this.dismiss());

    banner
      .querySelector('.app-notif-discard')
      ?.addEventListener('click', () => {
        this.dismiss();
        this.eventBus.emit('matrix:date-switch-confirmed', {
          currentDate,
          targetDate,
          action: 'discard',
        });
      });

    banner
      .querySelector('.app-notif-confirm')
      ?.addEventListener('click', () => {
        this.dismiss();
        this.eventBus.emit('matrix:date-switch-confirmed', {
          currentDate,
          targetDate,
          action: 'save',
        });
      });

    document.body.appendChild(banner);
    this.positionNearAnchor(banner, '#save-itinerary-btn');
    this.activeBanner = banner;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private positionNearAnchor(
    banner: HTMLElement,
    anchorSelector: string
  ): void {
    const anchor = document.querySelector<HTMLElement>(anchorSelector);
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    banner.classList.add('is-anchored');
    const bannerWidth = banner.offsetWidth || 360;
    const left = Math.max(
      12,
      Math.min(rect.right - bannerWidth, window.innerWidth - bannerWidth - 12)
    );
    const top = Math.max(48, rect.bottom + 8);
    banner.style.left = `${Math.round(left)}px`;
    banner.style.top = `${Math.round(top)}px`;
  }

  private dismiss(immediate = false): void {
    if (this.autoDismissTimer !== null) {
      window.clearTimeout(this.autoDismissTimer);
      this.autoDismissTimer = null;
    }
    const banner = this.activeBanner;
    if (!banner) return;
    this.activeBanner = null;
    window.removeEventListener('keydown', this.handleKeyDown);

    if (immediate) {
      banner.remove();
      return;
    }

    banner.classList.add('is-leaving');
    window.setTimeout(() => banner.remove(), 180);
  }

  private formatDateBr(isoDate: string): string {
    const [year, month, day] = isoDate.split('-');
    if (!year || !month || !day) return isoDate;
    return `${day}/${month}/${year}`;
  }
}
