import { AppEvents, NavigationTab } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';

interface NavItemConfig {
  tab: NavigationTab;
  label: string;
  icon: string;
}

const TOP_NAV_ITEMS: ReadonlyArray<NavItemConfig> = [
  {
    tab: 'home',
    label: 'Início',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1V9.5z"></path>
    </svg>`,
  },
  {
    tab: 'routes',
    label: 'Rotas',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1.5"></rect>
      <rect x="14" y="3" width="7" height="7" rx="1.5"></rect>
      <rect x="14" y="14" width="7" height="7" rx="1.5"></rect>
      <rect x="3" y="14" width="7" height="7" rx="1.5"></rect>
    </svg>`,
  },
  {
    tab: 'itineraries',
    label: 'Itinerários por Dia',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="16" y1="2" x2="16" y2="6"></line>
      <line x1="8" y1="2" x2="8" y2="6"></line>
      <line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>`,
  },
  {
    tab: 'stores',
    label: 'Lojas',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 9l2-5h14l2 5"></path>
      <path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"></path>
      <path d="M5 12v8h14v-8"></path>
      <path d="M9 20v-5h6v5"></path>
    </svg>`,
  },
  {
    tab: 'drivers',
    label: 'Motoristas',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path>
      <circle cx="9" cy="7" r="4"></circle>
      <path d="M22 21v-2a4 4 0 0 0-3-3.87"></path>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
    </svg>`,
  },
];

export class NavigationRailView {
  private readonly container: HTMLElement;
  private activeTab: NavigationTab = 'home';
  private isChatOpen = false;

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
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      if (this.activeTab === tab) return;
      this.activeTab = tab;
      this.render();
    });

    this.eventBus.on('chat:visibility-changed', ({ isOpen }) => {
      if (this.isChatOpen === isOpen) return;
      this.isChatOpen = isOpen;
      this.render();
    });
  }

  private render(): void {
    const topButtons = TOP_NAV_ITEMS.map(
      (item) => `
      <button
        type="button"
        class="rail-btn ${this.activeTab === item.tab ? 'is-active' : ''}"
        data-nav-tab="${item.tab}"
        data-tooltip="${item.label}"
        aria-label="${item.label}"
      >
        ${item.icon}
      </button>`
    ).join('');

    this.container.innerHTML = `
      <div class="rail-group">${topButtons}</div>
      <div class="rail-group">
        <button
          type="button"
          class="rail-btn rail-btn-ai ${this.isChatOpen ? 'is-active' : ''}"
          data-chat-toggle="true"
          data-tooltip="Assistente IA"
          aria-label="Assistente IA"
          aria-pressed="${this.isChatOpen}"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
            <path d="M12 8.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1z" fill="currentColor" stroke="none"></path>
          </svg>
        </button>
        <button
          type="button"
          class="rail-btn ${this.activeTab === 'settings' ? 'is-active' : ''}"
          data-nav-tab="settings"
          data-tooltip="Configurações (Matriz)"
          aria-label="Configurações"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
          </svg>
        </button>
      </div>
    `;

    this.bindDomEvents();
  }

  private bindDomEvents(): void {
    this.container
      .querySelectorAll<HTMLButtonElement>('[data-nav-tab]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const tab = button.dataset.navTab as NavigationTab | undefined;
          if (!tab) return;
          this.activeTab = tab;
          this.render();
          this.eventBus.emit('nav:tab-changed', { tab });
        });
      });

    this.container
      .querySelector<HTMLButtonElement>('[data-chat-toggle]')
      ?.addEventListener('click', () => {
        this.eventBus.emit('chat:toggle-requested', undefined);
      });
  }
}
