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
    const primaryItinerary = dayItineraries[0] ?? null;
    const classes = [
      'calendar-day',
      cell.isCurrentMonth ? '' : 'is-outside',
      cell.isToday ? 'is-today' : '',
      primaryItinerary ? 'has-itinerary' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const dayLabel = String(cell.dayNumber).padStart(2, '0');

    if (!primaryItinerary) {
      return `
        <div class="${classes}" data-date="${cell.isoDate}">
          <div class="calendar-day-top">
            <span class="calendar-day-num">${dayLabel}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="${classes}" data-date="${cell.isoDate}">
        ${this.renderItineraryChip(primaryItinerary, dayLabel)}
      </div>
    `;
  }

  private renderItineraryChip(
    itinerary: DailyItinerary,
    dayLabel: string
  ): string {
    const totalKm = Math.round(itinerary.getTotalDistanceKm()).toLocaleString(
      'pt-BR'
    );
    const totalDiesel = itinerary.getTotalDieselCost().toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const routeCount = itinerary.routes.length;
    const storeCount = itinerary.routes.reduce(
      (sum, route) => sum + route.storeIds.length,
      0
    );
    const totalWeightKg = itinerary.getTotalWeightKg();
    const weightLabel =
      totalWeightKg >= 1000
        ? `${(totalWeightKg / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} t`
        : `${Math.round(totalWeightKg).toLocaleString('pt-BR')} kg`;

    return `
      <div
        class="cal-itinerary-pill cal-itinerary-card"
        data-load-itinerary-id="${itinerary.id}"
        title="Clique para abrir este itinerário na Matriz"
      >
        <div class="cal-card-head">
          <span class="cal-card-day-num">${dayLabel}</span>
          <div class="cal-day-header-actions">
            <button
              type="button"
              class="cal-card-icon-btn is-view"
              data-load-itinerary-id="${itinerary.id}"
              title="Ver itinerário"
              aria-label="Ver itinerário"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
            </button>
            <button
              type="button"
              class="cal-card-icon-btn is-del"
              data-delete-itinerary-id="${itinerary.id}"
              title="Excluir itinerário"
              aria-label="Excluir itinerário"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                <path d="M10 11v6"></path>
                <path d="M14 11v6"></path>
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
              </svg>
            </button>
          </div>
        </div>

        <div class="cal-card-rows">
          <div class="cal-icon-row">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="1" y="3" width="15" height="13"></rect>
              <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
              <circle cx="5.5" cy="18.5" r="2.5"></circle>
              <circle cx="18.5" cy="18.5" r="2.5"></circle>
            </svg>
            <span>${routeCount} ${routeCount === 1 ? 'carro' : 'carros'}</span>
          </div>
          <div class="cal-icon-row">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 9l2-5h14l2 5"></path>
              <path d="M5 12v8h14v-8"></path>
              <path d="M9 20v-5h6v5"></path>
            </svg>
            <span>${storeCount} ${storeCount === 1 ? 'loja' : 'lojas'}</span>
          </div>
          <div class="cal-icon-row">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="5" r="2.5"></circle>
              <path d="M6.5 8h11l1.5 11H5L6.5 8z"></path>
            </svg>
            <span>${weightLabel}</span>
          </div>
          <div class="cal-icon-row">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="6" cy="19" r="3"></circle>
              <path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"></path>
              <circle cx="18" cy="5" r="3"></circle>
            </svg>
            <span>${totalKm} km</span>
          </div>
          <div class="cal-icon-row">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9"></circle>
              <path d="M14.5 9.5a2.5 2.5 0 0 0-2.5-1.5c-1.4 0-2.5.8-2.5 2s1.1 1.7 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2a2.5 2.5 0 0 1-2.5-1.5"></path>
              <line x1="12" y1="6.5" x2="12" y2="17.5"></line>
            </svg>
            <span>R$ ${totalDiesel}</span>
          </div>
        </div>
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
      .toLocaleString('pt-BR', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
    const totalDiesel = monthItems
      .reduce((sum, item) => sum + item.getTotalDieselCost(), 0)
      .toLocaleString('pt-BR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    const totalWeightKg = monthItems.reduce(
      (sum, item) => sum + item.getTotalWeightKg(),
      0
    );
    const totalStores = monthItems.reduce(
      (sum, item) =>
        sum + item.routes.reduce((rSum, r) => rSum + r.storeIds.length, 0),
      0
    );
    const weightText =
      totalWeightKg >= 1000
        ? `${(totalWeightKg / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} t`
        : `${Math.round(totalWeightKg).toLocaleString('pt-BR')} kg`;
    const countLabel = `${monthItems.length} ${monthItems.length === 1 ? 'dia' : 'dias'}`;

    return `
      <span class="cal-month-summary">
        ${countLabel} · <strong>${totalStores} lojas</strong> · <strong>${weightText}</strong> · <strong>${totalKm} km</strong> · <strong>R$ ${totalDiesel}</strong>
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
