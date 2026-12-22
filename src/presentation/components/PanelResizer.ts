export interface PanelResizerConfig {
  handle: HTMLElement;
  target: HTMLElement;
  direction: 'left' | 'right';
  minWidth: number;
  maxWidth: () => number;
  storageKey?: string;
  onResize?: () => void;
}

export class PanelResizer {
  private isDragging = false;
  private startX = 0;
  private startWidth = 0;
  private savedWidth: number | null = null;

  constructor(private readonly config: PanelResizerConfig) {
    this.savedWidth = this.loadSavedWidth();
    this.bindEvents();
  }

  public applySavedWidth(): void {
    if (this.savedWidth === null) return;
    const clamped = this.clampWidth(this.savedWidth);
    this.config.target.style.width = `${clamped}px`;
  }

  private bindEvents(): void {
    this.config.handle.addEventListener('mousedown', (event) => {
      event.preventDefault();
      this.startDrag(event.clientX);
    });

    window.addEventListener('mousemove', (event) => {
      if (!this.isDragging) return;
      this.handleDrag(event.clientX);
    });

    window.addEventListener('mouseup', () => {
      if (!this.isDragging) return;
      this.endDrag();
    });
  }

  private startDrag(clientX: number): void {
    this.isDragging = true;
    this.startX = clientX;
    this.startWidth = this.config.target.getBoundingClientRect().width;

    this.config.handle.classList.add('is-dragging');
    this.config.target.classList.add('is-resizing');
    document.body.classList.add('is-col-resizing');
  }

  private handleDrag(clientX: number): void {
    const delta =
      this.config.direction === 'left'
        ? this.startX - clientX
        : clientX - this.startX;

    const nextWidth = this.clampWidth(this.startWidth + delta);
    this.savedWidth = nextWidth;
    this.config.target.style.width = `${nextWidth}px`;
    this.config.onResize?.();
  }

  private endDrag(): void {
    this.isDragging = false;
    this.config.handle.classList.remove('is-dragging');
    this.config.target.classList.remove('is-resizing');
    document.body.classList.remove('is-col-resizing');

    if (this.config.storageKey && this.savedWidth !== null) {
      localStorage.setItem(this.config.storageKey, String(Math.round(this.savedWidth)));
    }
    this.config.onResize?.();
  }

  private clampWidth(width: number): number {
    return Math.max(this.config.minWidth, Math.min(width, this.config.maxWidth()));
  }

  private loadSavedWidth(): number | null {
    if (!this.config.storageKey) return null;
    const raw = localStorage.getItem(this.config.storageKey);
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
}
