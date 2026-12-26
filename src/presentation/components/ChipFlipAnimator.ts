export class ChipFlipAnimator {
  private readonly snapshots = new Map<string, DOMRect>();
  private overlayEl: HTMLElement | null = null;
  private overlayCleanupTimer: number | null = null;

  public capture(container: HTMLElement): void {
    this.clearOverlay();
    this.snapshots.clear();
    container
      .querySelectorAll<HTMLElement>('.store-chip[data-chip-key]')
      .forEach((chip) => {
        const key = chip.dataset.chipKey;
        if (key) {
          this.snapshots.set(key, chip.getBoundingClientRect());
        }
      });
  }

  public play(container: HTMLElement, durationMs = 420): void {
    if (this.snapshots.size === 0) return;

    const boardRect = container
      .querySelector<HTMLElement>('.routes-board-scroll')
      ?.getBoundingClientRect();

    const sameRowMoves: HTMLElement[] = [];
    let hasCrossRowGhosts = false;

    container
      .querySelectorAll<HTMLElement>('.store-chip[data-chip-key]')
      .forEach((chip) => {
        const key = chip.dataset.chipKey;
        if (!key) return;

        const previous = this.snapshots.get(key);
        if (!previous) return;

        const current = chip.getBoundingClientRect();
        const dx = previous.left - current.left;
        const dy = previous.top - current.top;

        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

        if (boardRect) {
          const fromOutOfView =
            previous.bottom < boardRect.top || previous.top > boardRect.bottom;
          const toOutOfView =
            current.bottom < boardRect.top || current.top > boardRect.bottom;
          if (fromOutOfView && toOutOfView) return;
        }

        if (Math.abs(dy) > 28) {
          hasCrossRowGhosts = true;
          this.animateCrossRowGhost(
            chip,
            previous,
            current,
            durationMs,
            boardRect
          );
          return;
        }

        chip.style.transition = 'none';
        chip.style.transform = `translate(${dx}px, ${dy}px)`;
        sameRowMoves.push(chip);
      });

    if (sameRowMoves.length > 0) {
      void container.offsetHeight;

      sameRowMoves.forEach((chip) => {
        chip.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        chip.style.transform = 'translate(0, 0)';

        window.setTimeout(() => {
          chip.style.transition = '';
          chip.style.transform = '';
        }, durationMs + 30);
      });
    }

    if (hasCrossRowGhosts) {
      this.overlayCleanupTimer = window.setTimeout(() => {
        this.clearOverlay();
      }, durationMs + 50);
    }

    this.snapshots.clear();
  }

  private ensureClippedOverlay(boardRect?: DOMRect): HTMLElement {
    if (this.overlayEl) return this.overlayEl;

    const overlay = document.createElement('div');
    overlay.style.position = 'fixed';
    overlay.style.pointerEvents = 'none';
    overlay.style.overflow = 'hidden';
    overlay.style.zIndex = '9999';

    if (boardRect) {
      overlay.style.left = `${boardRect.left}px`;
      overlay.style.top = `${boardRect.top}px`;
      overlay.style.width = `${boardRect.width}px`;
      overlay.style.height = `${boardRect.height}px`;
    } else {
      overlay.style.inset = '0';
    }

    document.body.appendChild(overlay);
    this.overlayEl = overlay;
    return overlay;
  }

  private animateCrossRowGhost(
    targetChip: HTMLElement,
    from: DOMRect,
    to: DOMRect,
    durationMs: number,
    boardRect?: DOMRect
  ): void {
    const overlay = this.ensureClippedOverlay(boardRect);
    const offsetLeft = boardRect ? boardRect.left : 0;
    const offsetTop = boardRect ? boardRect.top : 0;

    const ghost = targetChip.cloneNode(true) as HTMLElement;
    ghost.classList.add('is-flip-ghost');
    if (targetChip.closest('.is-columns-layout')) {
      ghost.classList.add('is-columns-chip');
    }
    ghost.style.position = 'absolute';
    ghost.style.left = `${from.left - offsetLeft}px`;
    ghost.style.top = `${from.top - offsetTop}px`;
    ghost.style.width = `${from.width}px`;
    ghost.style.height = `${from.height}px`;
    ghost.style.margin = '0';
    ghost.style.pointerEvents = 'none';
    ghost.style.transform = 'translate(0, 0)';
    ghost.style.transition = 'none';

    const previousVisibility = targetChip.style.visibility;
    targetChip.style.visibility = 'hidden';

    overlay.appendChild(ghost);

    // Force layout flush before starting the flight
    void ghost.offsetHeight;

    const dx = to.left - from.left;
    const dy = to.top - from.top;
    ghost.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
    ghost.style.transform = `translate(${dx}px, ${dy}px)`;

    window.setTimeout(() => {
      ghost.remove();
      targetChip.style.visibility = previousVisibility;
    }, durationMs + 30);
  }

  private clearOverlay(): void {
    if (this.overlayCleanupTimer !== null) {
      window.clearTimeout(this.overlayCleanupTimer);
      this.overlayCleanupTimer = null;
    }
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
  }
}
