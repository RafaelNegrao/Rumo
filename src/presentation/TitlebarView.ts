import { getCurrentWindow } from '@tauri-apps/api/window';
import { APP_INFO } from '../core/AppInfo';

export class TitlebarView {
  private readonly container: HTMLElement;

  constructor(containerId: string) {
    const element = document.getElementById(containerId);
    if (!element) {
      throw new Error(`Container #${containerId} not found`);
    }
    this.container = element;
    this.render();
    this.bindEvents();
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="titlebar-drag" data-tauri-drag-region>
        <div class="titlebar-brand" data-tauri-drag-region>
          <span class="titlebar-mark" data-tauri-drag-region>
            <img
              src="/app-icon.png"
              alt="${APP_INFO.name}"
              class="titlebar-icon-img"
              draggable="false"
              data-tauri-drag-region
            />
          </span>
          <strong class="titlebar-name" data-tauri-drag-region>${APP_INFO.name}</strong>
          <span class="titlebar-version" data-tauri-drag-region>v${APP_INFO.version}</span>
        </div>
      </div>

      <div class="titlebar-controls">
        <button
          type="button"
          id="win-min-btn"
          class="win-btn"
          title="Minimizar"
          aria-label="Minimizar"
        >
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4">
            <line x1="2" y1="6" x2="10" y2="6"></line>
          </svg>
        </button>
        <button
          type="button"
          id="win-max-btn"
          class="win-btn"
          title="Maximizar"
          aria-label="Maximizar"
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3">
            <rect x="2" y="2" width="8" height="8" rx="1.2"></rect>
          </svg>
        </button>
        <button
          type="button"
          id="win-close-btn"
          class="win-btn win-btn-close"
          title="Fechar"
          aria-label="Fechar"
        >
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">
            <line x1="2.5" y1="2.5" x2="9.5" y2="9.5"></line>
            <line x1="9.5" y1="2.5" x2="2.5" y2="9.5"></line>
          </svg>
        </button>
      </div>
    `;
  }

  private bindEvents(): void {
    const dragRegion = this.container.querySelector('.titlebar-drag');

    dragRegion?.addEventListener('mousedown', (event) => {
      const mouseEvent = event as MouseEvent;
      if (mouseEvent.buttons !== 1) return;
      if (mouseEvent.detail === 2) {
        void this.withWindow((win) => win.toggleMaximize());
      } else {
        void this.withWindow((win) => win.startDragging());
      }
    });

    document.getElementById('win-min-btn')?.addEventListener('click', () => {
      void this.withWindow((win) => win.minimize());
    });

    document.getElementById('win-max-btn')?.addEventListener('click', () => {
      void this.withWindow((win) => win.toggleMaximize());
    });

    document.getElementById('win-close-btn')?.addEventListener('click', () => {
      void this.withWindow((win) => win.close());
    });
  }

  private async withWindow(
    action: (win: ReturnType<typeof getCurrentWindow>) => Promise<void>
  ): Promise<void> {
    try {
      await action(getCurrentWindow());
    } catch {
      // No-op when running in standard web browser outside Tauri
    }
  }
}
