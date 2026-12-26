import {
  AiChatActionLog,
  AiChatMessage,
  AppEvents,
  DailyOrderItem,
  MapStyleMode,
  NavigationTab,
  OptimizationPriority,
  RowRouteMetrics,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { AppSettings } from '../domain/models/AppSettings';
import { DailyItinerary } from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';
import { DriverRouteAssignment } from '../domain/models/DriverRouteAssignment';
import { Store } from '../domain/models/Store';
import {
  AiChatActionRequest,
  AiChatClient,
  AiChatTurn,
} from '../infrastructure/ai/AiChatClient';

const MAX_HISTORY_TURNS = 8;
const MAX_STORES_IN_CONTEXT = 35;
const MAX_MATRIX_ROWS_IN_CONTEXT = 18;
const MAX_ITINERARIES_IN_CONTEXT = 10;

const VALID_TABS: ReadonlySet<NavigationTab> = new Set([
  'home',
  'routes',
  'itineraries',
  'stores',
  'drivers',
  'settings',
]);

const VALID_PRIORITIES: ReadonlySet<OptimizationPriority> = new Set([
  'balanced',
  'shortest',
  'cheapest',
  'fewest-lights',
  'fastest',
]);

const VALID_MAP_STYLES: ReadonlySet<MapStyleMode> = new Set([
  'streets',
  'satellite',
  'gps-3d',
  'dark',
]);

export class AiChatController {
  private isOpen = false;
  private isSending = false;
  private messages: AiChatMessage[] = [];

  private activeTab: NavigationTab = 'home';
  private settings: AppSettings = AppSettings.createDefault();
  private stores: ReadonlyArray<Store> = [];
  private drivers: ReadonlyArray<Driver> = [];
  private itineraries: ReadonlyArray<DailyItinerary> = [];
  private matrixRows: ReadonlyArray<DriverRouteAssignment> = [];
  private activeRowId: string | null = null;
  private rowMetrics: Record<string, RowRouteMetrics> = {};
  private currentDate = '';
  private dailyOrders: ReadonlyArray<DailyOrderItem> = [];
  private isDirty = false;
  private optimizationPriority: OptimizationPriority = 'balanced';
  private respectReceivingHours = true;

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly chatClient: AiChatClient
  ) {
    this.registerListeners();
  }

  public initialize(): void {
    this.emitState();
  }

  private registerListeners(): void {
    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.activeTab = tab;
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      this.settings = settings;
      this.emitState();
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      this.stores = stores;
    });

    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
    });

    this.eventBus.on('itineraries:changed', ({ itineraries }) => {
      this.itineraries = itineraries;
    });

    this.eventBus.on('matrix:date-changed', ({ date }) => {
      this.currentDate = date;
    });

    this.eventBus.on('matrix:daily-orders-changed', ({ orders }) => {
      this.dailyOrders = orders;
    });

    this.eventBus.on('matrix:changed', (payload) => {
      this.matrixRows = payload.rows;
      this.activeRowId = payload.activeRowId;
      this.rowMetrics = payload.rowMetrics;
      this.isDirty = payload.isDirty;
      this.optimizationPriority = payload.optimizationPriority;
      this.respectReceivingHours = payload.respectReceivingHours;
    });

    this.eventBus.on('chat:toggle-requested', () => {
      this.isOpen = !this.isOpen;
      this.eventBus.emit('chat:visibility-changed', { isOpen: this.isOpen });
      this.emitState();
    });

    this.eventBus.on('chat:close-requested', () => {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.eventBus.emit('chat:visibility-changed', { isOpen: false });
    });

    this.eventBus.on('chat:clear-requested', () => {
      this.messages = [];
      this.emitState();
    });

    this.eventBus.on('chat:send-requested', ({ text }) => {
      void this.handleUserMessage(text);
    });
  }

  private async handleUserMessage(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text || this.isSending) return;

    const userMessage: AiChatMessage = {
      id: this.createMessageId(),
      role: 'user',
      content: text,
      timestamp: this.formatTime(),
    };

    this.messages = [...this.messages, userMessage];
    this.isSending = true;
    this.emitState();

    try {
      const systemPrompt = this.buildSystemPrompt(text);
      const history: AiChatTurn[] = this.messages
        .slice(-MAX_HISTORY_TURNS)
        .map((msg) => ({
          role: msg.role,
          content:
            msg.content.length > 900
              ? `${msg.content.slice(0, 900)}...`
              : msg.content,
        }));

      const completion = await this.chatClient.complete(systemPrompt, history);
      const executedActions = this.executeActions(completion.actions);

      const assistantMessage: AiChatMessage = {
        id: this.createMessageId(),
        role: 'assistant',
        content: completion.reply,
        timestamp: this.formatTime(),
        providerLabel: completion.providerLabel,
        actions: executedActions.length > 0 ? executedActions : undefined,
      };
      this.messages = [...this.messages, assistantMessage];
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Erro inesperado ao consultar a IA.';
      const errorMessage: AiChatMessage = {
        id: this.createMessageId(),
        role: 'assistant',
        content: message,
        timestamp: this.formatTime(),
        providerLabel: this.chatClient.getStatusLabel(),
        isError: true,
      };
      this.messages = [...this.messages, errorMessage];
    } finally {
      this.isSending = false;
      this.emitState();
    }
  }

  private buildSystemPrompt(userQuery: string): string {
    const storeById = new Map(this.stores.map((s) => [s.id, s]));
    const driverById = new Map(this.drivers.map((d) => [d.id, d]));

    const matrixRowsSlice = this.matrixRows.slice(0, MAX_MATRIX_ROWS_IN_CONTEXT);
    const matrixSummary = matrixRowsSlice.map((row, index) => {
      const driverName = row.driverId
        ? driverById.get(row.driverId)?.name ?? 'Motorista'
        : 'Sem motorista';
      const stops = row.getFilledEntries().map((entry) => {
        const store = storeById.get(entry.storeId);
        return `${store?.name ?? entry.storeId}${entry.weightKg ? `(${entry.weightKg}kg)` : ''}`;
      });
      const m = this.rowMetrics[row.id];
      const metricsText = m
        ? `${m.totalDistanceKm.toFixed(1)}km R$${m.estimatedDieselCost.toFixed(0)} fim ${m.estimatedFinishTime}`
        : 'sem cálculo';
      return `#${index + 1}${row.id === this.activeRowId ? '*' : ''} ${driverName} | ${row.getTotalWeightKg()}kg | ${metricsText} | [${stops.join(', ')}]`;
    });

    if (this.matrixRows.length > MAX_MATRIX_ROWS_IN_CONTEXT) {
      matrixSummary.push(
        `... +${this.matrixRows.length - MAX_MATRIX_ROWS_IN_CONTEXT} linhas na matriz`
      );
    }

    const sortedItineraries = this.itineraries
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date));
    const totalItinKm = sortedItineraries.reduce(
      (sum, it) => sum + it.getTotalDistanceKm(),
      0
    );
    const totalItinDiesel = sortedItineraries.reduce(
      (sum, it) => sum + it.getTotalDieselCost(),
      0
    );
    const totalItinWeight = sortedItineraries.reduce(
      (sum, it) => sum + it.getTotalWeightKg(),
      0
    );

    const itinerariesSummary = sortedItineraries
      .slice(0, MAX_ITINERARIES_IN_CONTEXT)
      .map((it) => {
        const totalStops = it.routes.reduce(
          (sum, r) => sum + r.storeIds.length,
          0
        );
        return `${it.date}: ${it.routes.length} carros, ${totalStops} lojas, ${it.getTotalDistanceKm().toFixed(0)}km, R$${it.getTotalDieselCost().toFixed(0)}, ${it.getTotalWeightKg()}kg`;
      });

    const driversSummary = this.drivers.map(
      (d) =>
        `${d.name} (${d.plate || '-'}, ${d.truckProfile.getCapacityKg()}kg, saída ${d.departureTime || this.settings.defaultDepartureTime})`
    );

    const { heading: storesHeading, lines: storesSummary } =
      this.selectRelevantStores(userQuery);

    return [
      'Você é o Assistente de IA do Rumo (roteirização logística). Responda em pt-BR de forma concisa.',
      'Retorne JSON estrito: {"reply":"texto","actions":[{"type":"...","params":{...}}]} (actions=[] se não houver ação).',
      'Ações: navigate(tab:home|routes|itineraries|stores|drivers|settings), load_itinerary_by_date(date:YYYY-MM-DD), save_itinerary(date?,overwrite?), add_matrix_row(), remove_matrix_row(rowIndex), assign_driver(rowIndex,driverNameOrId), add_store_to_row(rowIndex,storeNameOrId), remove_store_from_row(rowIndex,storeIndex), select_row_map(rowIndex), close_map(), optimize_row(rowIndex), optimize_all_routes(), simulate_daily_orders(), set_optimization_priority(priority:balanced|shortest|cheapest|fewest-lights|fastest), set_map_style(style:streets|satellite|gps-3d|dark), view_store_on_map(storeNameOrId), create_store(name,address,streetNumber?,receivingStartTime?), update_settings_fuel(dieselPricePerLiter?,truckKmPerLiter?,unloadingMinutesPerStore?,defaultVehicleCapacityKg?,defaultDepartureTime?,defaultMapCity?).',
      '',
      `APP: aba=${this.activeTab} | data=${this.currentDate || 'vazia'} | dirty=${this.isDirty ? 'sim' : 'não'} | prio=${this.optimizationPriority} | rec=${this.respectReceivingHours ? 'sim' : 'não'} | pedidosDia=${this.dailyOrders.length}`,
      `CONFIG: CD=${this.settings.headquarters?.label ?? 'nenhum'} | diesel=R$${this.settings.dieselPricePerLiter.toFixed(2)}/L | ${this.settings.truckKmPerLiter}km/L | desc=${this.settings.unloadingMinutesPerStore}min | cap=${this.settings.defaultVehicleCapacityKg}kg | saída=${this.settings.defaultDepartureTime} | cidade=${this.settings.defaultMapCity}`,
      `TOTAIS: ${this.stores.length} lojas | ${this.drivers.length} motoristas | ${this.itineraries.length} itinerários (${totalItinKm.toFixed(0)}km, R$${totalItinDiesel.toFixed(0)}, ${(totalItinWeight / 1000).toFixed(1)}t)`,
      '',
      `MATRIZ (${this.matrixRows.length} linhas):`,
      matrixSummary.length > 0 ? matrixSummary.join('\n') : '(vazia)',
      '',
      `ÚLTIMOS ITINERÁRIOS (${Math.min(this.itineraries.length, MAX_ITINERARIES_IN_CONTEXT)}/${this.itineraries.length}):`,
      itinerariesSummary.length > 0 ? itinerariesSummary.join('\n') : '(nenhum)',
      '',
      `MOTORISTAS (${this.drivers.length}): ${driversSummary.join('; ') || '(nenhum)'}`,
      '',
      `${storesHeading}:`,
      storesSummary.length > 0 ? storesSummary.join('\n') : '(nenhuma)',
    ].join('\n');
  }

  private selectRelevantStores(userQuery: string): {
    heading: string;
    lines: string[];
  } {
    const normalized = userQuery
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const timeMatch = normalized.match(/\b(\d{1,2}):(\d{2})\b/);
    const asksBefore = /\b(antes|ate|cedo|primeiro|manha)\b/.test(normalized);
    const asksAfter = /\b(depois|apos|tarde)\b/.test(normalized);

    let matched: Store[] = [];

    if (timeMatch && (asksBefore || asksAfter)) {
      const targetMinutes = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
      matched = this.stores.filter((store) => {
        const rec = this.parseMinutes(store.receivingStartTime);
        if (rec === null) return false;
        return asksBefore ? rec < targetMinutes : rec >= targetMinutes;
      });
    } else {
      const tokens = normalized
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3 && !this.isStopWord(token));

      if (tokens.length > 0) {
        matched = this.stores.filter((store) => {
          const haystack = `${store.name} ${store.address} ${store.receivingStartTime}`
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
          return tokens.some((token) => haystack.includes(token));
        });
      }
    }

    const totalMatched = matched.length;
    const list = (totalMatched > 0 ? matched : this.stores).slice(
      0,
      MAX_STORES_IN_CONTEXT
    );

    const heading =
      totalMatched > 0
        ? `LOJAS FILTRADAS (${list.length} de ${totalMatched} correspondentes, total ${this.stores.length})`
        : `AMOSTRA DE LOJAS (${list.length} de ${this.stores.length})`;

    const lines = list.map(
      (s) =>
        `${s.name} | rec=${s.receivingStartTime || '-'} | ${this.shortenAddress(s.address)}`
    );

    return { heading, lines };
  }

  private parseMinutes(hhmm: string | null): number | null {
    if (!hhmm) return null;
    const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  private shortenAddress(address: string): string {
    return address.length > 52 ? `${address.slice(0, 52)}…` : address;
  }

  private isStopWord(token: string): boolean {
    return new Set([
      'que', 'com', 'para', 'por', 'uma', 'uns', 'das', 'dos', 'nas', 'nos',
      'como', 'mais', 'menos', 'quais', 'qual', 'onde', 'tem', 'sao', 'esta',
      'loja', 'lojas', 'rota', 'rotas', 'dia', 'hoje', 'abrir', 'abra',
      'mostre', 'faca', 'resumo', 'geral', 'atual', 'todos', 'todas',
      'motorista', 'motoristas', 'itinerario', 'itinerarios', 'salvo', 'salvos',
      'otimize', 'otimizar', 'matriz', 'mapa', 'horario', 'recebimento',
    ]).has(token);
  }

  private executeActions(
    actions: ReadonlyArray<AiChatActionRequest>
  ): AiChatActionLog[] {
    const logs: AiChatActionLog[] = [];
    for (const action of actions) {
      logs.push(this.executeSingleAction(action));
    }
    return logs;
  }

  private executeSingleAction(action: AiChatActionRequest): AiChatActionLog {
    const params = action.params ?? {};

    switch (action.type) {
      case 'navigate': {
        const tab = String(params.tab ?? '') as NavigationTab;
        if (!VALID_TABS.has(tab)) {
          return { type: action.type, summary: `Aba inválida: ${tab}`, ok: false };
        }
        this.eventBus.emit('nav:tab-changed', { tab });
        return { type: action.type, summary: `Abriu aba ${this.formatTabLabel(tab)}`, ok: true };
      }

      case 'load_itinerary_by_date': {
        const date = String(params.date ?? '').trim();
        const found = this.itineraries.find((it) => it.date === date);
        if (found) {
          this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
          this.eventBus.emit('itinerary:load-requested', { itineraryId: found.id });
          return { type: action.type, summary: `Carregou itinerário ${date}`, ok: true };
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
          this.eventBus.emit('matrix:date-change-requested', {
            targetDate: date,
            currentDate: this.currentDate,
          });
          return { type: action.type, summary: `Selecionou data ${date}`, ok: true };
        }
        return { type: action.type, summary: `Data inválida: ${date}`, ok: false };
      }

      case 'save_itinerary': {
        const date = String(params.date ?? this.currentDate ?? '').trim();
        if (!date) {
          return { type: action.type, summary: 'Nenhuma data selecionada para salvar', ok: false };
        }
        this.eventBus.emit('itinerary:save-requested', {
          date,
          overwrite: Boolean(params.overwrite ?? true),
        });
        return { type: action.type, summary: `Salvou itinerário ${date}`, ok: true };
      }

      case 'add_matrix_row': {
        this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
        this.eventBus.emit('matrix:row-add-requested', undefined);
        return { type: action.type, summary: 'Adicionou nova linha na matriz', ok: true };
      }

      case 'remove_matrix_row': {
        const row = this.resolveRow(params);
        if (!row) {
          return { type: action.type, summary: 'Linha não encontrada', ok: false };
        }
        this.eventBus.emit('matrix:row-remove-requested', { rowId: row.id });
        return { type: action.type, summary: 'Removeu linha da matriz', ok: true };
      }

      case 'assign_driver': {
        const row = this.resolveRow(params);
        if (!row) {
          return { type: action.type, summary: 'Linha não encontrada', ok: false };
        }
        const rawDriver = params.driverNameOrId;
        if (rawDriver === null || rawDriver === '' || rawDriver === 'none') {
          this.eventBus.emit('matrix:row-driver-changed', {
            rowId: row.id,
            driverId: null,
          });
          return { type: action.type, summary: 'Removeu motorista da linha', ok: true };
        }
        const driver = this.findDriver(String(rawDriver));
        if (!driver) {
          return {
            type: action.type,
            summary: `Motorista não encontrado: ${String(rawDriver)}`,
            ok: false,
          };
        }
        this.eventBus.emit('matrix:row-driver-changed', {
          rowId: row.id,
          driverId: driver.id,
        });
        return { type: action.type, summary: `Atribuiu ${driver.name}`, ok: true };
      }

      case 'add_store_to_row': {
        const row = this.resolveRow(params);
        const store = this.findStore(String(params.storeNameOrId ?? ''));
        if (!row || !store) {
          return {
            type: action.type,
            summary: !row ? 'Linha não encontrada' : 'Loja não encontrada',
            ok: false,
          };
        }
        this.eventBus.emit('matrix:store-append-requested', {
          rowId: row.id,
          storeId: store.id,
        });
        return { type: action.type, summary: `Adicionou loja ${store.name}`, ok: true };
      }

      case 'remove_store_from_row': {
        const row = this.resolveRow(params);
        const storeIndex = Number(params.storeIndex);
        if (!row || !Number.isInteger(storeIndex) || storeIndex < 0) {
          return { type: action.type, summary: 'Parâmetros inválidos para remover loja', ok: false };
        }
        this.eventBus.emit('matrix:store-remove-requested', {
          rowId: row.id,
          storeIndex,
        });
        return { type: action.type, summary: `Removeu parada #${storeIndex + 1}`, ok: true };
      }

      case 'select_row_map': {
        const row = this.resolveRow(params);
        if (!row) {
          return { type: action.type, summary: 'Linha não encontrada', ok: false };
        }
        this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
        this.eventBus.emit('matrix:row-selected', { rowId: row.id });
        return { type: action.type, summary: 'Abriu mapa da rota', ok: true };
      }

      case 'close_map': {
        this.eventBus.emit('map:close-requested', undefined);
        return { type: action.type, summary: 'Fechou o painel do mapa', ok: true };
      }

      case 'optimize_row': {
        const row = this.resolveRow(params);
        if (!row) {
          return { type: action.type, summary: 'Linha não encontrada', ok: false };
        }
        this.eventBus.emit('matrix:row-optimize-requested', { rowId: row.id });
        return { type: action.type, summary: 'Iniciou otimização da rota', ok: true };
      }

      case 'optimize_all_routes': {
        this.eventBus.emit('matrix:optimize-all-requested', undefined);
        return { type: action.type, summary: 'Iniciou otimização de todas as rotas', ok: true };
      }

      case 'simulate_daily_orders': {
        this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
        this.eventBus.emit('matrix:simulate-daily-orders-requested', undefined);
        return { type: action.type, summary: 'Simulou pedidos do dia', ok: true };
      }

      case 'set_optimization_priority': {
        const priority = String(params.priority ?? '') as OptimizationPriority;
        if (!VALID_PRIORITIES.has(priority)) {
          return { type: action.type, summary: `Prioridade inválida: ${priority}`, ok: false };
        }
        this.eventBus.emit('matrix:optimization-priority-changed', { priority });
        return { type: action.type, summary: `Prioridade alterada para ${priority}`, ok: true };
      }

      case 'set_map_style': {
        const style = String(params.style ?? '') as MapStyleMode;
        if (!VALID_MAP_STYLES.has(style)) {
          return { type: action.type, summary: `Estilo de mapa inválido: ${style}`, ok: false };
        }
        this.eventBus.emit('map:style-changed', { style });
        return { type: action.type, summary: `Mapa alterado para ${style}`, ok: true };
      }

      case 'view_store_on_map': {
        const store = this.findStore(String(params.storeNameOrId ?? ''));
        if (!store) {
          return { type: action.type, summary: 'Loja não encontrada', ok: false };
        }
        this.eventBus.emit('store:view-on-map-requested', { storeId: store.id });
        return { type: action.type, summary: `Exibiu ${store.name} no mapa`, ok: true };
      }

      case 'create_store': {
        const name = String(params.name ?? '').trim();
        const address = String(params.address ?? '').trim();
        if (!name || !address) {
          return { type: action.type, summary: 'Nome e endereço são obrigatórios', ok: false };
        }
        this.eventBus.emit('store:create-requested', {
          name,
          address,
          streetNumber: String(params.streetNumber ?? '').trim(),
          receivingStartTime: String(params.receivingStartTime ?? '').trim(),
        });
        return { type: action.type, summary: `Cadastrou loja ${name}`, ok: true };
      }

      case 'update_settings_fuel': {
        this.eventBus.emit('settings:fuel-save-requested', {
          dieselPricePerLiter: this.readPositiveNumber(
            params.dieselPricePerLiter,
            this.settings.dieselPricePerLiter
          ),
          truckKmPerLiter: this.readPositiveNumber(
            params.truckKmPerLiter,
            this.settings.truckKmPerLiter
          ),
          unloadingMinutesPerStore: this.readNonNegativeNumber(
            params.unloadingMinutesPerStore,
            this.settings.unloadingMinutesPerStore
          ),
          defaultVehicleCapacityKg: Math.round(
            this.readPositiveNumber(
              params.defaultVehicleCapacityKg,
              this.settings.defaultVehicleCapacityKg
            )
          ),
          defaultDepartureTime:
            typeof params.defaultDepartureTime === 'string' &&
            params.defaultDepartureTime.trim()
              ? params.defaultDepartureTime.trim()
              : this.settings.defaultDepartureTime,
          defaultMapCity:
            typeof params.defaultMapCity === 'string' && params.defaultMapCity.trim()
              ? params.defaultMapCity.trim()
              : this.settings.defaultMapCity,
        });
        return { type: action.type, summary: 'Atualizou configurações de operação', ok: true };
      }

      default:
        return {
          type: action.type,
          summary: `Ação desconhecida: ${action.type}`,
          ok: false,
        };
    }
  }

  private resolveRow(
    params: Record<string, unknown>
  ): DriverRouteAssignment | undefined {
    if (typeof params.rowId === 'string' && params.rowId.trim()) {
      return this.matrixRows.find((r) => r.id === params.rowId);
    }
    const rowIndex = Number(params.rowIndex);
    if (Number.isInteger(rowIndex) && rowIndex >= 1) {
      return this.matrixRows[rowIndex - 1];
    }
    if (this.activeRowId) {
      return this.matrixRows.find((r) => r.id === this.activeRowId);
    }
    return this.matrixRows[0];
  }

  private findDriver(query: string): Driver | undefined {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return undefined;
    return (
      this.drivers.find((d) => d.id === query) ??
      this.drivers.find((d) => d.name.toLowerCase() === normalized) ??
      this.drivers.find((d) => d.name.toLowerCase().includes(normalized))
    );
  }

  private findStore(query: string): Store | undefined {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return undefined;
    return (
      this.stores.find((s) => s.id === query) ??
      this.stores.find((s) => s.name.toLowerCase() === normalized) ??
      this.stores.find((s) => s.name.toLowerCase().includes(normalized))
    );
  }

  private readPositiveNumber(value: unknown, fallback: number): number {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? num : fallback;
  }

  private readNonNegativeNumber(value: unknown, fallback: number): number {
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  }

  private formatTabLabel(tab: NavigationTab): string {
    const labels: Record<NavigationTab, string> = {
      home: 'Início',
      routes: 'Rotas',
      itineraries: 'Itinerários',
      stores: 'Lojas',
      drivers: 'Motoristas',
      settings: 'Configurações',
    };
    return labels[tab];
  }

  private createMessageId(): string {
    return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private formatTime(): string {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  private emitState(): void {
    this.eventBus.emit('chat:state-changed', {
      messages: this.messages,
      isSending: this.isSending,
      providerLabel: this.chatClient.getStatusLabel(),
    });
  }
}
