import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { DailyItinerary } from '../domain/models/DailyItinerary';

const WEEKDAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

interface CalendarCell {
  isoDate: string;
  dayNumber: number;
  isCurrentMonth: boolean;
  isToday: boolean;
}

export class ItinerariesView {
  private readonly container: HTMLElement;
  private itineraries: ReadonlyArray<DailyItinerary> = [];
  private viewYear: number;
  private viewMonth: number;

  constructor(
    containerId: string,
    private readonly eventBus: EventBus<AppEvents>
  ) {
    const element = document.getElementById(containerId);
    if (!element) {
      throw new Error(`Container #${containerId} not found`);
    }
    this.container = element;
    const now = new Date();
    this.viewYear = now.getFullYear();
    this.viewMonth = now.getMonth();

    this.container.classList.add('is-hidden');
    this.render();
    this.registerBusListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.container.classList.toggle('is-hidden', tab !== 'itineraries');
    });

    this.eventBus.on('itineraries:changed', ({ itineraries }) => {
      this.itineraries = [...itineraries].sort(
        (a, b) =>
          b.date.localeCompare(a.date) || b.savedAt.localeCompare(a.savedAt)
      );
      this.render();
    });
  }

  private render(): void {
    const byDate = this.groupItinerariesByDate();
    const cells = this.buildCalendarCells(this.viewYear, this.viewMonth);
    const monthSummary = this.computeMonthSummary();
    const monthTitle = `${MONTH_NAMES[this.viewMonth]} ${this.viewYear}`;
    const weekRows = Math.ceil(cells.length / 7);

    this.container.innerHTML = `
      <div class="workspace-header">
        <div class="calendar-header-left">
          <h2>Itinerários</h2>
          ${monthSummary}
        </div>
        <div class="calendar-nav-controls">
          <button type="button" id="cal-today-btn" class="btn-outline cal-today-btn">
            Hoje
          </button>
          <div class="calendar-month-switcher">
            <button type="button" id="cal-prev-btn" class="cal-nav-btn" title="Mês anterior" aria-label="Mês anterior">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"></polyline>
              </svg>
            </button>
            <span class="cal-month-label">${monthTitle}</span>
            <button type="button" id="cal-next-btn" class="cal-nav-btn" title="Próximo mês" aria-label="Próximo mês">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div class="calendar-board">
        <div class="calendar-weekdays">
          ${WEEKDAY_LABELS.map((day) => `<div class="calendar-weekday">${day}</div>`).join('')}
        </div>
        <div class="calendar-days-grid" style="grid-template-rows: repeat(${weekRows}, minmax(0, 1fr));">
          ${cells.map((cell) => this.renderDayCell(cell, byDate.get(cell.isoDate) ?? [])).join('')}
        </div>
      </div>
    `;

    this.bindDomEvents();
  }

  private renderDayCell(
    cell: CalendarCell,
    dayItineraries: ReadonlyArray<DailyItinerary>
  ): string {
    const classes = [
      'calendar-day',
      cell.isCurrentMonth ? '' : 'is-outside',
      cell.isToday ? 'is-today' : '',
      dayItineraries.length > 0 ? 'has-itinerary' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return `
      <div class="${classes}" data-date="${cell.isoDate}">
        <div class="calendar-day-top">
          <span class="calendar-day-num">${cell.dayNumber}</span>
        </div>
        <div class="calendar-day-items">
          ${dayItineraries.map((item) => this.renderItineraryChip(item)).join('')}
        </div>
      </div>
    `;
  }

  private renderItineraryChip(itinerary: DailyItinerary): string {
    const totalKm = itinerary.getTotalDistanceKm().toFixed(1);
    const totalDiesel = itinerary
      .getTotalDieselCost()
      .toFixed(2)
      .replace('.', ',');

    return `
      <div
        class="cal-itinerary-pill"
        data-load-itinerary-id="${itinerary.id}"
        title="Clique para carregar este itinerário na Matriz"
      >
        <div class="cal-itinerary-metrics">
          <strong class="cal-itinerary-km">${totalKm} km</strong>
          <span class="cal-itinerary-diesel">R$ ${totalDiesel}</span>
        </div>
        <button
          type="button"
          class="cal-itinerary-del"
          data-delete-itinerary-id="${itinerary.id}"
          title="Excluir itinerário"
          aria-label="Excluir itinerário"
        >
          &times;
        </button>
      </div>
    `;
  }

  private computeMonthSummary(): string {
    const prefix = `${this.viewYear}-${String(this.viewMonth + 1).padStart(2, '0')}-`;
    const monthItems = this.itineraries.filter((item) =>
      item.date.startsWith(prefix)
    );

    if (monthItems.length === 0) {
      return '<span class="cal-month-summary">Nenhum itinerário neste mês</span>';
    }

    const totalKm = monthItems
      .reduce((sum, item) => sum + item.getTotalDistanceKm(), 0)
      .toFixed(1);
    const totalDiesel = monthItems
      .reduce((sum, item) => sum + item.getTotalDieselCost(), 0)
      .toFixed(2)
      .replace('.', ',');
    const countLabel = `${monthItems.length} ${monthItems.length === 1 ? 'dia' : 'dias'}`;

    return `
      <span class="cal-month-summary">
        ${countLabel} · <strong>${totalKm} km</strong> · <strong>R$ ${totalDiesel}</strong>
      </span>
    `;
  }

  private groupItinerariesByDate(): Map<string, DailyItinerary[]> {
    const map = new Map<string, DailyItinerary[]>();
    for (const item of this.itineraries) {
      const list = map.get(item.date) ?? [];
      list.push(item);
      map.set(item.date, list);
    }
    return map;
  }

  private buildCalendarCells(year: number, month: number): CalendarCell[] {
    const firstDay = new Date(year, month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const totalCells = Math.ceil((startWeekday + daysInMonth) / 7) * 7;
    const todayIso = this.toIsoDate(new Date());

    const cells: CalendarCell[] = [];
    for (let i = 0; i < totalCells; i++) {
      const date = new Date(year, month, i - startWeekday + 1);
      const isoDate = this.toIsoDate(date);
      cells.push({
        isoDate,
        dayNumber: date.getDate(),
        isCurrentMonth: date.getMonth() === month,
        isToday: isoDate === todayIso,
      });
    }
    return cells;
  }

  private toIsoDate(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private shiftMonth(delta: number): void {
    const shifted = new Date(this.viewYear, this.viewMonth + delta, 1);
    this.viewYear = shifted.getFullYear();
    this.viewMonth = shifted.getMonth();
    this.render();
  }

  private bindDomEvents(): void {
    document.getElementById('cal-prev-btn')?.addEventListener('click', () => {
      this.shiftMonth(-1);
    });

    document.getElementById('cal-next-btn')?.addEventListener('click', () => {
      this.shiftMonth(1);
    });

    document.getElementById('cal-today-btn')?.addEventListener('click', () => {
      const now = new Date();
      this.viewYear = now.getFullYear();
      this.viewMonth = now.getMonth();
      this.render();
    });

    this.container
      .querySelectorAll<HTMLElement>('[data-load-itinerary-id]')
      .forEach((pill) => {
        pill.addEventListener('click', () => {
          const itineraryId = pill.dataset.loadItineraryId;
          if (itineraryId) {
            this.eventBus.emit('itinerary:load-requested', { itineraryId });
          }
        });
      });

    this.container
      .querySelectorAll<HTMLButtonElement>('[data-delete-itinerary-id]')
      .forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const itineraryId = button.dataset.deleteItineraryId;
          const itinerary = this.itineraries.find(
            (item) => item.id === itineraryId
          );
          if (itinerary) {
            this.eventBus.emit('itinerary:delete-confirmation-needed', {
              itineraryId: itinerary.id,
              date: itinerary.date,
              totalKm: itinerary.getTotalDistanceKm(),
              totalDiesel: itinerary.getTotalDieselCost(),
            });
          }
        });
      });
  }
}
