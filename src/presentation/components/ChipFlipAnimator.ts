export class ChipFlipAnimator {
  private readonly snapshots = new Map<string, DOMRect>();

  public capture(container: HTMLElement): void {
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

    const movingChips: HTMLElement[] = [];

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

        chip.style.transition = 'none';
        chip.style.transform = `translate(${dx}px, ${dy}px)`;
        movingChips.push(chip);
      });

    if (movingChips.length === 0) {
      this.snapshots.clear();
      return;
    }

    // Force layout flush before animating back to natural position
    void container.offsetHeight;

    movingChips.forEach((chip) => {
      chip.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      chip.style.transform = 'translate(0, 0)';

      window.setTimeout(() => {
        chip.style.transition = '';
        chip.style.transform = '';
      }, durationMs + 30);
    });

    this.snapshots.clear();
  }
}
