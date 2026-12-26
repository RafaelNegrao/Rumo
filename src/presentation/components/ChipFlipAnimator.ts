interface SlotSnapshot {
  key: string;
  innerHtml: string;
}

export class ChipFlipAnimator {
  private static readonly activeRollTimers = new WeakMap<HTMLElement, number>();
  private readonly slotSnapshots = new Map<string, SlotSnapshot>();
  private readonly rowSnapshots = new Map<string, DOMRect>();
  private hadCapturedRows = false;

  public capture(container: HTMLElement): void {
    this.slotSnapshots.clear();
    this.rowSnapshots.clear();

    container
      .querySelectorAll<HTMLElement>('.route-row-block[data-row-id]')
      .forEach((row) => {
        const rowId = row.dataset.rowId;
        if (rowId) {
          this.rowSnapshots.set(rowId, row.getBoundingClientRect());
        }
      });

    this.hadCapturedRows = this.rowSnapshots.size > 0;

    container
      .querySelectorAll<HTMLElement>(
        '.store-chip[data-chip-row][data-chip-index]'
      )
      .forEach((chip) => {
        const rowId = chip.dataset.chipRow;
        const idx = chip.dataset.chipIndex;
        const key = chip.dataset.chipKey ?? '';
        if (rowId !== undefined && idx !== undefined) {
          this.slotSnapshots.set(`${rowId}::${idx}`, {
            key,
            innerHtml: ChipFlipAnimator.extractCleanChipHtml(chip),
          });
        }
      });
  }

  public play(container: HTMLElement, durationMs = 280): void {
    const boardRect = container
      .querySelector<HTMLElement>('.routes-board-scroll')
      ?.getBoundingClientRect();

    this.animateRows(container, boardRect, Math.min(durationMs, 320));
    this.animateSlotRolls(container, boardRect);

    this.slotSnapshots.clear();
    this.rowSnapshots.clear();
    this.hadCapturedRows = false;
  }

  public static rollChipInPlace(
    chip: HTMLElement,
    mutateContent: () => void,
    delayMs = 0
  ): void {
    const startRoll = (): void => {
      if (!chip.isConnected) return;

      ChipFlipAnimator.cleanupChipRoll(chip);
      const outgoingHtml = ChipFlipAnimator.extractCleanChipHtml(chip);

      const outgoing = document.createElement('div');
      outgoing.className = 'chip-slot-outgoing';
      outgoing.setAttribute('aria-hidden', 'true');
      outgoing.innerHTML = outgoingHtml;

      mutateContent();

      chip.classList.remove('is-slot-rolling');
      void chip.offsetWidth;
      chip.appendChild(outgoing);
      chip.classList.add('is-slot-rolling');

      const timer = window.setTimeout(() => {
        ChipFlipAnimator.cleanupChipRoll(chip);
      }, 310);
      ChipFlipAnimator.activeRollTimers.set(chip, timer);
    };

    if (delayMs > 0) {
      window.setTimeout(startRoll, delayMs);
    } else {
      startRoll();
    }
  }

