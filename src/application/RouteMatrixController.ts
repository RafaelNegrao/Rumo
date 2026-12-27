import {
  AppEvents,
  DailyOrderItem,
  OptimizationPriority,
  RouteTrialEntry,
  RowRouteMetrics,
  StopScheduleItem,
  ThinkingEffortLevel,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import {
  FleetDeliveryItemInput,
  FleetDriverInput,
  FleetRowAssignment,
  IFleetOptimizer,
} from '../domain/interfaces/IFleetOptimizer';
import { IGeocoder } from '../domain/interfaces/IGeocoder';
import { IKeyValueStore } from '../domain/interfaces/IKeyValueStore';
import { IRepository } from '../domain/interfaces/IRepository';
import { IRouteOptimizer } from '../domain/interfaces/IRouteOptimizer';
import { IRoutingProvider } from '../domain/interfaces/IRoutingProvider';
import { AppSettings } from '../domain/models/AppSettings';
import { Coordinate } from '../domain/models/Coordinate';
import {
  DailyItinerary,
  SavedDriverRouteItem,
} from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';
import { DriverRouteAssignment } from '../domain/models/DriverRouteAssignment';
import { OriginLocation } from '../domain/models/OriginLocation';
import { RoutePlan } from '../domain/models/RoutePlan';
import { Store } from '../domain/models/Store';
import { TruckProfile } from '../domain/models/TruckProfile';
import { Waypoint } from '../domain/models/Waypoint';
import {
  assignRandomStoreWeights,
  generateRandomStoreWeightKg,
  simulateDailyOrders,
} from '../infrastructure/seed/RandomWeightsTestHelper';
import { AsyncOptimizationRunner } from '../infrastructure/optimization/AsyncOptimizationRunner';
import { HistoricalCoOccurrenceAnalyzer } from '../domain/services/HistoricalCoOccurrenceAnalyzer';
import { RouteTrialEvaluator } from './RouteTrialEvaluator';
import { StoreDriverHistoryCalculator } from './StoreDriverHistoryCalculator';

const INITIAL_COLUMNS = 6;
const INITIAL_ROWS = 1;
const ENDPOINTS_STATE_KEY = 'matrix-endpoints';
const OPTIMIZE_MODE_STATE_KEY = 'optimize-redistribute';
const OPTIMIZATION_PRIORITY_STATE_KEY = 'optimization-priority';
const THINKING_EFFORT_STATE_KEY = 'thinking-effort';
const RESPECT_RECEIVING_HOURS_STATE_KEY = 'respect-receiving-hours';
const KEEP_SAME_REGION_STATE_KEY = 'keep-same-region';
const BALANCE_STORES_STATE_KEY = 'balance-stores-across-drivers';
const PREFER_HABITUAL_DRIVER_STATE_KEY = 'prefer-habitual-driver';
const LEARN_FROM_HISTORY_STATE_KEY = 'learn-from-history';
const ROW_METRICS_STATE_KEY = 'row-metrics';
const ROW_TRIALS_STATE_KEY = 'row-trials';
const DAILY_ORDERS_STATE_KEY = 'daily-orders';

export class RouteMatrixController {
  private rows: DriverRouteAssignment[];
  private itineraries: DailyItinerary[];
  private activeRowId: string | null = null;
  private isMapOpen = false;
  private columnCount = INITIAL_COLUMNS;
  private globalStartId = 'headquarters';
  private globalEndId = 'headquarters';
  private redistributeAcrossDrivers = false;
  private optimizationPriority: OptimizationPriority = 'balanced';
  private thinkingEffort: ThinkingEffortLevel = 3;
  private respectReceivingHours = true;
  private keepSameRegion = true;
  private balanceStoresAcrossDrivers = true;
  private preferHabitualDriver = true;
  private learnFromHistory = true;
  private cleanMatrixSnapshot = '';
  private drivers: ReadonlyArray<Driver> = [];
  private stores: ReadonlyArray<Store> = [];
  private dailyOrders: DailyOrderItem[] = [];
  private settings: AppSettings = AppSettings.createDefault();
  private readonly optimizingRowIds = new Set<string>();
  private readonly updatingMetricRowIds = new Set<string>();
  private readonly rowMetrics = new Map<string, RowRouteMetrics>();
  private readonly rowTrials = new Map<string, RouteTrialEntry[]>();
  private readonly coordinateCache = new Map<string, Coordinate>();
  private readonly trialEvaluator = new RouteTrialEvaluator();
  private readonly storeHistoryCalculator = new StoreDriverHistoryCalculator();
  private readonly optimizationRunner = new AsyncOptimizationRunner();
  private readonly historyCoOccurrenceAnalyzer =
    new HistoricalCoOccurrenceAnalyzer();

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly matrixRepository: IRepository<DriverRouteAssignment>,
    private readonly itineraryRepository: IRepository<DailyItinerary>,
    private readonly optimizer: IRouteOptimizer,
    private readonly fleetOptimizer: IFleetOptimizer,
    private readonly routingProvider: IRoutingProvider,
    private readonly geocoder: IGeocoder,
    private readonly stateStore: IKeyValueStore
  ) {
    const savedRows = this.matrixRepository.getAll();
    this.rows =
      savedRows.length > 0
        ? savedRows
        : Array.from({ length: INITIAL_ROWS }, () =>
            DriverRouteAssignment.createEmpty(INITIAL_COLUMNS)
          );

    this.itineraries = this.itineraryRepository.getAll();

    this.columnCount = Math.max(
      INITIAL_COLUMNS,
      ...this.rows.map((row) => row.storeIds.length)
    );
    this.loadSavedEndpoints();
    this.loadSavedRowMetrics();
    this.loadSavedRowTrials();
    this.loadSavedDailyOrders();
    const savedOptimizeMode = this.stateStore.get<boolean | string>(
      OPTIMIZE_MODE_STATE_KEY
    );
    this.redistributeAcrossDrivers =
      savedOptimizeMode === true || savedOptimizeMode === 'true';
    const savedPriority = this.stateStore.get<OptimizationPriority>(
      OPTIMIZATION_PRIORITY_STATE_KEY
    );
    if (
      savedPriority === 'balanced' ||
      savedPriority === 'shortest' ||
      savedPriority === 'cheapest' ||
      savedPriority === 'fewest-lights' ||
      savedPriority === 'fastest'
    ) {
      this.optimizationPriority = savedPriority;
    }
    const savedRespectHours = this.stateStore.get<boolean | string>(
      RESPECT_RECEIVING_HOURS_STATE_KEY
    );
    if (savedRespectHours === false || savedRespectHours === 'false') {
      this.respectReceivingHours = false;
    }
    const savedKeepSameRegion = this.stateStore.get<boolean | string>(
      KEEP_SAME_REGION_STATE_KEY
    );
    if (savedKeepSameRegion === false || savedKeepSameRegion === 'false') {
      this.keepSameRegion = false;
    }
    const savedBalanceStores = this.stateStore.get<boolean | string>(
      BALANCE_STORES_STATE_KEY
    );
    if (savedBalanceStores === false || savedBalanceStores === 'false') {
      this.balanceStoresAcrossDrivers = false;
    }
    const savedPreferHabitual = this.stateStore.get<boolean | string>(
      PREFER_HABITUAL_DRIVER_STATE_KEY
    );
    if (savedPreferHabitual === false || savedPreferHabitual === 'false') {
      this.preferHabitualDriver = false;
    }
    const savedLearnFromHistory = this.stateStore.get<boolean | string>(
      LEARN_FROM_HISTORY_STATE_KEY
    );
    if (savedLearnFromHistory === false || savedLearnFromHistory === 'false') {
      this.learnFromHistory = false;
    }
    const savedThinking = Number(
      this.stateStore.get<number | string>(THINKING_EFFORT_STATE_KEY)
    );
    if (
      savedThinking === 1 ||
      savedThinking === 2 ||
      savedThinking === 3 ||
      savedThinking === 4 ||
      savedThinking === 5
    ) {
      this.thinkingEffort = savedThinking;
    }
    this.syncThinkingEffortToOptimizer();
    this.markMatrixClean();
    this.registerEventListeners();
  }

  private syncThinkingEffortToOptimizer(): void {
    const candidate = this.optimizer as {
      setThinkingEffort?: (level: ThinkingEffortLevel) => void;
    };
    candidate.setThinkingEffort?.(this.thinkingEffort);
  }

  private loadSavedRowMetrics(): void {
    try {
      const parsed = this.stateStore.get<Record<string, RowRouteMetrics>>(
        ROW_METRICS_STATE_KEY
      );
      if (!parsed) return;
      const validIds = new Set(this.rows.map((r) => r.id));
      for (const [rowId, metric] of Object.entries(parsed)) {
        if (validIds.has(rowId) && metric && typeof metric.totalDistanceKm === 'number') {
          this.rowMetrics.set(rowId, metric);
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  private saveRowMetrics(): void {
    try {
      const payload = Object.fromEntries(this.rowMetrics.entries());
      this.stateStore.set(ROW_METRICS_STATE_KEY, payload);
    } catch {
      // Ignore storage errors
    }
  }

  private loadSavedRowTrials(): void {
    try {
      const parsed = this.stateStore.get<Record<string, RouteTrialEntry[]>>(
        ROW_TRIALS_STATE_KEY
      );
      if (!parsed) return;
      const validIds = new Set(this.rows.map((r) => r.id));
      for (const [rowId, trials] of Object.entries(parsed)) {
        if (validIds.has(rowId) && Array.isArray(trials) && trials.length > 0) {
          this.rowTrials.set(rowId, trials);
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  private saveRowTrials(): void {
    try {
      const payload = Object.fromEntries(this.rowTrials.entries());
      this.stateStore.set(ROW_TRIALS_STATE_KEY, payload);
    } catch {
      // Ignore storage errors
    }
  }

  private loadSavedDailyOrders(): void {
    try {
      const saved = this.stateStore.get<DailyOrderItem[]>(DAILY_ORDERS_STATE_KEY);
      if (Array.isArray(saved)) {
        this.dailyOrders = saved.filter(
          (item) => item && typeof item.storeId === 'string' && item.weightKg > 0
        );
      }
    } catch {
      this.dailyOrders = [];
    }
  }

  private saveDailyOrders(): void {
    try {
      this.stateStore.set(DAILY_ORDERS_STATE_KEY, this.dailyOrders);
    } catch {
      // Ignore storage errors
    }
  }

  private emitDailyOrdersState(): void {
    this.saveDailyOrders();
    this.eventBus.emit('matrix:daily-orders-changed', {
      orders: this.dailyOrders,
    });
  }

  private detectChangedStoreLocations(
    previousStores: ReadonlyArray<Store>,
    nextStores: ReadonlyArray<Store>
  ): Set<string> {
    const changed = new Set<string>();
    if (previousStores.length === 0) return changed;

    const prevMap = new Map(previousStores.map((store) => [store.id, store]));
    for (const next of nextStores) {
      const prev = prevMap.get(next.id);
      if (!prev) continue;

      const prevLat = prev.coordinate?.lat ?? null;
      const prevLng = prev.coordinate?.lng ?? null;
      const nextLat = next.coordinate?.lat ?? null;
      const nextLng = next.coordinate?.lng ?? null;

      if (
        prev.address !== next.address ||
        prevLat !== nextLat ||
        prevLng !== nextLng
      ) {
        changed.add(next.id);
      }
    }

    return changed;
  }

  private invalidateCachedRoutesForStores(
    changedStoreIds: ReadonlySet<string>
  ): Set<string> {
    const affectedRowIds = new Set<string>();
    if (changedStoreIds.size === 0) return affectedRowIds;

    for (const storeId of changedStoreIds) {
      this.coordinateCache.delete(storeId);
    }

    const endpointChanged =
      changedStoreIds.has(this.globalStartId) ||
      changedStoreIds.has(this.globalEndId);

    for (const row of this.rows) {
      const filledIds = row.getFilledStoreIds();
      if (filledIds.length === 0) continue;

      const rowTouchesStore =
        endpointChanged || filledIds.some((id) => changedStoreIds.has(id));
      if (rowTouchesStore) {
        this.rowMetrics.delete(row.id);
        this.rowTrials.delete(row.id);
        affectedRowIds.add(row.id);
      }
    }

    return affectedRowIds;
  }

  private async refreshAffectedAndMissingRowMetrics(
    affectedRowIds: ReadonlySet<string>
  ): Promise<void> {
    if (this.stores.length === 0) return;

    const targetRows = this.rows.filter(
      (row) =>
        row.getFilledStoreIds().length > 0 &&
        !this.updatingMetricRowIds.has(row.id) &&
        (affectedRowIds.has(row.id) || !this.rowMetrics.has(row.id))
    );
    if (targetRows.length === 0) return;

    await Promise.all(
      targetRows.map((row) => this.refreshRowMetricsSilently(row.id))
    );
  }

  private loadSavedEndpoints(): void {
    try {
      const parsed = this.stateStore.get<{ startId?: string; endId?: string }>(
        ENDPOINTS_STATE_KEY
      );
      if (!parsed) return;
      if (parsed.startId) this.globalStartId = parsed.startId;
      if (parsed.endId) this.globalEndId = parsed.endId;
    } catch {
      // Keep defaults
    }
  }

  public initialize(): void {
    this.emitMatrixState();
    this.emitDailyOrdersState();
    this.emitItinerariesState();
    this.emitMapVisibility();
  }

  private registerEventListeners(): void {
    this.eventBus.on('drivers:changed', ({ drivers }) => {
      this.drivers = drivers;
      this.emitMatrixState();
      if (this.isMapOpen) this.emitMapVisibility();
    });

    this.eventBus.on('stores:changed', ({ stores }) => {
      const changedStoreIds = this.detectChangedStoreLocations(
        this.stores,
        stores
      );
      this.stores = stores;

      const affectedRowIds = this.invalidateCachedRoutesForStores(changedStoreIds);
      this.emitMatrixState();
      void this.refreshAffectedAndMissingRowMetrics(affectedRowIds);

      if (
        this.isMapOpen &&
        this.activeRowId &&
        affectedRowIds.has(this.activeRowId)
      ) {
        void this.syncRowToMap(this.activeRowId);
      }
    });

    this.eventBus.on('settings:changed', ({ settings }) => {
      this.settings = settings;
      this.recomputeDieselForCachedMetrics();
      this.emitMatrixState();
      if (this.isMapOpen && this.activeRowId) {
        this.emitMapVisibility();
        void this.syncRowToMap(this.activeRowId);
      }
    });

    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      if (tab !== 'routes' && this.isMapOpen) {
        this.isMapOpen = false;
        this.eventBus.emit('map:store-details-changed', { details: null });
        this.emitMapVisibility();
      }
    });

    this.eventBus.on('map:close-requested', () => {
      this.isMapOpen = false;
      this.activeRowId = null;
      this.eventBus.emit('map:store-details-changed', { details: null });
      this.emitMatrixState();
      this.emitMapVisibility();
    });

    this.eventBus.on('matrix:row-add-requested', () => {
      this.rows = [...this.rows, DriverRouteAssignment.createEmpty(this.columnCount)];
      this.persistAndEmit();
    });

    this.eventBus.on('matrix:row-reorder-requested', ({ fromIndex, toIndex }) => {
      if (
        fromIndex < 0 ||
        fromIndex >= this.rows.length ||
        toIndex < 0 ||
        toIndex >= this.rows.length ||
        fromIndex === toIndex
      ) {
        return;
      }
      const nextRows = [...this.rows];
      const [moved] = nextRows.splice(fromIndex, 1);
      nextRows.splice(toIndex, 0, moved);
      this.rows = nextRows;
      this.persistAndEmit();
    });

    this.eventBus.on('matrix:column-add-requested', () => {
      this.columnCount += 1;
      this.emitMatrixState();
    });

    this.eventBus.on('matrix:row-remove-requested', ({ rowId }) => {
      this.rows = this.rows.filter((row) => row.id !== rowId);
      this.optimizingRowIds.delete(rowId);
      this.rowMetrics.delete(rowId);
      this.rowTrials.delete(rowId);
      if (this.activeRowId === rowId) {
        this.activeRowId = null;
        this.isMapOpen = false;
        this.emitMapVisibility();
      }
      this.persistAndEmit();
    });

    this.eventBus.on('matrix:row-selected', ({ rowId }) => {
      this.activateRow(rowId);
    });

    this.eventBus.on('matrix:row-driver-changed', ({ rowId, driverId }) => {
      this.rows = this.rows.map((row) =>
        row.id === rowId ? row.withDriver(driverId) : row
      );
      this.matrixRepository.saveAll(this.rows);
      this.syncRowAfterEdit(rowId);
    });

    this.eventBus.on('matrix:cell-store-changed', ({ rowId, columnIndex, storeId }) => {
      if (storeId && columnIndex >= this.columnCount - 1) {
        this.columnCount = columnIndex + 2;
      }
      this.rows = this.rows.map((row) =>
        row.id === rowId ? row.withStoreAt(columnIndex, storeId) : row
      );
      this.matrixRepository.saveAll(this.rows);
      this.syncRowAfterEdit(rowId);
    });

    this.eventBus.on('matrix:store-append-requested', ({ rowId, storeId }) => {
      this.rows = this.rows.map((row) => {
        if (row.id !== rowId) return row;
        const nextEntries = [
          ...row.getFilledEntries(),
          { storeId, weightKg: generateRandomStoreWeightKg(10, 700) },
        ];
        return row.withEntries(nextEntries, nextEntries.length);
      });
      this.matrixRepository.saveAll(this.rows);
      this.syncRowAfterEdit(rowId);
    });

    this.eventBus.on(
      'matrix:store-insert-requested',
      ({ rowId, storeId, index, weightKg }) => {
        const resolvedWeight =
          weightKg ??
          this.dailyOrders.find((order) => order.storeId === storeId)
            ?.weightKg ??
          generateRandomStoreWeightKg(10, 700);
        this.rows = this.rows.map((row) => {
          if (row.id !== rowId) return row;
          const nextEntries = [...row.getFilledEntries()];
          const safeIndex = Math.max(0, Math.min(index, nextEntries.length));
          nextEntries.splice(safeIndex, 0, {
            storeId,
            weightKg: resolvedWeight,
          });
          this.columnCount = Math.max(this.columnCount, nextEntries.length);
          return row.withEntries(nextEntries, this.columnCount);
        });
        this.rowTrials.delete(rowId);
        this.matrixRepository.saveAll(this.rows);
        this.syncRowAfterEdit(rowId);
      }
    );

    this.eventBus.on('matrix:store-remove-requested', ({ rowId, storeIndex }) => {
      this.rows = this.rows.map((row) => {
        if (row.id !== rowId) return row;
        const nextEntries = row.getFilledEntries();
        nextEntries.splice(storeIndex, 1);
        return row.withEntries(nextEntries, nextEntries.length);
      });
      this.matrixRepository.saveAll(this.rows);
      this.syncRowAfterEdit(rowId);
    });

    this.eventBus.on(
      'matrix:store-weight-changed',
      ({ rowId, storeIndex, weightKg }) => {
        this.rows = this.rows.map((row) =>
          row.id === rowId
            ? row.withWeightAtFilledIndex(storeIndex, weightKg)
            : row
        );
        this.matrixRepository.saveAll(this.rows);
        this.emitMatrixState();
      }
    );

    this.eventBus.on('matrix:store-inspected', ({ rowId, storeIndex }) => {
      void this.inspectStoreInMap(rowId, storeIndex);
    });

    this.eventBus.on(
      'matrix:daily-order-inspected',
      ({ storeId, weightKg }) => {
        void this.inspectDailyOrderStoreInMap(storeId, weightKg);
      }
    );

    this.eventBus.on('matrix:randomize-weights-requested', () => {
      this.rows = assignRandomStoreWeights(this.rows, 10, 700);
      this.persistAndEmit();
    });

    this.eventBus.on('matrix:simulate-daily-orders-requested', () => {
      this.dailyOrders = simulateDailyOrders(this.stores, 10, 700);
      this.emitDailyOrdersState();
    });

    this.eventBus.on('matrix:view-day-stores-map-requested', () => {
      void this.showAllDayStoresOnMap();
    });

    this.eventBus.on(
      'matrix:daily-orders-organize-requested',
      ({ date, vehicleCount }) => {
        if (!Number.isSafeInteger(vehicleCount) || vehicleCount < 1) {
          this.eventBus.emit('app:error', {
            message: 'Informe um número inteiro de carros, no mínimo 1.',
          });
          return;
        }
        void this.organizeDailyOrdersWithAiAsync(date, vehicleCount);
      }
    );

    this.eventBus.on(
      'matrix:store-move-requested',
      ({ fromRowId, fromIndex, toRowId, toIndex }) => {
        this.moveStoreChip(fromRowId, fromIndex, toRowId, toIndex);
      }
    );

    this.eventBus.on('matrix:row-optimize-requested', ({ rowId }) => {
      void this.optimizeRowAsync(rowId);
    });

    this.eventBus.on('matrix:apply-trial-requested', ({ rowId, storeIds }) => {
      this.applyTrialToRow(rowId, storeIds);
    });

    this.eventBus.on('matrix:optimize-all-requested', () => {
      if (this.redistributeAcrossDrivers) {
        void this.optimizeFleetAsync();
      } else {
        void this.optimizeEachDriverIndependently();
      }
    });

    this.eventBus.on(
      'matrix:optimize-mode-changed',
      ({ redistributeAcrossDrivers }) => {
        this.redistributeAcrossDrivers = redistributeAcrossDrivers;
        this.stateStore.set(OPTIMIZE_MODE_STATE_KEY, redistributeAcrossDrivers);
        this.emitMatrixState();
      }
    );

    this.eventBus.on(
      'matrix:respect-receiving-hours-changed',
      ({ respectReceivingHours }) => {
        this.respectReceivingHours = respectReceivingHours;
        this.stateStore.set(
          RESPECT_RECEIVING_HOURS_STATE_KEY,
          respectReceivingHours
        );
        this.emitMatrixState();
      }
    );

    this.eventBus.on('matrix:thinking-effort-changed', ({ thinkingEffort }) => {
      this.thinkingEffort = thinkingEffort;
      this.stateStore.set(THINKING_EFFORT_STATE_KEY, thinkingEffort);
      this.syncThinkingEffortToOptimizer();
      this.emitMatrixState();
    });

    this.eventBus.on('matrix:keep-same-region-changed', ({ keepSameRegion }) => {
      this.keepSameRegion = keepSameRegion;
      this.stateStore.set(KEEP_SAME_REGION_STATE_KEY, keepSameRegion);
      this.emitMatrixState();
    });

    this.eventBus.on(
      'matrix:balance-stores-changed',
      ({ balanceStoresAcrossDrivers }) => {
        this.balanceStoresAcrossDrivers = balanceStoresAcrossDrivers;
        this.stateStore.set(
          BALANCE_STORES_STATE_KEY,
          balanceStoresAcrossDrivers
        );
        this.emitMatrixState();
      }
    );

    this.eventBus.on(
      'matrix:prefer-habitual-driver-changed',
      ({ preferHabitualDriver }) => {
        this.preferHabitualDriver = preferHabitualDriver;
        this.stateStore.set(
          PREFER_HABITUAL_DRIVER_STATE_KEY,
          preferHabitualDriver
        );
        this.emitMatrixState();
      }
    );

    this.eventBus.on(
      'matrix:learn-from-history-changed',
      ({ learnFromHistory }) => {
        this.learnFromHistory = learnFromHistory;
        this.stateStore.set(LEARN_FROM_HISTORY_STATE_KEY, learnFromHistory);
        this.emitMatrixState();
      }
    );

    this.eventBus.on('matrix:optimization-priority-changed', ({ priority }) => {
      this.optimizationPriority = priority;
      this.stateStore.set(OPTIMIZATION_PRIORITY_STATE_KEY, priority);
      // Re-rank existing evaluated alternatives immediately using the new criterion
      this.rowTrials.forEach((trials, rowId) => {
        if (trials.length > 0) {
          const chosenKey = trials
            .find((t) => t.isChosen)
            ?.storeIds.join('|');
          const reevaluated = this.trialEvaluator.evaluate(
            trials,
            this.optimizationPriority
          );
          this.rowTrials.set(
            rowId,
            reevaluated.map((t) => ({
              ...t,
              isChosen: t.storeIds.join('|') === chosenKey,
            }))
          );
        }
      });
      this.emitMatrixState();
    });

    this.eventBus.on('matrix:endpoints-changed', ({ startId, endId }) => {
      this.globalStartId = startId;
      this.globalEndId = endId;
      this.stateStore.set(ENDPOINTS_STATE_KEY, { startId, endId });
      this.rowMetrics.clear();
      this.emitMatrixState();
      if (this.isMapOpen && this.activeRowId) {
        this.emitMapVisibility();
        void this.syncRowToMap(this.activeRowId);
      }
    });

    this.eventBus.on('route:optimize-requested', () => {
      if (!this.activeRowId) {
        void this.optimizeFleetAsync();
        return;
      }
      void this.optimizeRowAsync(this.activeRowId);
    });

    this.eventBus.on('matrix:date-change-requested', ({ targetDate, currentDate }) => {
      if (!targetDate || targetDate === currentDate) return;

      const hasContent = this.rows.some(
        (row) => row.driverId || row.getFilledStoreIds().length > 0
      );
      if (currentDate && this.hasUnsavedMatrixChanges() && hasContent) {
        this.eventBus.emit('itinerary:unsaved-changes-confirmation-needed', {
          currentDate,
          targetDate,
        });
        return;
      }

      this.switchToDate(targetDate);
    });

    this.eventBus.on(
      'matrix:date-switch-confirmed',
      ({ targetDate, currentDate, action }) => {
        if (action === 'save') {
          void this.saveDailyItinerary(currentDate, true).then(() => {
            this.switchToDate(targetDate);
          });
          return;
        }
        this.switchToDate(targetDate);
      }
    );

    this.eventBus.on('itinerary:save-requested', ({ date, overwrite }) => {
      if (!date) {
        this.eventBus.emit('app:error', {
          message: 'Selecione uma data antes de salvar o itinerário.',
        });
        return;
      }
      void this.saveDailyItinerary(date, overwrite ?? false);
    });

    this.eventBus.on('itinerary:load-requested', ({ itineraryId }) => {
      this.loadItineraryIntoMatrix(itineraryId);
    });

    this.eventBus.on('itinerary:delete-requested', ({ itineraryId }) => {
      this.itineraries = this.itineraries.filter((item) => item.id !== itineraryId);
      this.itineraryRepository.saveAll(this.itineraries);
      this.emitItinerariesState();
    });
  }

  private activateRow(rowId: string): void {
    this.activeRowId = rowId;
    this.isMapOpen = true;
    this.eventBus.emit('map:store-details-changed', { details: null });
    this.emitMatrixState();
    this.emitMapVisibility();
    void this.syncRowToMap(rowId);
  }

  private async showAllDayStoresOnMap(): Promise<void> {
    const storeIds = new Set<string>();
    this.dailyOrders.forEach((order) => storeIds.add(order.storeId));
    this.rows.forEach((row) => {
      row.getFilledStoreIds().forEach((id) => storeIds.add(id));
    });

    const dayStores = Array.from(storeIds)
      .map((id) => this.stores.find((store) => store.id === id))
      .filter((store): store is Store => Boolean(store));

    if (dayStores.length === 0) {
      this.eventBus.emit('app:error', {
        message: 'Nenhuma loja adicionada ou simulada para o dia.',
      });
      return;
    }

    this.activeRowId = null;
    this.isMapOpen = true;
    this.emitMatrixState();
    this.eventBus.emit('map:store-details-changed', { details: null });
    this.eventBus.emit('route:cleared', undefined);
    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title: `Lojas do Dia (${dayStores.length})`,
      subtitle: 'Todos os pontos do dia sem rota traçada',
      showOptimizeAction: false,
    });

    const resolved = await this.resolveWaypointsForStores(dayStores);
    const waypoints = resolved.map(
      ({ store, waypoint }, idx) =>
        new Waypoint(
          store.id,
          store.name,
          waypoint.coordinate,
          store.getReceivingStartMinutes(),
          'stop',
          String(idx + 1),
          store.address
        )
    );

    this.eventBus.emit('waypoints:changed', { waypoints });
  }

  private async inspectStoreInMap(
    rowId: string,
    storeIndex: number
  ): Promise<void> {
    const row = this.rows.find((item) => item.id === rowId);
    if (!row) return;

    const entries = row.getFilledEntries();
    const entry = entries[storeIndex];
    if (!entry) return;

    const store = this.stores.find((s) => s.id === entry.storeId);
    if (!store) return;

    const driver = this.getDriverForRow(row);
    const driverName = driver?.name ?? 'Sem motorista';
    const order = storeIndex + 1;
    const metrics = this.rowMetrics.get(rowId);
    const scheduleItem = metrics?.stopSchedule.find((s) => s.order === order);
    const eta = scheduleItem?.eta ?? null;
    const waitMinutes = scheduleItem?.waitMinutes ?? 0;

    this.activeRowId = rowId;
    this.isMapOpen = true;
    this.emitMatrixState();

    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title: store.name,
      subtitle: `Parada #${order} · ${driverName}`,
      showOptimizeAction: false,
    });

    const resolved = await this.resolveWaypointsForStores([store]);
    const coord =
      resolved[0]?.waypoint.coordinate ?? store.coordinate ?? null;

    this.eventBus.emit('route:cleared', undefined);

    if (coord) {
      const storeWaypoint = new Waypoint(
        store.id,
        `Loja ${order}: ${store.name}`,
        coord,
        store.getReceivingStartMinutes(),
        'stop',
        String(order),
        store.address
      );
      this.eventBus.emit('waypoints:changed', { waypoints: [storeWaypoint] });
    } else {
      this.eventBus.emit('waypoints:changed', { waypoints: [] });
    }

    const driverHistory = this.storeHistoryCalculator.computeForStore({
      storeId: store.id,
      itineraries: this.itineraries,
      drivers: this.drivers,
    });

    this.eventBus.emit('map:store-details-changed', {
      details: {
        rowId,
        storeIndex,
        storeId: store.id,
        name: store.name,
        address: store.address,
        receivingStartTime: store.receivingStartTime ?? '',
        weightKg: entry.weightKg,
        order,
        driverName,
        eta,
        waitMinutes,
        lat: coord?.lat ?? 0,
        lng: coord?.lng ?? 0,
        driverHistory,
      },
    });
  }

  private async inspectDailyOrderStoreInMap(
    storeId: string,
    weightKg: number | null
  ): Promise<void> {
    for (const row of this.rows) {
      const filled = row.getFilledEntries();
      const idx = filled.findIndex((entry) => entry.storeId === storeId);
      if (idx >= 0) {
        await this.inspectStoreInMap(row.id, idx);
        return;
      }
    }

    const store = this.stores.find((s) => s.id === storeId);
    if (!store) return;

    this.activeRowId = null;
    this.isMapOpen = true;
    this.emitMatrixState();

    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title: store.name,
      subtitle: 'Pedido do dia · Aguardando motorista',
      showOptimizeAction: false,
    });

    const resolved = await this.resolveWaypointsForStores([store]);
    const coord =
      resolved[0]?.waypoint.coordinate ?? store.coordinate ?? null;

    this.eventBus.emit('route:cleared', undefined);

    if (coord) {
      const storeWaypoint = new Waypoint(
        store.id,
        store.name,
        coord,
        store.getReceivingStartMinutes(),
        'stop',
        '1',
        store.address
      );
      this.eventBus.emit('waypoints:changed', { waypoints: [storeWaypoint] });
    } else {
      this.eventBus.emit('waypoints:changed', { waypoints: [] });
    }

    const driverHistory = this.storeHistoryCalculator.computeForStore({
      storeId: store.id,
      itineraries: this.itineraries,
      drivers: this.drivers,
    });

    this.eventBus.emit('map:store-details-changed', {
      details: {
        rowId: '',
        storeIndex: -1,
        storeId: store.id,
        name: store.name,
        address: store.address,
        receivingStartTime: store.receivingStartTime ?? '',
        weightKg,
        order: 0,
        driverName: 'Aguardando motorista',
        eta: null,
        waitMinutes: 0,
        lat: coord?.lat ?? 0,
        lng: coord?.lng ?? 0,
        driverHistory,
      },
    });
  }

  private syncRowAfterEdit(rowId: string, secondaryRowId?: string): void {
    this.emitMatrixState();

    const affectedIds = secondaryRowId && secondaryRowId !== rowId
      ? [rowId, secondaryRowId]
      : [rowId];

    for (const id of affectedIds) {
      if (this.isMapOpen && this.activeRowId === id) {
        this.emitMapVisibility();
        void this.syncRowToMap(id);
      } else {
        void this.refreshRowMetricsSilently(id);
      }
    }
  }

  private async refreshRowMetricsSilently(rowId: string): Promise<void> {
    const row = this.rows.find((item) => item.id === rowId);
    if (!row) return;

    if (row.getFilledStoreIds().length === 0) {
      this.rowMetrics.delete(rowId);
      this.updatingMetricRowIds.delete(rowId);
      this.emitMatrixState();
      return;
    }

    this.updatingMetricRowIds.add(rowId);
    this.emitMatrixState();

    try {
      const metrics = await this.computeMetricsForRow(row);
      if (metrics) {
        this.rowMetrics.set(rowId, metrics);
      } else {
        this.rowMetrics.delete(rowId);
      }
    } finally {
      this.updatingMetricRowIds.delete(rowId);
      this.emitMatrixState();
    }
  }

  private moveStoreChip(
    fromRowId: string,
    fromIndex: number,
    toRowId: string,
    toIndex: number
  ): void {
    const sourceRow = this.rows.find((r) => r.id === fromRowId);
    if (!sourceRow) return;

    const sourceEntries = sourceRow.getFilledEntries();
    if (fromIndex < 0 || fromIndex >= sourceEntries.length) return;

    const [movedEntry] = sourceEntries.splice(fromIndex, 1);

    if (fromRowId === toRowId) {
      const clampedTarget = Math.max(0, Math.min(toIndex, sourceEntries.length));
      sourceEntries.splice(clampedTarget, 0, movedEntry);

      this.rows = this.rows.map((row) =>
        row.id === fromRowId
          ? row.withEntries(sourceEntries, sourceEntries.length)
          : row
      );
      this.matrixRepository.saveAll(this.rows);
      this.syncRowAfterEdit(fromRowId);
      return;
    }

    const targetRow = this.rows.find((r) => r.id === toRowId);
    if (!targetRow) return;

    const targetEntries = targetRow.getFilledEntries();
    const clampedTarget = Math.max(0, Math.min(toIndex, targetEntries.length));
    targetEntries.splice(clampedTarget, 0, movedEntry);

    this.rows = this.rows.map((row) => {
      if (row.id === fromRowId) {
        return row.withEntries(sourceEntries, sourceEntries.length);
      }
      if (row.id === toRowId) {
        return row.withEntries(targetEntries, targetEntries.length);
      }
      return row;
    });

    this.matrixRepository.saveAll(this.rows);
    this.syncRowAfterEdit(fromRowId, toRowId);
  }

  private loadItineraryIntoMatrix(itineraryId: string): void {
    const itinerary = this.itineraries.find((item) => item.id === itineraryId);
    if (!itinerary) return;

    const maxStores = Math.max(
      INITIAL_COLUMNS,
      ...itinerary.routes.map((r) => r.storeIds.length + 1)
    );
    this.columnCount = maxStores;
    this.rowMetrics.clear();
    this.rowTrials.clear();

    const historicalDriverNames: Record<string, string> = {};
    const historicalStoreNames: Record<string, string> = {};

    this.rows = itinerary.routes.map((route) => {
      const entries = route.storeIds.map((storeId, idx) => {
        if (route.storeNames[idx]) {
          historicalStoreNames[storeId] = route.storeNames[idx];
        }
        return {
          storeId,
          weightKg: route.storeWeights?.[idx] ?? null,
        };
      });
      const assignment = DriverRouteAssignment.createEmpty(
        this.columnCount,
        route.driverId
      ).withEntries(entries, this.columnCount);

      if (
        route.driverName &&
        route.driverName !== 'Sem motorista' &&
        route.driverName !== 'Motorista não definido'
      ) {
        historicalDriverNames[assignment.id] = route.driverName;
      }

      if (route.trials && route.trials.length > 0) {
        this.rowTrials.set(assignment.id, route.trials);
      }

      const driver = this.getDriverForRow(assignment);
      const startMin = this.getPlannedDepartureMinutes(driver);
      const chosenTrial =
        route.trials?.find((t) => t.isChosen) ?? route.trials?.[0];
      const restoredTrafficLights =
        typeof route.estimatedTrafficLights === 'number' &&
        Number.isFinite(route.estimatedTrafficLights)
          ? route.estimatedTrafficLights
          : typeof chosenTrial?.estimatedTrafficLights === 'number' &&
              Number.isFinite(chosenTrial.estimatedTrafficLights)
            ? chosenTrial.estimatedTrafficLights
            : Math.round(route.totalDistanceKm * 0.45);
      if (route.totalDistanceKm > 0) {
        this.rowMetrics.set(assignment.id, {
          totalDistanceKm: route.totalDistanceKm,
          estimatedDurationMinutes: route.estimatedDurationMinutes,
          estimatedDieselCost: route.estimatedDieselCost,
          estimatedTrafficLights: restoredTrafficLights,
          stopCount: route.storeIds.length,
          departureTime: this.formatMinutesAsClock(startMin),
          estimatedFinishTime: this.formatMinutesAsClock(
            startMin + route.estimatedDurationMinutes
          ),
          stopSchedule: [],
        });
      }
      return assignment;
    });

    this.activeRowId = null;
    this.isMapOpen = false;
    this.markMatrixClean();
    this.matrixRepository.saveAll(this.rows);
    this.emitMatrixState();
    this.emitMapVisibility();
    this.eventBus.emit('itinerary:loaded', {
      itineraryId: itinerary.id,
      date: itinerary.date,
      historicalDriverNames,
      historicalStoreNames,
    });
    this.eventBus.emit('matrix:date-changed', {
      date: itinerary.date,
      loadedFromItinerary: true,
    });
    this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
  }

  private switchToDate(targetDate: string): void {
    const existing = this.itineraries.find((item) => item.date === targetDate);
    if (existing) {
      this.loadItineraryIntoMatrix(existing.id);
      return;
    }

    this.columnCount = INITIAL_COLUMNS;
    this.rowMetrics.clear();
    this.rowTrials.clear();
    this.rows = Array.from({ length: INITIAL_ROWS }, () =>
      DriverRouteAssignment.createEmpty(INITIAL_COLUMNS)
    );
    this.activeRowId = null;
    this.isMapOpen = false;
    this.markMatrixClean();
    this.matrixRepository.saveAll(this.rows);
    this.emitMatrixState();
    this.emitMapVisibility();
    this.eventBus.emit('matrix:date-changed', {
      date: targetDate,
      loadedFromItinerary: false,
    });
  }

  private async optimizeEachDriverIndependently(): Promise<void> {
    const candidateRows = this.rows.filter(
      (row) => row.getFilledStoreIds().length >= 2
    );

    if (candidateRows.length === 0) {
      this.eventBus.emit('app:error', {
        message: 'Adicione pelo menos 2 lojas em um motorista para otimizar.',
      });
      return;
    }

    const useFastBulk = candidateRows.length >= 4;
    if (useFastBulk) {
      candidateRows.forEach((row) => {
        this.rowTrials.set(row.id, []);
        this.optimizingRowIds.add(row.id);
      });
      this.emitMatrixState();
    }

    await this.runWithConcurrency(candidateRows, 4, (row) =>
      this.optimizeRowAsync(row.id, useFastBulk)
    );
  }

  private async runWithConcurrency<T>(
    items: ReadonlyArray<T>,
    concurrency: number,
    worker: (item: T) => Promise<void>
  ): Promise<void> {
    let cursor = 0;
    const runners = Array.from(
      { length: Math.min(concurrency, items.length) },
      async () => {
        while (cursor < items.length) {
          const current = items[cursor];
          cursor += 1;
          await worker(current);
        }
      }
    );
    await Promise.all(runners);
  }

  private async optimizeFleetAsync(): Promise<void> {
    const candidateRows = this.rows.filter(
      (row) => row.driverId || row.getFilledStoreIds().length > 0
    );

    const allEntries = candidateRows.flatMap((row) =>
      row.getFilledEntries().map((entry, idx) => ({
        itemId: `${row.id}::${idx}`,
        rowId: row.id,
        storeId: entry.storeId,
        weightKg: entry.weightKg,
      }))
    );

    if (candidateRows.length === 0 || allEntries.length < 2) {
      this.eventBus.emit('app:error', {
        message: 'Preencha pelo menos 2 lojas na matriz para reorganizar com IA.',
      });
      return;
    }

    const rowIds = candidateRows.map((row) => row.id);
    const baselines = new Map<string, RowRouteMetrics>();

    // Start optimizing visual state immediately BEFORE any async metric/geocoding calls
    rowIds.forEach((id) => {
      this.rowTrials.set(id, []);
      this.optimizingRowIds.add(id);
    });
    this.emitMatrixState();
    await this.waitNextPaintFrame();

    for (const row of candidateRows) {
      const existing =
        this.rowMetrics.get(row.id) ?? (await this.computeMetricsForRow(row));
      if (existing) baselines.set(row.id, existing);
    }

    if (this.isMapOpen) {
      this.eventBus.emit('route:calculating', {
        message: 'IA redistribuindo entregas respeitando o peso de cada caminhão...',
      });
    }

    try {
      const uniqueStoreIds = Array.from(new Set(allEntries.map((e) => e.storeId)));
      const uniqueStores = uniqueStoreIds
        .map((id) => this.stores.find((s) => s.id === id))
        .filter((s): s is Store => Boolean(s));

      const resolvedStores = await this.resolveWaypointsForStores(uniqueStores);
      const resolvedByStoreId = new Map(
        resolvedStores.map((entry) => [entry.store.id, entry])
      );

      const itemById = new Map<string, { storeId: string; weightKg: number | null }>();
      const fleetItems: FleetDeliveryItemInput[] = [];

      for (const entry of allEntries) {
        const resolved = resolvedByStoreId.get(entry.storeId);
        if (!resolved) continue;

        itemById.set(entry.itemId, {
          storeId: entry.storeId,
          weightKg: entry.weightKg,
        });
        fleetItems.push({
          itemId: entry.itemId,
          storeId: entry.storeId,
          name: resolved.store.name,
          address: resolved.store.address,
          lat: resolved.waypoint.coordinate.lat,
          lng: resolved.waypoint.coordinate.lng,
          receivingStartTime: resolved.store.receivingStartTime,
          weightKg: entry.weightKg ?? 0,
        });
      }

      const habitualMap = this.preferHabitualDriver
        ? this.computeHabitualDriversByStore()
        : new Map<string, { driverId: string; driverName: string }>();
      for (const item of fleetItems) {
        const habitual = habitualMap.get(item.storeId);
        if (habitual) {
          item.habitualDriverId = habitual.driverId;
          item.habitualDriverName = habitual.driverName;
        }
      }

      // Auto-fill any unassigned candidate rows with available registered drivers
      const assignedDriverIds = new Set(
        candidateRows
          .map((row) => row.driverId)
          .filter((id): id is string => Boolean(id))
      );
      const rankedAvailableDrivers = this.rankAvailableDriversForStores(
        uniqueStoreIds,
        habitualMap,
        assignedDriverIds
      );
      let availCursor = 0;
      const autoFilledRowDrivers = new Map<string, string>();
      for (const row of candidateRows) {
        if (!row.driverId && availCursor < rankedAvailableDrivers.length) {
          const picked = rankedAvailableDrivers[availCursor++];
          autoFilledRowDrivers.set(row.id, picked.id);
          assignedDriverIds.add(picked.id);
        }
      }
      if (autoFilledRowDrivers.size > 0) {
        this.rows = this.rows.map((row) => {
          const nextDriverId = autoFilledRowDrivers.get(row.id);
          return nextDriverId ? row.withDriver(nextDriverId) : row;
        });
      }

      const fleetDrivers: FleetDriverInput[] = [];
      for (const row of candidateRows) {
        const effectiveRow =
          this.rows.find((item) => item.id === row.id) ?? row;
        const driver = this.getDriverForRow(effectiveRow);
        const originWp = await this.resolveOriginWaypointForRow(effectiveRow);
        const rowItemIds = allEntries
          .filter((e) => e.rowId === row.id && itemById.has(e.itemId))
          .map((e) => e.itemId);

        fleetDrivers.push({
          rowId: row.id,
          driverId: driver?.id ?? null,
          driverName: driver?.name ?? null,
          truckWeightTons:
            driver?.truckProfile.weightTons ??
            TruckProfile.createDefault(this.settings.defaultVehicleCapacityKg)
              .weightTons,
          origin: originWp
            ? {
                label: originWp.label,
                lat: originWp.coordinate.lat,
                lng: originWp.coordinate.lng,
              }
            : null,
          currentItemIds: rowItemIds,
        });
      }

      const bestAssignments = await this.computeBestPairwiseFleetAssignments(
        fleetDrivers,
        fleetItems
      );

      const assignmentMap = new Map(
        bestAssignments.map((a) => [a.rowId, a.itemIds])
      );

      const maxAssigned = Math.max(
        this.columnCount,
        ...bestAssignments.map((a) => a.itemIds.length + 1)
      );
      this.columnCount = maxAssigned;

      this.rows = this.rows.map((row) => {
        const nextItemIds = assignmentMap.get(row.id);
        if (!nextItemIds) return row;
        const entriesWithWeights = nextItemIds
          .map((itemId) => itemById.get(itemId))
          .filter((e): e is { storeId: string; weightKg: number | null } =>
            Boolean(e)
          );
        return row.withEntries(entriesWithWeights, this.columnCount);
      });

      this.matrixRepository.saveAll(this.rows);

      const unassignedRowIds = rowIds.filter((id) => !assignmentMap.has(id));
      if (unassignedRowIds.length > 0) {
        unassignedRowIds.forEach((id) => this.optimizingRowIds.delete(id));
        this.emitMatrixState();
      }

      const assignedRows = this.rows.filter((row) => assignmentMap.has(row.id));
      await this.runWithConcurrency(assignedRows, 4, async (row) => {
        try {
          await this.selectBestOrderForRowAfterFleet(
            row.id,
            baselines.get(row.id)
          );
          if (this.activeRowId === row.id && this.isMapOpen) {
            await this.syncRowToMap(row.id);
          }
        } finally {
          this.optimizingRowIds.delete(row.id);
          this.emitMatrixState();
        }
      });
    } catch {
      this.eventBus.emit('app:error', {
        message: 'Erro ao reorganizar a frota com IA.',
      });
    } finally {
      rowIds.forEach((id) => this.optimizingRowIds.delete(id));
      this.emitMatrixState();
    }
  }

  private async selectBestOrderForRowAfterFleet(
    rowId: string,
    baselineMetric: RowRouteMetrics | undefined
  ): Promise<void> {
    const row = this.rows.find((item) => item.id === rowId);
    if (!row) return;

    const stores = this.getStoresForRow(row);
    if (stores.length === 0) {
      this.rowMetrics.delete(rowId);
      this.rowTrials.delete(rowId);
      return;
    }

    const originWaypoint = await this.resolveOriginWaypointForRow(row);
    const returnWaypoint = await this.resolveReturnWaypoint();
    const resolved = await this.resolveWaypointsForStores(stores);

    if (resolved.length === 0) {
      this.rowMetrics.delete(rowId);
      return;
    }

    const driver = this.getDriverForRow(row);
    const truckProfile = driver?.truckProfile ?? TruckProfile.createDefault();
    const trials = await this.evaluateRouteCandidates({
      rowId,
      initialLabel: 'IA Frota',
      aiLabel: 'IA Motorista',
      resolved,
      originWaypoint,
      returnWaypoint,
      driver,
      truckProfile,
      streamProgress: false,
      fastBulkMode: true,
    });

    if (trials.length === 0) {
      const metrics = await this.computeMetricsForRow(row, baselineMetric);
      if (metrics) this.rowMetrics.set(rowId, metrics);
      else this.rowMetrics.delete(rowId);
      return;
    }

    const markedTrials = this.trialEvaluator.evaluate(
      trials,
      this.optimizationPriority
    );
    const bestTrial = markedTrials.find((t) => t.isBest) ?? markedTrials[0];
    const finalizedTrials = markedTrials.map((t) => ({
      ...t,
      isChosen: t.id === bestTrial.id,
    }));

    this.rowTrials.set(rowId, finalizedTrials);

    this.rows = this.rows.map((item) =>
      item.id === rowId
        ? item.withOrderedStores(bestTrial.storeIds, this.columnCount)
        : item
    );
    this.matrixRepository.saveAll(this.rows);

    const updatedRow = this.rows.find((item) => item.id === rowId);
    if (updatedRow) {
      const metrics = await this.computeMetricsForRow(updatedRow, baselineMetric);
      if (metrics) this.rowMetrics.set(rowId, metrics);
      else this.rowMetrics.delete(rowId);
    }
  }

  private computeHabitualDriversByStore(): Map<
    string,
    { driverId: string; driverName: string }
  > {
    const countsByStore = new Map<string, Map<string, { count: number; name: string }>>();

    const bump = (storeId: string, driverId: string, driverName: string): void => {
      const storeMap = countsByStore.get(storeId) ?? new Map();
      const prev = storeMap.get(driverId);
      storeMap.set(driverId, { count: (prev?.count ?? 0) + 1, name: driverName });
      countsByStore.set(storeId, storeMap);
    };

    for (const itinerary of this.itineraries) {
      for (const route of itinerary.routes) {
        if (!route.driverId || !route.driverName) continue;
        for (const storeId of route.storeIds) {
          bump(storeId, route.driverId, route.driverName);
        }
      }
    }

    const result = new Map<string, { driverId: string; driverName: string }>();
    countsByStore.forEach((driverCounts, storeId) => {
      let bestId = '';
      let bestName = '';
      let bestCount = 0;
      driverCounts.forEach((entry, driverId) => {
        if (entry.count > bestCount) {
          bestCount = entry.count;
          bestId = driverId;
          bestName = entry.name;
        }
      });
      if (bestId) {
        result.set(storeId, { driverId: bestId, driverName: bestName });
      }
    });

    return result;
  }

  private async organizeDailyOrdersWithAiAsync(
    date: string,
    vehicleCount: number
  ): Promise<void> {
    if (this.optimizingRowIds.size > 0) return;

    const validOrders = this.dailyOrders
      .map((order) => {
        const store = this.stores.find((s) => s.id === order.storeId);
        return store ? { store, weightKg: order.weightKg } : null;
      })
      .filter((entry): entry is { store: Store; weightKg: number } => Boolean(entry));

    if (validOrders.length === 0) {
      this.eventBus.emit('app:error', {
        message: 'Simule ou adicione pedidos do dia antes de organizar com IA.',
      });
      return;
    }

    const habitualMap = this.preferHabitualDriver
      ? this.computeHabitualDriversByStore()
      : new Map<string, { driverId: string; driverName: string }>();
    const defaultCapKg = this.settings.defaultVehicleCapacityKg;

    const workingRows: DriverRouteAssignment[] = this.rows
      .filter((row) => row.driverId)
      .slice(0, vehicleCount)
      .map((row) => row.withEntries([], this.columnCount));

    const existingDriverIds = new Set(
      workingRows.map((r) => r.driverId).filter((id): id is string => Boolean(id))
    );

    const rankedDriversToAssign = this.rankAvailableDriversForStores(
      validOrders.map((o) => o.store.id),
      habitualMap,
      existingDriverIds
    );
    for (const driver of rankedDriversToAssign) {
      if (workingRows.length >= vehicleCount) break;
      workingRows.push(
        DriverRouteAssignment.createEmpty(this.columnCount, driver.id)
      );
      existingDriverIds.add(driver.id);
    }

    while (workingRows.length < vehicleCount) {
      workingRows.push(DriverRouteAssignment.createEmpty(this.columnCount, null));
    }

    const totalWeightKg = validOrders.reduce((sum, o) => sum + o.weightKg, 0);
    const totalCapacityKg = workingRows.reduce((sum, r) => {
      const driver = this.getDriverForRow(r);
      return sum + (driver?.truckProfile.getCapacityKg() ?? defaultCapKg);
    }, 0);
    if (totalCapacityKg < totalWeightKg) {
      this.eventBus.emit('app:error', {
        message: `A capacidade dos ${vehicleCount} carros é insuficiente para atender aos pedidos.`,
      });
      return;
    }

    // Remember current state so a failure never wipes the matrix
    const previousRows = this.rows;
    const previousTrials = new Map(this.rowTrials);

    // Phase 1: Immediately create all driver/vehicle rows pre-populated with an initial
    // preview distribution so the Style 01 odometer slot-roll runs DURING the entire AI analysis
    const previewBuckets: Array<Array<{ storeId: string; weightKg: number }>> =
      Array.from({ length: workingRows.length }, () => []);
    validOrders.forEach((order, idx) => {
      previewBuckets[idx % workingRows.length].push({
        storeId: order.store.id,
        weightKg: order.weightKg,
      });
    });
    const maxPreviewCols = Math.max(
      this.columnCount,
      ...previewBuckets.map((b) => b.length)
    );
    this.columnCount = maxPreviewCols;
    this.rows = workingRows.map((row, idx) =>
      row.withEntries(previewBuckets[idx], maxPreviewCols)
    );
    this.rowMetrics.clear();
    this.rowTrials.clear();
    this.optimizingRowIds.clear();
    this.rows.forEach((row) => {
      this.optimizingRowIds.add(row.id);
    });
    this.emitMatrixState();
    await this.waitNextPaintFrame();

    try {
      const resolvedStores = await this.resolveWaypointsForStores(
        validOrders.map((o) => o.store)
      );
      const coordByStoreId = new Map(
        resolvedStores.map((r) => [r.store.id, r.waypoint.coordinate])
      );

      const fleetItems: FleetDeliveryItemInput[] = [];
      const orderByItemId = new Map<string, { store: Store; weightKg: number }>();

      validOrders.forEach((order, idx) => {
        const coord = coordByStoreId.get(order.store.id) ?? order.store.coordinate;
        if (!coord) return;
        const itemId = `daily-${idx}`;
        const habitual = habitualMap.get(order.store.id);
        orderByItemId.set(itemId, order);
        fleetItems.push({
          itemId,
          storeId: order.store.id,
          name: order.store.name,
          address: order.store.address,
          lat: coord.lat,
          lng: coord.lng,
          receivingStartTime: order.store.receivingStartTime,
          weightKg: order.weightKg,
          habitualDriverId: habitual?.driverId ?? null,
          habitualDriverName: habitual?.driverName ?? null,
        });
      });

      if (fleetItems.length === 0) {
        this.rows = previousRows;
        this.rowTrials.clear();
        previousTrials.forEach((v, k) => this.rowTrials.set(k, v));
        this.eventBus.emit('app:error', {
          message: 'Nenhuma loja dos pedidos do dia possui coordenadas válidas.',
        });
        return;
      }

      const fleetDrivers: FleetDriverInput[] = [];
      for (const row of workingRows) {
        const driver = this.getDriverForRow(row);
        const originWp = await this.resolveOriginWaypointForRow(row);
        fleetDrivers.push({
          rowId: row.id,
          driverId: driver?.id ?? null,
          driverName: driver?.name ?? null,
          truckWeightTons:
            driver?.truckProfile.weightTons ??
            TruckProfile.createDefault(defaultCapKg).weightTons,
          origin: originWp
            ? {
                label: originWp.label,
                lat: originWp.coordinate.lat,
                lng: originWp.coordinate.lng,
              }
            : null,
          currentItemIds: [],
        });
      }

      const bestAssignments = await this.computeBestPairwiseFleetAssignments(
        fleetDrivers,
        fleetItems
      );
      const assignmentMap = new Map(
        bestAssignments.map((a) => [a.rowId, a.itemIds])
      );

      let nextRows = workingRows.map((row) => {
        const itemIds = assignmentMap.get(row.id) ?? [];
        const entries = itemIds
          .map((id) => orderByItemId.get(id))
          .filter((o): o is { store: Store; weightKg: number } => Boolean(o))
          .map((o) => ({ storeId: o.store.id, weightKg: o.weightKg }));
        return row.withEntries(entries, Math.max(this.columnCount, entries.length));
      });

      // Keep rows that have a driver OR received orders (drop unused empty placeholder rows)
      nextRows = nextRows.filter(
        (row) => row.driverId || row.getFilledStoreIds().length > 0
      );

      this.columnCount = Math.max(
        this.columnCount,
        ...nextRows.map((r) => r.getFilledStoreIds().length)
      );
      this.rows = nextRows;
      this.rowMetrics.clear();
      this.matrixRepository.saveAll(this.rows);
      this.emitMatrixState();

      const filledNextRows = nextRows.filter(
        (r) => r.getFilledStoreIds().length > 0
      );
      nextRows
        .filter((r) => r.getFilledStoreIds().length === 0)
        .forEach((r) => this.optimizingRowIds.delete(r.id));

      await this.runWithConcurrency(filledNextRows, 4, async (row) => {
        try {
          await this.selectBestOrderForRowAfterFleet(row.id, undefined);
        } finally {
          this.optimizingRowIds.delete(row.id);
          this.emitMatrixState();
        }
      });

      await this.saveDailyItinerary(date, true);
    } catch {
      this.rows = previousRows;
      this.rowTrials.clear();
      previousTrials.forEach((v, k) => this.rowTrials.set(k, v));
      this.eventBus.emit('app:error', {
        message: 'Erro ao organizar os pedidos do dia com IA.',
      });
    } finally {
      this.optimizingRowIds.clear();
      this.emitMatrixState();
    }
  }

  private async computeBestPairwiseFleetAssignments(
    fleetDrivers: ReadonlyArray<FleetDriverInput>,
    fleetItems: ReadonlyArray<FleetDeliveryItemInput>
  ): Promise<FleetRowAssignment[]> {
    const firstOrigin = fleetDrivers.find((d) => d.origin)?.origin;
    const depotCoord = firstOrigin
      ? new Coordinate(firstOrigin.lat, firstOrigin.lng)
      : new Coordinate(
          fleetItems.reduce((s, i) => s + i.lat, 0) / fleetItems.length,
          fleetItems.reduce((s, i) => s + i.lng, 0) / fleetItems.length
        );

    const matrixWaypoints: Waypoint[] = [
      new Waypoint('depot', firstOrigin?.label ?? 'Matriz', depotCoord),
      ...fleetItems.map(
        (item) =>
          new Waypoint(
            item.itemId,
            item.name,
            new Coordinate(item.lat, item.lng)
          )
      ),
    ];

    const defaultTruck = TruckProfile.createDefault(
      this.settings.defaultVehicleCapacityKg
    );
    const matrixWithDepot = await this.routingProvider.calculatePairwiseMatrix(
      matrixWaypoints,
      defaultTruck
    );

    const passesByEffort: Record<ThinkingEffortLevel, number> = {
      1: 1,
      2: 2,
      3: 3,
      4: 5,
      5: 8,
    };

    const historicalCoOccurrence = this.learnFromHistory
      ? this.historyCoOccurrenceAnalyzer.analyze(this.itineraries)
      : undefined;

    const allowedStoreIds = new Set(fleetItems.map((i) => i.storeId));
    const storeNameById = new Map(this.stores.map((s) => [s.id, s.name]));
    const enrichedFleetItems: FleetDeliveryItemInput[] = fleetItems.map((item) => {
      const partners =
        this.learnFromHistory && historicalCoOccurrence
          ? historicalCoOccurrence
              .getTopPartners(item.storeId, allowedStoreIds, 4)
              .map(
                (p) => `${storeNameById.get(p.storeId) ?? p.storeId} (${p.count}x)`
              )
          : [];
      return {
        ...item,
        habitualDriverId: this.preferHabitualDriver
          ? (item.habitualDriverId ?? null)
          : null,
        habitualDriverName: this.preferHabitualDriver
          ? (item.habitualDriverName ?? null)
          : null,
        historicalPartners: partners,
      };
    });

    const historicalPairAffinities =
      this.learnFromHistory && historicalCoOccurrence
        ? historicalCoOccurrence.toAffinityMap(allowedStoreIds)
        : undefined;

    const clusteringInput = {
      drivers: fleetDrivers,
      items: enrichedFleetItems,
      matrixWithDepot,
      priority: this.optimizationPriority,
      dieselPricePerLiter: this.settings.dieselPricePerLiter,
      truckKmPerLiter: this.settings.truckKmPerLiter,
      thinkingEffort: this.thinkingEffort,
      refinementPasses: passesByEffort[this.thinkingEffort] ?? 3,
      keepSameRegion: this.keepSameRegion,
      balanceStoresAcrossDrivers: this.balanceStoresAcrossDrivers,
      preferHabitualDriver: this.preferHabitualDriver,
      respectReceivingHours: this.respectReceivingHours,
      learnFromHistory: this.learnFromHistory,
      historicalPairAffinities,
      departureMinutes: this.settings.getDepartureMinutes(),
      unloadingMinutesPerStore: this.settings.unloadingMinutesPerStore,
    };

    const clarkeWrightAssignments =
      await this.optimizationRunner.buildOptimalFleetAssignments(
        clusteringInput
      );

    if (this.thinkingEffort === 1) {
      return clarkeWrightAssignments;
    }

    try {
      const aiResult = await this.fleetOptimizer.optimizeFleet(
        fleetDrivers,
        enrichedFleetItems,
        {
          priority: this.optimizationPriority,
          thinkingEffort: this.thinkingEffort,
          respectReceivingHours: this.respectReceivingHours,
          keepSameRegion: this.keepSameRegion,
          balanceStoresAcrossDrivers: this.balanceStoresAcrossDrivers,
          preferHabitualDriver: this.preferHabitualDriver,
          learnFromHistory: this.learnFromHistory,
        }
      );
      const [refinedAiAssignments, cwCost, rawAiCost] = await Promise.all([
        this.optimizationRunner.refineFleetAssignments(
          aiResult.assignments,
          clusteringInput
        ),
        this.optimizationRunner.evaluateFleetCost(
          clarkeWrightAssignments,
          clusteringInput
        ),
        this.optimizationRunner.evaluateFleetCost(
          aiResult.assignments,
          clusteringInput
        ),
      ]);
      const refinedAiCost = await this.optimizationRunner.evaluateFleetCost(
        refinedAiAssignments,
        clusteringInput
      );

      if (rawAiCost <= refinedAiCost && rawAiCost <= cwCost) {
        return aiResult.assignments;
      }
      return refinedAiCost <= cwCost
        ? refinedAiAssignments
        : clarkeWrightAssignments;
    } catch {
      return clarkeWrightAssignments;
    }
  }

  private async saveDailyItinerary(
    date: string,
    overwrite = false
  ): Promise<void> {
    const filledRows = this.rows.filter(
      (row) => row.driverId || row.getFilledStoreIds().length > 0
    );

    if (filledRows.length === 0) {
      this.eventBus.emit('app:error', {
        message: 'Preencha pelo menos uma rota antes de salvar o itinerário.',
      });
      return;
    }

    const existing = this.itineraries.find((item) => item.date === date);
    if (existing && !overwrite) {
      this.eventBus.emit('itinerary:overwrite-confirmation-needed', {
        date,
        existingKm: existing.getTotalDistanceKm(),
        existingDiesel: existing.getTotalDieselCost(),
      });
      return;
    }

    const savedRoutes: SavedDriverRouteItem[] = [];

    for (const row of filledRows) {
      const driver = this.getDriverForRow(row);
      const validEntries = row
        .getFilledEntries()
        .map((entry) => {
          const store = this.stores.find((s) => s.id === entry.storeId);
          return store ? { store, weightKg: entry.weightKg } : null;
        })
        .filter(
          (item): item is { store: Store; weightKg: number | null } =>
            Boolean(item)
        );
      const origin = this.getEffectiveOriginForRow(row);

      let metrics = this.rowMetrics.get(row.id);
      if (!metrics && validEntries.length > 0) {
        metrics = await this.computeMetricsForRow(row);
        if (metrics) this.rowMetrics.set(row.id, metrics);
      }

      savedRoutes.push({
        driverId: driver?.id ?? null,
        driverName: driver?.name ?? '',
        originLabel: origin?.label ?? null,
        storeIds: validEntries.map((item) => item.store.id),
        storeNames: validEntries.map((item) => item.store.name),
        storeWeights: validEntries.map((item) => item.weightKg),
        trials: this.rowTrials.get(row.id) ?? [],
        totalDistanceKm: metrics?.totalDistanceKm ?? 0,
        estimatedDurationMinutes: metrics?.estimatedDurationMinutes ?? 0,
        estimatedDieselCost: metrics?.estimatedDieselCost ?? 0,
        estimatedTrafficLights: metrics?.estimatedTrafficLights,
      });
    }

    const itinerary = DailyItinerary.create(date, savedRoutes);
    const remaining = this.itineraries.filter((item) => item.date !== date);
    this.itineraries = [itinerary, ...remaining];
    this.itineraryRepository.saveAll(this.itineraries);
    this.markMatrixClean();
    this.emitMatrixState();
    this.emitItinerariesState();
    this.eventBus.emit('itinerary:saved', {
      date,
      overwritten: Boolean(existing),
    });
  }

  private async computeMetricsForRow(
    row: DriverRouteAssignment,
    baseline?: RowRouteMetrics
  ): Promise<RowRouteMetrics | undefined> {
    const indexedStores = this.getIndexedStoresForRow(row);
    const originWaypoint = await this.resolveOriginWaypointForRow(row);
    const returnWaypoint = await this.resolveReturnWaypoint();
    const resolved = await this.resolveWaypointsForIndexedStores(indexedStores);

    const waypoints = [
      ...(originWaypoint ? [originWaypoint] : []),
      ...resolved.map((e) => e.waypoint),
      ...(returnWaypoint ? [returnWaypoint] : []),
    ];

    if (waypoints.length < 2) return undefined;

    const driver = this.getDriverForRow(row);
    const truckProfile = driver?.truckProfile ?? TruckProfile.createDefault();
    const routing = await this.routingProvider.calculateRoute(
      waypoints,
      truckProfile,
      {
        departureMinutes: this.getPlannedDepartureMinutes(driver),
        unloadingMinutesPerStore: this.settings.unloadingMinutesPerStore,
        priority: this.optimizationPriority,
      }
    );

    return this.buildRowMetrics(
      waypoints,
      routing.totalDistanceKm,
      routing.estimatedDurationMinutes,
      routing.estimatedTrafficLights,
      routing.heavyManeuvers,
      indexedStores.length,
      baseline,
      true,
      driver
    );
  }

  private applyTrialToRow(rowId: string, storeIds: string[]): void {
    this.rows = this.rows.map((row) =>
      row.id === rowId
        ? row.withOrderedStores(storeIds, Math.max(this.columnCount, storeIds.length))
        : row
    );

    const key = storeIds.join('|');
    const existingTrials = this.rowTrials.get(rowId);
    if (existingTrials) {
      this.rowTrials.set(
        rowId,
        existingTrials.map((t) => ({
          ...t,
          isChosen: t.storeIds.join('|') === key,
        }))
      );
    }

    this.matrixRepository.saveAll(this.rows);
    this.syncRowAfterEdit(rowId);
  }

  private async optimizeRowAsync(
    rowId: string,
    fastBulkMode = false
  ): Promise<void> {
    if (!fastBulkMode && this.optimizingRowIds.has(rowId)) return;

    const row = this.rows.find((item) => item.id === rowId);
    if (!row) {
      this.optimizingRowIds.delete(rowId);
      return;
    }

    const stores = this.getStoresForRow(row);
    if (stores.length < 2) {
      if (!fastBulkMode) {
        this.eventBus.emit('app:error', {
          message: 'Adicione pelo menos 2 lojas para a IA otimizar.',
        });
      }
      this.optimizingRowIds.delete(rowId);
      this.emitMatrixState();
      return;
    }

    // Start optimizing visual state immediately at millisecond 0
    if (!fastBulkMode) {
      this.rowTrials.set(rowId, []);
      this.optimizingRowIds.add(rowId);
      this.emitMatrixState();
      await this.waitNextPaintFrame();
    }

    if (this.activeRowId === rowId) {
      this.eventBus.emit('route:calculating', {
        message: 'IA testando alternativas de rota...',
      });
    }

    const originWaypoint = await this.resolveOriginWaypointForRow(row);
    const returnWaypoint = await this.resolveReturnWaypoint();
    const baseline =
      this.rowMetrics.get(rowId) ?? (await this.computeMetricsForRow(row));

    try {
      const resolved = await this.resolveWaypointsForStores(stores);
      const driver = this.getDriverForRow(row);
      const truckProfile = driver?.truckProfile ?? TruckProfile.createDefault();
      const trials = await this.evaluateRouteCandidates({
        rowId,
        initialLabel: 'Original',
        aiLabel: 'IA Gemini',
        resolved,
        originWaypoint,
        returnWaypoint,
        driver,
        truckProfile,
        streamProgress: !fastBulkMode,
        fastBulkMode,
      });

      if (trials.length === 0) return;

      const markedTrials = this.trialEvaluator.evaluate(
        trials,
        this.optimizationPriority
      );
      const bestTrial = markedTrials.find((t) => t.isBest) ?? markedTrials[0];

      const finalizedTrials = markedTrials.map((t) => ({
        ...t,
        isChosen: t.id === bestTrial.id,
      }));
      this.rowTrials.set(rowId, finalizedTrials);

      this.rows = this.rows.map((item) =>
        item.id === rowId
          ? item.withOrderedStores(bestTrial.storeIds, this.columnCount)
          : item
      );

      this.matrixRepository.saveAll(this.rows);

      const updatedRow = this.rows.find((r) => r.id === rowId);
      if (updatedRow) {
        const metrics = await this.computeMetricsForRow(updatedRow, baseline);
        if (metrics) this.rowMetrics.set(rowId, metrics);
      }

      const distanceSavedKm = Math.max(
        0,
        (baseline?.totalDistanceKm ?? bestTrial.totalDistanceKm) -
          bestTrial.totalDistanceKm
      );

      if (this.activeRowId === rowId && this.isMapOpen) {
        await this.syncRowToMap(rowId, distanceSavedKm);
      }
    } catch {
      this.eventBus.emit('app:error', {
        message: 'Erro ao otimizar rota com IA. Tente novamente.',
      });
    } finally {
      this.optimizingRowIds.delete(rowId);
      this.emitMatrixState();
    }
  }

  private async evaluateRouteCandidates(params: {
    rowId: string;
    initialLabel: string;
    aiLabel: string;
    resolved: ReadonlyArray<{ store: Store; waypoint: Waypoint }>;
    originWaypoint: Waypoint | null;
    returnWaypoint: Waypoint | null;
    driver: Driver | null | undefined;
    truckProfile: TruckProfile;
    streamProgress: boolean;
    fastBulkMode?: boolean;
  }): Promise<RouteTrialEntry[]> {
    const {
      rowId,
      initialLabel,
      aiLabel,
      resolved,
      originWaypoint,
      returnWaypoint,
      driver,
      truckProfile,
      streamProgress,
      fastBulkMode = false,
    } = params;

    const trials: RouteTrialEntry[] = [];
    const seenKeys = new Set<string>();

    // Build full N×N directed road distance & duration matrix ONCE for all candidates
    const matrixWaypoints = [
      ...(originWaypoint ? [originWaypoint] : []),
      ...resolved.map((e) => e.waypoint),
      ...(returnWaypoint ? [returnWaypoint] : []),
    ];
    const pairwiseMatrix =
      resolved.length >= 2
        ? await this.routingProvider.calculatePairwiseMatrix(
            matrixWaypoints,
            truckProfile
          )
        : null;
    const indexByStorePos = new Map(
      resolved.map((entry, idx) => [entry, idx + (originWaypoint ? 1 : 0)])
    );
    const originMatrixIdx = originWaypoint ? 0 : null;
    const returnMatrixIdx = returnWaypoint
      ? matrixWaypoints.length - 1
      : null;

    const recordCandidate = async (
      label: string,
      entries: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
    ): Promise<void> => {
      if (entries.length === 0) return;
      const key = entries.map((e) => e.store.id).join('|');
      if (seenKeys.has(key)) return;
      seenKeys.add(key);

      const candidateWaypoints = [
        ...(originWaypoint ? [originWaypoint] : []),
        ...entries.map((e) => e.waypoint),
        ...(returnWaypoint ? [returnWaypoint] : []),
      ];

      if (candidateWaypoints.length < 2) return;

      const startMin = this.getPlannedDepartureMinutes(driver);
      let totalDistanceKm = 0;
      let estimatedDurationMinutes = 0;
      let estimatedTrafficLights = 0;
      let heavyManeuvers = 0;

      if (fastBulkMode && pairwiseMatrix) {
        const seqIndices: number[] = [];
        if (originMatrixIdx !== null) seqIndices.push(originMatrixIdx);
        for (const entry of entries) {
          const mIdx = indexByStorePos.get(entry);
          if (mIdx !== undefined) seqIndices.push(mIdx);
        }
        if (returnMatrixIdx !== null) seqIndices.push(returnMatrixIdx);

        for (let s = 0; s < seqIndices.length - 1; s += 1) {
          const a = seqIndices[s];
          const b = seqIndices[s + 1];
          const legKm = pairwiseMatrix.distancesKm[a]?.[b] ?? 0;
          const legMin = pairwiseMatrix.durationsMinutes[a]?.[b] ?? 0;
          totalDistanceKm += legKm;
          estimatedDurationMinutes += legMin;
          const matrixLights = pairwiseMatrix.trafficLights?.[a]?.[b];
          if (typeof matrixLights === 'number' && Number.isFinite(matrixLights)) {
            estimatedTrafficLights += Math.round(matrixLights);
          } else {
            const avgSpd = legMin > 0.05 ? legKm / (legMin / 60) : 38;
            estimatedTrafficLights += Math.round(
              avgSpd >= 62
                ? Math.min(3, legKm * 0.04)
                : avgSpd >= 45
                  ? legKm * 0.28
                  : legKm * 0.95 + Math.max(0, legMin - (legKm / 50) * 60) * 1.25
            );
          }
        }
      } else {
        const routing = await this.routingProvider.calculateRoute(
          candidateWaypoints,
          truckProfile,
          {
            departureMinutes: startMin,
            unloadingMinutesPerStore: this.settings.unloadingMinutesPerStore,
            priority: this.optimizationPriority,
          }
        );
        totalDistanceKm = routing.totalDistanceKm;
        estimatedDurationMinutes = routing.estimatedDurationMinutes;
        estimatedTrafficLights = routing.estimatedTrafficLights;
        heavyManeuvers = routing.heavyManeuvers;
      }

      const { stops: schedule } = this.buildStopSchedule(
        candidateWaypoints,
        estimatedDurationMinutes,
        startMin
      );
      const totalWaitMinutes = this.respectReceivingHours
        ? schedule.reduce((sum, item) => sum + item.waitMinutes, 0)
        : 0;
      const openingInversionMinutes = this.respectReceivingHours
        ? this.computeOpeningInversionMinutes(entries)
        : 0;
      const totalDurationWithUnloading =
        estimatedDurationMinutes +
        entries.length * this.settings.unloadingMinutesPerStore +
        totalWaitMinutes;

      trials.push({
        id: crypto.randomUUID(),
        label,
        storeIds: entries.map((e) => e.store.id),
        storeNames: entries.map((e) => e.store.name),
        totalDistanceKm,
        estimatedDurationMinutes: totalDurationWithUnloading,
        totalWaitMinutes,
        openingInversionMinutes,
        estimatedDieselCost: this.settings.estimateDieselCost(
          totalDistanceKm,
          estimatedTrafficLights,
          heavyManeuvers
        ),
        estimatedTrafficLights,
        estimatedFinishTime: this.formatMinutesAsClock(
          startMin + totalDurationWithUnloading
        ),
        isBest: false,
        isChosen: false,
      });

      if (streamProgress) {
        this.rowTrials.set(
          rowId,
          this.trialEvaluator.evaluate(trials, this.optimizationPriority)
        );
      }
    };

    await recordCandidate(initialLabel, resolved);

    if (resolved.length < 2 || !pairwiseMatrix) {
      return trials;
    }

    const solverInput = {
      stopCount: resolved.length,
      hasOrigin: Boolean(originWaypoint),
      hasReturn: Boolean(returnWaypoint),
      matrix: pairwiseMatrix,
      stopReceivingMinutes: resolved.map((e) =>
        this.respectReceivingHours ? e.store.getReceivingStartMinutes() : null
      ),
      departureMinutes: this.getPlannedDepartureMinutes(driver),
      unloadingMinutesPerStore: this.settings.unloadingMinutesPerStore,
      dieselPricePerLiter: this.settings.dieselPricePerLiter,
      truckKmPerLiter: this.settings.truckKmPerLiter,
      priority: this.optimizationPriority,
      thinkingEffort: this.thinkingEffort,
      respectReceivingHours: this.respectReceivingHours,
    };

    const pairwiseCandidates =
      await this.optimizationRunner.solveRouteCandidates(solverInput);
    for (const candidate of pairwiseCandidates) {
      const orderedEntries = candidate.orderedStopIndices.map(
        (idx) => resolved[idx]
      );
      await recordCandidate(candidate.label, orderedEntries);
    }

    if (
      this.respectReceivingHours &&
      resolved.some((e) => e.store.getReceivingStartMinutes() !== null)
    ) {
      const byOpening = [...resolved].sort((a, b) => {
        const timeA = a.store.getReceivingStartMinutes() ?? 9999;
        const timeB = b.store.getReceivingStartMinutes() ?? 9999;
        return timeA - timeB;
      });
      await recordCandidate('Horário abertura', byOpening);
    }

    // Dedicated single-driver AI route optimization (skipped in bulk fleet mode where Held-Karp N×N is exact & instant)
    if (!fastBulkMode) {
      const indexedResolved = resolved.map((entry, idx) => ({
        keyId: `${entry.store.id}::${idx}`,
        entry,
        waypoint: new Waypoint(
          `${entry.store.id}::${idx}`,
          entry.store.name,
          entry.waypoint.coordinate,
          this.respectReceivingHours
            ? entry.store.getReceivingStartMinutes()
            : null,
          'stop',
          undefined,
          entry.store.address
        ),
      }));

      const aiInput = originWaypoint
        ? [originWaypoint, ...indexedResolved.map((item) => item.waypoint)]
        : indexedResolved.map((item) => item.waypoint);

      const aiResult = await this.optimizer.optimize(aiInput, {
        truckWeightTons: driver?.truckProfile.weightTons,
        hasFixedOrigin: Boolean(originWaypoint),
        priority: this.optimizationPriority,
        respectReceivingHours: this.respectReceivingHours,
      });

      const orderedAiWaypoints = originWaypoint
        ? aiResult.orderedWaypoints.slice(1)
        : aiResult.orderedWaypoints;

      const byKeyId = new Map(
        indexedResolved.map((item) => [item.keyId, item.entry])
      );
      const aiEntries = orderedAiWaypoints
        .map((wp) => byKeyId.get(wp.id))
        .filter((e): e is { store: Store; waypoint: Waypoint } => Boolean(e));

      if (aiEntries.length === resolved.length) {
        await recordCandidate(aiLabel, aiEntries);
      }
    }

    return trials;
  }

  private computeOpeningInversionMinutes(
    entries: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
  ): number {
    let total = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const opensI = entries[i].store.getReceivingStartMinutes();
      if (opensI === null) continue;
      for (let j = i + 1; j < entries.length; j += 1) {
        const opensJ = entries[j].store.getReceivingStartMinutes();
        if (opensJ !== null && opensI > opensJ) {
          total += opensI - opensJ;
        }
      }
    }
    return total;
  }

  private async syncRowToMap(
    rowId: string,
    distanceSavedKm = 0
  ): Promise<void> {
    const row = this.rows.find((item) => item.id === rowId);
    if (!row || this.activeRowId !== rowId) return;

    const indexedStores = this.getIndexedStoresForRow(row);
    if (indexedStores.length === 0) {
      this.rowMetrics.delete(rowId);
      this.emitMatrixState();
      this.eventBus.emit('waypoints:changed', { waypoints: [] });
      this.eventBus.emit('route:cleared', undefined);
      return;
    }

    try {
      if (!this.optimizingRowIds.has(rowId)) {
        this.eventBus.emit('route:calculating', {
          message: 'Carregando rota no mapa...',
        });
      }

      const originWaypoint = await this.resolveOriginWaypointForRow(row);
      const returnWaypoint = await this.resolveReturnWaypoint();
      const resolved = await this.resolveWaypointsForIndexedStores(indexedStores);

      if (this.activeRowId !== rowId) return;

      const storeWaypoints = resolved.map((entry) => entry.waypoint);
      const waypoints = [
        ...(originWaypoint ? [originWaypoint] : []),
        ...storeWaypoints,
        ...(returnWaypoint ? [returnWaypoint] : []),
      ];

      this.eventBus.emit('waypoints:changed', { waypoints });

      if (waypoints.length < 2) {
        this.rowMetrics.delete(rowId);
        this.emitMatrixState();
        this.eventBus.emit('route:cleared', undefined);
        return;
      }

      const driver = this.getDriverForRow(row);
      const truckProfile = driver?.truckProfile ?? TruckProfile.createDefault();
      const routing = await this.routingProvider.calculateRoute(
        waypoints,
        truckProfile,
        {
          departureMinutes: this.getPlannedDepartureMinutes(driver),
          unloadingMinutesPerStore: this.settings.unloadingMinutesPerStore,
          fetchExactTrafficLights: true,
          priority: this.optimizationPriority,
        }
      );

      if (this.activeRowId !== rowId) return;

      const totalDurationWithUnloading =
        routing.estimatedDurationMinutes +
        indexedStores.length * this.settings.unloadingMinutesPerStore;

      const existingMetric = this.rowMetrics.get(rowId);
      const nextMetrics = this.buildRowMetrics(
        waypoints,
        routing.totalDistanceKm,
        routing.estimatedDurationMinutes,
        routing.estimatedTrafficLights,
        routing.heavyManeuvers,
        indexedStores.length,
        existingMetric
          ? {
              ...existingMetric,
              totalDistanceKm:
                existingMetric.previousDistanceKm ?? existingMetric.totalDistanceKm,
              estimatedDurationMinutes:
                existingMetric.previousDurationMinutes ??
                existingMetric.estimatedDurationMinutes,
              estimatedDieselCost:
                existingMetric.previousDieselCost ?? existingMetric.estimatedDieselCost,
            }
          : undefined,
        Boolean(existingMetric?.previousDistanceKm !== undefined),
        driver
      );

      this.rowMetrics.set(rowId, nextMetrics);
      this.emitMatrixState();

      const routePlan = new RoutePlan({
        orderedWaypoints: waypoints,
        geometry: routing.geometry,
        trafficSegments: routing.trafficSegments,
        trafficLightLocations: routing.trafficLightLocations,
        alerts: routing.alerts,
        totalDistanceKm: routing.totalDistanceKm,
        estimatedDurationMinutes: totalDurationWithUnloading,
        estimatedDieselCost: nextMetrics.estimatedDieselCost,
        estimatedTrafficLights: routing.estimatedTrafficLights,
        heavyManeuvers: routing.heavyManeuvers,
        distanceSavedKm,
        truckProfile,
      });

      this.eventBus.emit('map:route-schedule-changed', {
        schedule: {
          departureTime: nextMetrics.departureTime,
          estimatedFinishTime: nextMetrics.estimatedFinishTime,
          returnTravelMinutes: nextMetrics.returnTravelMinutes,
          unloadingMinutesPerStore: this.settings.unloadingMinutesPerStore,
          stops: nextMetrics.stopSchedule,
        },
      });
      this.eventBus.emit('route:calculated', { routePlan });
    } catch {
      if (this.activeRowId === rowId) {
        this.eventBus.emit('app:error', {
          message: 'Não foi possível localizar um dos endereços cadastrados.',
        });
      }
    }
  }

  private buildRowMetrics(
    waypoints: ReadonlyArray<Waypoint>,
    totalDistanceKm: number,
    drivingDurationMinutes: number,
    estimatedTrafficLights: number,
    heavyManeuvers: number,
    stopCount: number,
    baseline?: RowRouteMetrics,
    keepBaseline = true,
    driver?: Driver | null
  ): RowRouteMetrics {
    const startMinutes = this.getPlannedDepartureMinutes(driver);
    const totalUnloadingMinutes =
      stopCount * this.settings.unloadingMinutesPerStore;
    const { stops: stopSchedule, returnTravelMinutes } = this.buildStopSchedule(
      waypoints,
      drivingDurationMinutes,
      startMinutes
    );
    const totalWaitMinutes = stopSchedule.reduce(
      (sum, item) => sum + item.waitMinutes,
      0
    );
    const totalDurationMinutes =
      drivingDurationMinutes + totalUnloadingMinutes + totalWaitMinutes;

    const lastArrival =
      stopSchedule.length > 0
        ? startMinutes + totalDurationMinutes
        : startMinutes;

    return {
      totalDistanceKm,
      estimatedDurationMinutes: totalDurationMinutes,
      totalWaitMinutes,
      estimatedDieselCost: this.settings.estimateDieselCost(
        totalDistanceKm,
        estimatedTrafficLights,
        heavyManeuvers
      ),
      estimatedTrafficLights,
      previousDistanceKm: keepBaseline ? baseline?.totalDistanceKm : undefined,
      previousDurationMinutes: keepBaseline
        ? baseline?.estimatedDurationMinutes
        : undefined,
      previousDieselCost: keepBaseline ? baseline?.estimatedDieselCost : undefined,
      stopCount,
      departureTime: this.formatMinutesAsClock(startMinutes),
      estimatedFinishTime: this.formatMinutesAsClock(lastArrival),
      returnTravelMinutes,
      stopSchedule,
    };
  }

  private buildStopSchedule(
    waypoints: ReadonlyArray<Waypoint>,
    drivingDurationMinutes: number,
    startMinutes: number
  ): { stops: StopScheduleItem[]; returnTravelMinutes: number } {
    if (waypoints.length < 2) {
      return { stops: [], returnTravelMinutes: 0 };
    }

    const segmentDistances: number[] = [];
    let totalStraight = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      const dist = waypoints[i].coordinate.distanceKmTo(waypoints[i + 1].coordinate);
      segmentDistances.push(dist);
      totalStraight += dist;
    }

    let elapsed = startMinutes;
    let returnTravelMinutes = 0;
    const stops: StopScheduleItem[] = [];

    for (let i = 1; i < waypoints.length; i++) {
      const wp = waypoints[i];
      const legShare =
        totalStraight > 0
          ? segmentDistances[i - 1] / totalStraight
          : 1 / (waypoints.length - 1);
      const legMinutes = drivingDurationMinutes * legShare;
      elapsed += legMinutes;

      if (wp.role !== 'stop') {
        if (wp.role === 'destination') {
          returnTravelMinutes = Math.round(legMinutes);
        }
        continue;
      }

      const opensAt = wp.formatReceivingTime();
      const waitMinutes =
        wp.receivingStartMinutes !== null && elapsed < wp.receivingStartMinutes
          ? Math.round(wp.receivingStartMinutes - elapsed)
          : 0;

      stops.push({
        order: Number(wp.markerText) || stops.length + 1,
        name: wp.label.replace(/^Loja \d+:\s*/, ''),
        eta: this.formatMinutesAsClock(elapsed),
        opensAt,
        waitMinutes,
        travelMinutes: Math.round(legMinutes),
      });

      elapsed += waitMinutes + this.settings.unloadingMinutesPerStore;
    }

    return { stops, returnTravelMinutes };
  }

  private getPlannedDepartureMinutes(driver?: Driver | null): number {
    const fallback = this.settings.getDepartureMinutes();
    return driver ? driver.getDepartureMinutes(fallback) : fallback;
  }

  private formatMinutesAsClock(totalMinutes: number): string {
    const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
    const h = String(Math.floor(normalized / 60)).padStart(2, '0');
    const m = String(normalized % 60).padStart(2, '0');
    return `${h}:${m}`;
  }

  private recomputeDieselForCachedMetrics(): void {
    this.rowMetrics.forEach((metric, rowId) => {
      this.rowMetrics.set(rowId, {
        ...metric,
        estimatedDieselCost: this.settings.estimateDieselCost(
          metric.totalDistanceKm,
          metric.estimatedTrafficLights
        ),
      });
    });
  }

  private getStoresForRow(row: DriverRouteAssignment): Store[] {
    return row
      .getFilledStoreIds()
      .map((id) => this.stores.find((s) => s.id === id))
      .filter((s): s is Store => Boolean(s));
  }

  private getIndexedStoresForRow(
    row: DriverRouteAssignment
  ): Array<{ store: Store; columnNumber: number }> {
    const result: Array<{ store: Store; columnNumber: number }> = [];
    row.storeIds.forEach((storeId, index) => {
      if (!storeId) return;
      const store = this.stores.find((s) => s.id === storeId);
      if (store) {
        result.push({ store, columnNumber: index + 1 });
      }
    });
    return result;
  }

  private async resolveWaypointsForIndexedStores(
    entries: ReadonlyArray<{ store: Store; columnNumber: number }>
  ): Promise<Array<{ store: Store; waypoint: Waypoint }>> {
    const resolved: Array<{ store: Store; waypoint: Waypoint }> = [];

    for (const { store, columnNumber } of entries) {
      let coordinate = store.coordinate ?? this.coordinateCache.get(store.id);
      if (!coordinate) {
        try {
          const geocoded = await this.geocoder.search(store.address);
          if (!geocoded) continue;
          coordinate = geocoded.coordinate;
          this.coordinateCache.set(store.id, coordinate);
        } catch {
          continue;
        }
      }
      resolved.push({
        store,
        waypoint: new Waypoint(
          store.id,
          `Loja ${columnNumber}: ${store.name}`,
          coordinate,
          store.getReceivingStartMinutes(),
          'stop',
          String(columnNumber),
          store.address
        ),
      });
    }

    return resolved;
  }

  private async resolveWaypointsForStores(
    stores: ReadonlyArray<Store>
  ): Promise<Array<{ store: Store; waypoint: Waypoint }>> {
    const resolved: Array<{ store: Store; waypoint: Waypoint }> = [];

    for (const store of stores) {
      let coordinate = store.coordinate ?? this.coordinateCache.get(store.id);
      if (!coordinate) {
        try {
          const geocoded = await this.geocoder.search(store.address);
          if (!geocoded) continue;
          coordinate = geocoded.coordinate;
          this.coordinateCache.set(store.id, coordinate);
        } catch {
          continue;
        }
      }
      resolved.push({
        store,
        waypoint: new Waypoint(
          store.id,
          store.name,
          coordinate,
          store.getReceivingStartMinutes()
        ),
      });
    }

    return resolved;
  }

  private getDriverForRow(row: DriverRouteAssignment): Driver | null {
    if (!row.driverId) return null;
    return this.drivers.find((driver) => driver.id === row.driverId) ?? null;
  }

  private getEffectiveOriginForRow(row: DriverRouteAssignment): OriginLocation | null {
    const driver = this.getDriverForRow(row);
    if (driver?.customOrigin) return driver.customOrigin;
    return this.resolveEndpointLocation(this.globalStartId, 'Início');
  }

  private resolveEndpointLocation(
    endpointId: string,
    fallbackPrefix: string
  ): OriginLocation | null {
    if (endpointId === 'none') return null;
    if (endpointId === 'headquarters') return this.settings.headquarters;

    const store = this.stores.find((s) => s.id === endpointId);
    if (!store) return null;
    return OriginLocation.create(
      `${fallbackPrefix}: ${store.name}`,
      store.address,
      store.coordinate
    );
  }

  private async resolveOriginWaypointForRow(
    row: DriverRouteAssignment
  ): Promise<Waypoint | null> {
    const origin = this.getEffectiveOriginForRow(row);
    if (!origin) return null;

    let coordinate = origin.coordinate;
    if (!coordinate && origin.address) {
      const geocoded = await this.geocoder.search(origin.address);
      coordinate = geocoded?.coordinate ?? null;
    }

    if (!coordinate) return null;
    return new Waypoint(
      'route-origin',
      `Saída: ${origin.label}`,
      coordinate,
      null,
      'origin',
      'S',
      origin.address
    );
  }

  private async resolveReturnWaypoint(): Promise<Waypoint | null> {
    const destination = this.resolveEndpointLocation(this.globalEndId, 'Retorno');
    if (!destination) return null;

    let coordinate = destination.coordinate;
    if (!coordinate && destination.address) {
      const geocoded = await this.geocoder.search(destination.address);
      coordinate = geocoded?.coordinate ?? null;
    }

    if (!coordinate) return null;
    return new Waypoint(
      'route-return',
      `Fim: ${destination.label}`,
      coordinate,
      null,
      'destination',
      'F',
      destination.address
    );
  }

  private persistAndEmit(): void {
    this.matrixRepository.saveAll(this.rows);
    this.emitMatrixState();
  }

  private markMatrixClean(): void {
    this.cleanMatrixSnapshot = this.buildMatrixContentSignature();
  }

  private hasUnsavedMatrixChanges(): boolean {
    return this.buildMatrixContentSignature() !== this.cleanMatrixSnapshot;
  }

  private buildMatrixContentSignature(): string {
    return this.rows
      .map((row) => {
        const entries = row
          .getFilledEntries()
          .map((entry) => `${entry.storeId}:${entry.weightKg ?? ''}`)
          .join(',');
        return `${row.driverId ?? ''}|${entries}`;
      })
      .join(';;');
  }

  private rankAvailableDriversForStores(
    storeIds: ReadonlyArray<string>,
    habitualMap: ReadonlyMap<string, { driverId: string; driverName: string }>,
    excludedDriverIds: ReadonlySet<string>
  ): Driver[] {
    const scoreByDriverId = new Map<string, number>();
    if (this.preferHabitualDriver) {
      for (const storeId of storeIds) {
        const habitual = habitualMap.get(storeId);
        if (habitual) {
          scoreByDriverId.set(
            habitual.driverId,
            (scoreByDriverId.get(habitual.driverId) ?? 0) + 1
          );
        }
      }
    }

    return this.drivers
      .filter((driver) => !excludedDriverIds.has(driver.id))
      .sort((a, b) => {
        const diff =
          (scoreByDriverId.get(b.id) ?? 0) - (scoreByDriverId.get(a.id) ?? 0);
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name, 'pt-BR');
      });
  }

  private waitNextPaintFrame(): Promise<void> {
    return new Promise((resolve) => {
      window.requestAnimationFrame(() => resolve());
    });
  }

  private emitMatrixState(): void {
    this.saveRowMetrics();
    this.saveRowTrials();
    this.eventBus.emit('matrix:changed', {
      rows: this.rows,
      activeRowId: this.activeRowId,
      columnCount: this.columnCount,
      optimizingRowIds: Array.from(this.optimizingRowIds),
      updatingMetricRowIds: Array.from(this.updatingMetricRowIds),
      rowMetrics: Object.fromEntries(this.rowMetrics.entries()),
      rowTrials: Object.fromEntries(this.rowTrials.entries()),
      globalStartId: this.globalStartId,
      globalEndId: this.globalEndId,
      redistributeAcrossDrivers: this.redistributeAcrossDrivers,
      optimizationPriority: this.optimizationPriority,
      thinkingEffort: this.thinkingEffort,
      respectReceivingHours: this.respectReceivingHours,
      keepSameRegion: this.keepSameRegion,
      balanceStoresAcrossDrivers: this.balanceStoresAcrossDrivers,
      preferHabitualDriver: this.preferHabitualDriver,
      learnFromHistory: this.learnFromHistory,
      isDirty: this.hasUnsavedMatrixChanges(),
    });
  }

  private emitItinerariesState(): void {
    this.eventBus.emit('itineraries:changed', {
      itineraries: this.itineraries,
    });
  }

  private emitMapVisibility(): void {
    const row = this.rows.find((item) => item.id === this.activeRowId);
    const driver = row ? this.getDriverForRow(row) : null;
    const origin = row ? this.getEffectiveOriginForRow(row) : this.settings.headquarters;
    const storeCount = row ? row.getFilledStoreIds().length : 0;

    const storeCountLabel = `${storeCount} ${storeCount === 1 ? 'loja' : 'lojas'}`;
    const title = driver
      ? `${driver.name} (${storeCountLabel})`
      : `Rota (${storeCountLabel})`;
    const subtitle = [
      driver ? `Capacidade ${driver.truckProfile.getCapacityKg()} kg` : '',
      origin ? `Saída: ${origin.label}` : '',
    ]
      .filter(Boolean)
      .join(' · ') || 'Dados gerais da rota';

    this.eventBus.emit('map:visibility-changed', {
      isOpen: this.isMapOpen,
      title,
      subtitle,
      showOptimizeAction: true,
    });
  }
}
