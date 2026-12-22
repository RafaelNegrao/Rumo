export interface SelectOption {
  value: string;
  label: string;
  subtitle?: string;
  dimmed?: boolean;
}

export interface SearchableDropdownConfig {
  anchor: HTMLElement;
  options: ReadonlyArray<SelectOption>;
  selectedValue: string | null;
  placeholder: string;
  emptyText: string;
  onSelect: (value: string | null) => void;
}

export class SearchableDropdown {
  private popover: HTMLDivElement | null = null;
  private cleanupListeners: (() => void) | null = null;

  public open(config: SearchableDropdownConfig): void {
    this.close();

    const popover = document.createElement('div');
    popover.className = 'search-dropdown';
    this.popover = popover;

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'search-dropdown-input';
    searchInput.placeholder = config.placeholder;

    const listEl = document.createElement('div');
    listEl.className = 'search-dropdown-list';

    popover.appendChild(searchInput);
    popover.appendChild(listEl);
    document.body.appendChild(popover);

    const renderOptions = (filter: string): void => {
      const term = filter.trim().toLowerCase();
      const filtered = config.options.filter(
        (opt) =>
          opt.label.toLowerCase().includes(term) ||
          (opt.subtitle?.toLowerCase().includes(term) ?? false)
      );

      listEl.innerHTML = '';

      if (config.selectedValue) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'search-dropdown-option is-clear';
        clearBtn.textContent = 'Limpar seleção';
        clearBtn.addEventListener('click', () => {
          config.onSelect(null);
          this.close();
        });
        listEl.appendChild(clearBtn);
      }

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'search-dropdown-empty';
        empty.textContent = config.emptyText;
        listEl.appendChild(empty);
        return;
      }

      filtered.forEach((option) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = [
          'search-dropdown-option',
          option.value === config.selectedValue ? 'is-selected' : '',
          option.dimmed ? 'is-dimmed' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const title = document.createElement('span');
        title.className = 'option-title';
        title.textContent = option.label;
        btn.appendChild(title);

        if (option.subtitle) {
          const sub = document.createElement('span');
          sub.className = 'option-sub';
          sub.textContent = option.subtitle;
          btn.appendChild(sub);
        }

        btn.addEventListener('click', () => {
          config.onSelect(option.value);
          this.close();
        });
        listEl.appendChild(btn);
      });
    };

    renderOptions('');
    this.positionPopover(popover, config.anchor);
    searchInput.focus({ preventScroll: true });
    searchInput.addEventListener('input', () => renderOptions(searchInput.value));

    const handleOutsideClick = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (!popover.contains(target) && !config.anchor.contains(target)) {
        this.close();
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') this.close();
    };

    const reposition = (): void => {
      if (!this.popover || !config.anchor.isConnected) return;
      this.positionPopover(this.popover, config.anchor);
    };

    const resizeObserver = new ResizeObserver(reposition);
    resizeObserver.observe(document.body);
    window.addEventListener('resize', reposition);

    window.setTimeout(() => {
      document.addEventListener('mousedown', handleOutsideClick);
      document.addEventListener('keydown', handleKeyDown);
    }, 0);

    this.cleanupListeners = () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', reposition);
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }

  public close(): void {
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    this.popover?.remove();
    this.popover = null;
  }

  private positionPopover(popover: HTMLDivElement, anchor: HTMLElement): void {
    const rect = anchor.getBoundingClientRect();
    const width = Math.max(240, rect.width);
    const maxLeft = window.innerWidth - width - 12;
    const left = Math.max(12, Math.min(rect.left, maxLeft));

    popover.style.width = `${width}px`;
    popover.style.left = `${left}px`;

    const popoverHeight = popover.offsetHeight || 220;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const top =
      spaceBelow >= popoverHeight || spaceBelow >= 140
        ? rect.bottom + 4
        : Math.max(12, rect.top - popoverHeight - 4);

    popover.style.top = `${top}px`;
  }
}