  private static cleanupChipRoll(chip: HTMLElement): void {
    const prevTimer = ChipFlipAnimator.activeRollTimers.get(chip);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      ChipFlipAnimator.activeRollTimers.delete(chip);
    }
    chip
      .querySelectorAll(':scope > .chip-slot-outgoing')
      .forEach((el) => el.remove());
    chip.classList.remove('is-slot-rolling');
  }

  private static extractCleanChipHtml(chip: HTMLElement): string {
    const clone = chip.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll('.chip-slot-outgoing')
      .forEach((el) => el.remove());
    return clone.innerHTML;
  }

  private animateRows(
    container: HTMLElement,
    boardRect: DOMRect | undefined,
    durationMs: number
  ): void {
    const movedRows: Array<{ el: HTMLElement; dx: number; dy: number }> = [];
    const enteredRows: Array<{ el: HTMLElement; delayMs: number }> = [];

    container
      .querySelectorAll<HTMLElement>('.route-row-block[data-row-id]')
      .forEach((row) => {
        const rowId = row.dataset.rowId;
        if (!rowId) return;

        const current = row.getBoundingClientRect();
        if (
          boardRect &&
          (current.bottom < boardRect.top - 40 ||
            current.top > boardRect.bottom + 40)
        ) {
          return;
        }

        const previous = this.rowSnapshots.get(rowId);
        if (!previous) {
          const delayMs = Math.min(enteredRows.length * 28, 220);
          enteredRows.push({ el: row, delayMs });
          return;
        }

        const dx = previous.left - current.left;
        const dy = previous.top - current.top;
        if (Math.abs(dx) >= 2 || Math.abs(dy) >= 2) {
          movedRows.push({ el: row, dx, dy });
        }
      });

    if (movedRows.length === 0 && enteredRows.length === 0) return;

    movedRows.forEach(({ el, dx, dy }) => {
      el.style.transition = 'none';
      el.style.transform = `translate(${dx}px, ${dy}px)`;
    });

    enteredRows.forEach(({ el }) => {
      el.style.transition = 'none';
      el.style.opacity = '0';
      el.style.transform = 'translateY(10px)';
    });

    void container.offsetHeight;

    movedRows.forEach(({ el }, idx) => {
      const delay = Math.min(idx * 12, 90);
      el.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1) ${delay}ms`;
      el.style.transform = 'translate(0, 0)';

      window.setTimeout(() => {
        el.style.transition = '';
        el.style.transform = '';
      }, durationMs + delay + 30);
    });

    enteredRows.forEach(({ el, delayMs }) => {
      const enterDuration = 260;
      el.style.transition = `transform ${enterDuration}ms cubic-bezier(0.22, 1, 0.36, 1) ${delayMs}ms, opacity 200ms ease ${delayMs}ms`;
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';

      window.setTimeout(() => {
        el.style.transition = '';
        el.style.opacity = '';
        el.style.transform = '';
      }, enterDuration + delayMs + 30);
    });
  }

  private animateSlotRolls(
    container: HTMLElement,
    boardRect: DOMRect | undefined
  ): void {
    if (!this.hadCapturedRows && this.slotSnapshots.size === 0) return;

    const rowIndexById = new Map<string, number>();
    container
      .querySelectorAll<HTMLElement>('.route-row-block[data-row-id]')
      .forEach((row, idx) => {
        if (row.dataset.rowId) rowIndexById.set(row.dataset.rowId, idx);
      });

    container
      .querySelectorAll<HTMLElement>(
        '.store-chip[data-chip-row][data-chip-index]'
      )
      .forEach((chip) => {
        const rowId = chip.dataset.chipRow;
        const idxStr = chip.dataset.chipIndex;
        const key = chip.dataset.chipKey ?? '';
        if (rowId === undefined || idxStr === undefined) return;

        const rect = chip.getBoundingClientRect();
        if (
          boardRect &&
          (rect.bottom < boardRect.top - 20 || rect.top > boardRect.bottom + 20)
        ) {
          return;
        }

        const prev = this.slotSnapshots.get(`${rowId}::${idxStr}`);
        if (prev && prev.key === key) return;

        const colIdx = Number(idxStr) || 0;
        const rowIdx = rowIndexById.get(rowId) ?? 0;
        const delayMs = Math.min(colIdx * 30 + rowIdx * 18, 170);

        if (prev) {
          const prevHtml = prev.innerHtml;
          const startSwapRoll = (): void => {
            if (!chip.isConnected) return;
            ChipFlipAnimator.cleanupChipRoll(chip);

            const outgoing = document.createElement('div');
            outgoing.className = 'chip-slot-outgoing';
            outgoing.setAttribute('aria-hidden', 'true');
            outgoing.innerHTML = prevHtml;

            chip.appendChild(outgoing);
            chip.classList.add('is-slot-rolling');

            const timer = window.setTimeout(() => {
              ChipFlipAnimator.cleanupChipRoll(chip);
            }, 310);
            ChipFlipAnimator.activeRollTimers.set(chip, timer);
          };

          if (delayMs > 0) {
            window.setTimeout(startSwapRoll, delayMs);
          } else {
            startSwapRoll();
          }
        } else {
          chip.classList.add('is-slot-entering');
          chip.style.animationDelay = `${delayMs}ms`;
          window.setTimeout(() => {
            chip.classList.remove('is-slot-entering');
            chip.style.animationDelay = '';
          }, 310 + delayMs);
        }
      });
  }
}
