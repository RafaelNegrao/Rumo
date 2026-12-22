import {
  AppEvents,
  RouteTrialEntry,
  RowRouteMetrics,
  StopScheduleItem,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import {
  FleetDeliveryItemInput,
  FleetDriverInput,
  IFleetOptimizer,
} from '../domain/interfaces/IFleetOptimizer';
import { IGeocoder } from '../domain/interfaces/IGeocoder';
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
} from '../infrastructure/seed/RandomWeightsTestHelper';

const INITIAL_COLUMNS = 6;
const INITIAL_ROWS = 4;
const ENDPOINTS_STORAGE_KEY = 'rumo:matrix-endpoints';
const OPTIMIZE_MODE_STORAGE_KEY = 'rumo:optimize-redistribute';
const ROW_METRICS_STORAGE_KEY = 'rumo:row-metrics';

export class RouteMatrixController {
  private rows: DriverRouteAssignment[];
  private itineraries: DailyItinerary[];
  private activeRowId: string | null = null;
  private isMapOpen = false;
  private columnCount = INITIAL_COLUMNS;
  private globalStartId = 'headquarters';
  private globalEndId = 'headquarters';
  private redistributeAcrossDrivers = false;
  private drivers: ReadonlyArray<Driver> = [];
  private stores: ReadonlyArray<Store> = [];
  private settings: AppSettings = AppSettings.createDefault();
  private readonly optimizingRowIds = new Set<string>();
  private readonly updatingMetricRowIds = new Set<string>();
  private readonly rowMetrics = new Map<string, RowRouteMetrics>();
  private readonly rowTrials = new Map<string, RouteTrialEntry[]>();
  private readonly coordinateCache = new Map<string, Coordinate>();

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly matrixRepository: IRepository<DriverRouteAssignment>,
    private readonly itineraryRepository: IRepository<DailyItinerary>,
    private readonly optimizer: IRouteOptimizer,
    private readonly fleetOptimizer: IFleetOptimizer,
    private readonly routingProvider: IRoutingProvider,
    private readonly geocoder: IGeocoder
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
    this.redistributeAcrossDrivers =
      localStorage.getItem(OPTIMIZE_MODE_STORAGE_KEY) === 'true';
    this.registerEventListeners();
  }

  private loadSavedRowMetrics(): void {
    try {
      const raw = localStorage.getItem(ROW_METRICS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, RowRouteMetrics>;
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
      localStorage.setItem(ROW_METRICS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  private async ensureMissingRowMetricsComputed(): Promise<void> {
    if (this.stores.length === 0) return;

    const missingRows = this.rows.filter(
      (row) =>
        row.getFilledStoreIds().length > 0 &&
        !this.rowMetrics.has(row.id) &&
        !this.updatingMetricRowIds.has(row.id)
    );
    if (missingRows.length === 0) return;

    await Promise.all(
      missingRows.map((row) => this.refreshRowMetricsSilently(row.id))
    );
  }

  private loadSavedEndpoints(): void {
    try {
      const raw = localStorage.getItem(ENDPOINTS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { startId?: string; endId?: string };
      if (parsed.startId) this.globalStartId = parsed.startId;
      if (parsed.endId) this.globalEndId = parsed.endId;
    } catch {
      // Keep defaults
    }
  }

  public initialize(): void {
    this.emitMatrixState();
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
      this.stores = stores;
      this.emitMatrixState();
      void this.ensureMissingRowMetricsComputed();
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
      }
    );

    this.eventBus.on('matrix:store-inspected', ({ rowId, storeIndex }) => {
      void this.inspectStoreInMap(rowId, storeIndex);
    });

    this.eventBus.on('matrix:randomize-weights-requested', () => {
      this.rows = assignRandomStoreWeights(this.rows, 10, 700);
      this.persistAndEmit();
    });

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
        localStorage.setItem(
          OPTIMIZE_MODE_STORAGE_KEY,
          String(redistributeAcrossDrivers)
        );
        this.emitMatrixState();
      }
    );

    this.eventBus.on('matrix:endpoints-changed', ({ startId, endId }) => {
      this.globalStartId = startId;
      this.globalEndId = endId;
      localStorage.setItem(
        ENDPOINTS_STORAGE_KEY,
        JSON.stringify({ startId, endId })
      );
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

    this.eventBus.on('itinerary:save-requested', ({ date, overwrite }) => {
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
    const eta =
      metrics?.stopSchedule.find((s) => s.order === order)?.eta ?? null;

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
        lat: coord?.lat ?? 0,
        lng: coord?.lng ?? 0,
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

    this.rows = itinerary.routes.map((route) => {
      const assignment = DriverRouteAssignment.createEmpty(
        this.columnCount,
        route.driverId
      ).withOrderedStores(route.storeIds, this.columnCount);

      if (route.totalDistanceKm > 0) {
        this.rowMetrics.set(assignment.id, {
          totalDistanceKm: route.totalDistanceKm,
          estimatedDurationMinutes: route.estimatedDurationMinutes,
          estimatedDieselCost: route.estimatedDieselCost,
          estimatedTrafficLights: Math.round(route.totalDistanceKm * 1.1),
          stopCount: route.storeIds.length,
          departureTime: this.formatMinutesAsClock(this.getCurrentMinutes()),
          estimatedFinishTime: this.formatMinutesAsClock(
            this.getCurrentMinutes() + route.estimatedDurationMinutes
          ),
          stopSchedule: [],
        });
      }
      return assignment;
    });

    this.activeRowId = null;
    this.isMapOpen = false;
    this.persistAndEmit();
    this.emitMapVisibility();
    this.eventBus.emit('itinerary:loaded', {
      itineraryId: itinerary.id,
      date: itinerary.date,
    });
    this.eventBus.emit('nav:tab-changed', { tab: 'routes' });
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

    await Promise.all(
      candidateRows.map((row) => this.optimizeRowAsync(row.id))
    );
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

    for (const row of candidateRows) {
      const existing =
        this.rowMetrics.get(row.id) ?? (await this.computeMetricsForRow(row));
      if (existing) baselines.set(row.id, existing);
    }

    rowIds.forEach((id) => {
      this.rowTrials.set(id, []);
      this.optimizingRowIds.add(id);
    });
    this.emitMatrixState();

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

      const fleetDrivers: FleetDriverInput[] = [];
      for (const row of candidateRows) {
        const driver = this.getDriverForRow(row);
        const originWp = await this.resolveOriginWaypointForRow(row);
        const rowItemIds = allEntries
          .filter((e) => e.rowId === row.id && itemById.has(e.itemId))
          .map((e) => e.itemId);

        fleetDrivers.push({
          rowId: row.id,
          truckWeightTons:
            driver?.truckProfile.weightTons ?? TruckProfile.createDefault().weightTons,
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

      const result = await this.fleetOptimizer.optimizeFleet(
        fleetDrivers,
        fleetItems
      );

      const assignmentMap = new Map(
        result.assignments.map((a) => [a.rowId, a.itemIds])
      );

      const maxAssigned = Math.max(
        this.columnCount,
        ...result.assignments.map((a) => a.itemIds.length + 1)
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
      await Promise.all(
        assignedRows.map(async (row) => {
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
        })
      );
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
    const trials: RouteTrialEntry[] = [];
    const seenKeys = new Set<string>();

    const recordCandidate = async (
      label: string,
      entries: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
    ): Promise<void> => {
      const key = entries.map((e) => e.store.id).join('|');
      if (seenKeys.has(key)) return;
      seenKeys.add(key);

      const candidateWaypoints = [
        ...(originWaypoint ? [originWaypoint] : []),
        ...entries.map((e) => e.waypoint),
        ...(returnWaypoint ? [returnWaypoint] : []),
      ];

      if (candidateWaypoints.length < 2) return;

      const routing = await this.routingProvider.calculateRoute(
        candidateWaypoints,
        truckProfile
      );
      const startMin = this.getCurrentMinutes();
      const unloadingMinutes =
        entries.length * this.settings.unloadingMinutesPerStore;
      const totalDurationWithUnloading =
        routing.estimatedDurationMinutes + unloadingMinutes;

      trials.push({
        id: crypto.randomUUID(),
        label,
        storeIds: entries.map((e) => e.store.id),
        storeNames: entries.map((e) => e.store.name),
        totalDistanceKm: routing.totalDistanceKm,
        estimatedDurationMinutes: totalDurationWithUnloading,
        estimatedDieselCost: this.settings.estimateDieselCost(
          routing.totalDistanceKm,
          routing.estimatedTrafficLights,
          routing.heavyManeuvers
        ),
        estimatedTrafficLights: routing.estimatedTrafficLights,
        estimatedFinishTime: this.formatMinutesAsClock(
          startMin + totalDurationWithUnloading
        ),
        isBest: false,
        isChosen: false,
      });
    };

      await recordCandidate('IA Frota', resolved);

    if (resolved.length >= 2) {
      const nearestEntries = this.buildNearestOrderEntries(
        originWaypoint,
        resolved
      );
      await recordCandidate('Proximidade', nearestEntries);

      const twoOptEntries = this.buildTwoOptRoundTripEntries(
        originWaypoint,
        returnWaypoint,
        nearestEntries
      );
      await recordCandidate('Circuito direto', twoOptEntries);

      if (resolved.some((e) => e.store.getReceivingStartMinutes() !== null)) {
        const byOpening = [...resolved].sort((a, b) => {
          const timeA = a.store.getReceivingStartMinutes() ?? 9999;
          const timeB = b.store.getReceivingStartMinutes() ?? 9999;
          return timeA - timeB;
        });
        await recordCandidate('Horário abertura', byOpening);
      }

      await recordCandidate('Invertida', [...resolved].reverse());

      // Also run dedicated single-driver AI route optimization (preserving duplicate stores via indexed IDs)
      const indexedResolved = resolved.map((entry, idx) => ({
        keyId: `${entry.store.id}::${idx}`,
        entry,
        waypoint: new Waypoint(
          `${entry.store.id}::${idx}`,
          entry.store.name,
          entry.waypoint.coordinate,
          entry.store.getReceivingStartMinutes(),
          'stop',
          undefined,
          entry.store.address
        ),
      }));

      const singleAiInput = originWaypoint
        ? [originWaypoint, ...indexedResolved.map((item) => item.waypoint)]
        : indexedResolved.map((item) => item.waypoint);

      const singleAiResult = await this.optimizer.optimize(singleAiInput, {
        truckWeightTons: driver?.truckProfile.weightTons,
        hasFixedOrigin: Boolean(originWaypoint),
      });

      const orderedSingleWps = originWaypoint
        ? singleAiResult.orderedWaypoints.slice(1)
        : singleAiResult.orderedWaypoints;

      const byKeyId = new Map(indexedResolved.map((item) => [item.keyId, item.entry]));
      const aiSingleEntries = orderedSingleWps
        .map((wp) => byKeyId.get(wp.id))
        .filter((e): e is { store: Store; waypoint: Waypoint } => Boolean(e));

      if (aiSingleEntries.length === resolved.length) {
        await recordCandidate('IA Motorista', aiSingleEntries);
      }
    }

    if (trials.length === 0) {
      const metrics = await this.computeMetricsForRow(row, baselineMetric);
      if (metrics) this.rowMetrics.set(rowId, metrics);
      else this.rowMetrics.delete(rowId);
      return;
    }

    const markedTrials = this.markBestFleetTrial(trials);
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
      const stores = this.getStoresForRow(row);
      const origin = this.getEffectiveOriginForRow(row);

      let metrics = this.rowMetrics.get(row.id);
      if (!metrics && stores.length > 0) {
        metrics = await this.computeMetricsForRow(row);
        if (metrics) this.rowMetrics.set(row.id, metrics);
      }

      savedRoutes.push({
        driverId: driver?.id ?? null,
        driverName: driver?.name ?? '',
        originLabel: origin?.label ?? null,
        storeIds: stores.map((s) => s.id),
        storeNames: stores.map((s) => s.name),
        totalDistanceKm: metrics?.totalDistanceKm ?? 0,
        estimatedDurationMinutes: metrics?.estimatedDurationMinutes ?? 0,
        estimatedDieselCost: metrics?.estimatedDieselCost ?? 0,
      });
    }

    const itinerary = DailyItinerary.create(date, savedRoutes);
    const remaining = this.itineraries.filter((item) => item.date !== date);
    this.itineraries = [itinerary, ...remaining];
    this.itineraryRepository.saveAll(this.itineraries);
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
    const routing = await this.routingProvider.calculateRoute(waypoints, truckProfile);

    return this.buildRowMetrics(
      waypoints,
      routing.totalDistanceKm,
      routing.estimatedDurationMinutes,
      routing.estimatedTrafficLights,
      routing.heavyManeuvers,
      indexedStores.length,
      baseline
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

  private async optimizeRowAsync(rowId: string): Promise<void> {
    if (this.optimizingRowIds.has(rowId)) return;

    const row = this.rows.find((item) => item.id === rowId);
    if (!row) return;

    const stores = this.getStoresForRow(row);
    const originWaypoint = await this.resolveOriginWaypointForRow(row);
    const returnWaypoint = await this.resolveReturnWaypoint();
    const totalStops = (originWaypoint ? 1 : 0) + stores.length;

    if (totalStops < 3) {
      if (this.activeRowId === rowId) {
        this.eventBus.emit('app:error', {
          message: 'Adicione pelo menos 2 lojas para a IA otimizar.',
        });
      }
      return;
    }

    const baseline =
      this.rowMetrics.get(rowId) ?? (await this.computeMetricsForRow(row));

    this.rowTrials.set(rowId, []);
    this.optimizingRowIds.add(rowId);
    this.emitMatrixState();

    if (this.activeRowId === rowId) {
      this.eventBus.emit('route:calculating', {
        message: 'IA testando alternativas de rota...',
      });
    }

    try {
      const resolved = await this.resolveWaypointsForStores(stores);
      const driver = this.getDriverForRow(row);
      const truckProfile = driver?.truckProfile ?? TruckProfile.createDefault();
      const trials: RouteTrialEntry[] = [];
      const seenKeys = new Set<string>();

      const recordTrial = async (
        label: string,
        candidateEntries: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
      ): Promise<void> => {
        const key = candidateEntries.map((e) => e.store.id).join('|');
        if (seenKeys.has(key) || candidateEntries.length === 0) return;
        seenKeys.add(key);

        const waypoints = [
          ...(originWaypoint ? [originWaypoint] : []),
          ...candidateEntries.map((e) => e.waypoint),
          ...(returnWaypoint ? [returnWaypoint] : []),
        ];

        const routing = await this.routingProvider.calculateRoute(
          waypoints,
          truckProfile
        );
        const startMin = this.getCurrentMinutes();
        const totalDurationWithUnloading =
          routing.estimatedDurationMinutes +
          candidateEntries.length * this.settings.unloadingMinutesPerStore;

        trials.push({
          id: crypto.randomUUID(),
          label,
          storeIds: candidateEntries.map((e) => e.store.id),
          storeNames: candidateEntries.map((e) => e.store.name),
          totalDistanceKm: routing.totalDistanceKm,
          estimatedDurationMinutes: totalDurationWithUnloading,
          estimatedDieselCost: this.settings.estimateDieselCost(
            routing.totalDistanceKm,
            routing.estimatedTrafficLights,
            routing.heavyManeuvers
          ),
          estimatedTrafficLights: routing.estimatedTrafficLights,
          estimatedFinishTime: this.formatMinutesAsClock(
            startMin + totalDurationWithUnloading
          ),
          isBest: false,
          isChosen: false,
        });

        this.rowTrials.set(rowId, this.markBestTrial(trials));
      };

      // 1. Original sequence
      await recordTrial('Original', resolved);

      // 2. Nearest-neighbor geographic alternative
      const nearestEntries = this.buildNearestOrderEntries(originWaypoint, resolved);
      await recordTrial('Proximidade', nearestEntries);

      // 3. Earliest opening time alternative (when stores have receiving times)
      if (resolved.some((e) => e.store.getReceivingStartMinutes() !== null)) {
        const byOpening = [...resolved].sort((a, b) => {
          const timeA = a.store.getReceivingStartMinutes() ?? 9999;
          const timeB = b.store.getReceivingStartMinutes() ?? 9999;
          return timeA - timeB;
        });
        await recordTrial('Horário abertura', byOpening);
      }

      // 4. Reverse alternative
      await recordTrial('Invertida', [...resolved].reverse());

      // 5. Gemini AI recommendation
      const inputWaypoints = originWaypoint
        ? [originWaypoint, ...resolved.map((entry) => entry.waypoint)]
        : resolved.map((entry) => entry.waypoint);

      const result = await this.optimizer.optimize(inputWaypoints, {
        truckWeightTons: driver?.truckProfile.weightTons,
        hasFixedOrigin: Boolean(originWaypoint),
      });

      const optimizedStoreWaypoints = originWaypoint
        ? result.orderedWaypoints.slice(1)
        : result.orderedWaypoints;

      const aiEntries = optimizedStoreWaypoints
        .map((wp) => resolved.find((entry) => entry.waypoint.id === wp.id))
        .filter((entry): entry is { store: Store; waypoint: Waypoint } => Boolean(entry));

      await recordTrial('IA Gemini', aiEntries);

      const markedTrials = this.markBestTrial(trials);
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

      if (this.activeRowId === rowId && this.isMapOpen) {
        await this.syncRowToMap(rowId, result.distanceSavedKm);
      }
    } catch {
      if (this.activeRowId === rowId) {
        this.eventBus.emit('app:error', {
          message: 'Erro ao otimizar rota com IA. Tente novamente.',
        });
      }
    } finally {
      this.optimizingRowIds.delete(rowId);
      this.emitMatrixState();
    }
  }

  private markBestFleetTrial(
    trials: ReadonlyArray<RouteTrialEntry>
  ): RouteTrialEntry[] {
    if (trials.length === 0) return [];

    // Diesel cost already prices in distance + traffic lights + heavy maneuvers;
    // add a balanced time weight (R$ 0.12/min = R$ 7.20/h) so shorter/cheaper routes win clearly,
    // while genuine time/traffic-light savings break close distance ties.
    const fleetScoreOf = (t: RouteTrialEntry): number =>
      t.estimatedDieselCost + t.estimatedDurationMinutes * 0.12;

    const best = trials.reduce((min, cur) =>
      fleetScoreOf(cur) < fleetScoreOf(min) ? cur : min
    );

    const others = trials.filter((t) => t.id !== best.id);
    const reason = this.buildBestFleetReason(best, others);

    return trials.map((t) => ({
      ...t,
      isBest: t.id === best.id,
      bestReason: t.id === best.id ? reason : undefined,
    }));
  }

  private buildBestFleetReason(
    best: RouteTrialEntry,
    others: ReadonlyArray<RouteTrialEntry>
  ): string | undefined {
    if (others.length === 0) return undefined;

    const runnerUp = others.reduce((min, cur) =>
      cur.estimatedDieselCost + cur.estimatedDurationMinutes * 0.12 <
      min.estimatedDieselCost + min.estimatedDurationMinutes * 0.12
        ? cur
        : min
    );

    const minKm = Math.min(best.totalDistanceKm, ...others.map((o) => o.totalDistanceKm));
    const minDiesel = Math.min(
      best.estimatedDieselCost,
      ...others.map((o) => o.estimatedDieselCost)
    );
    const minTime = Math.min(
      best.estimatedDurationMinutes,
      ...others.map((o) => o.estimatedDurationMinutes)
    );

    const savedKm = runnerUp.totalDistanceKm - best.totalDistanceKm;
    const savedDiesel = runnerUp.estimatedDieselCost - best.estimatedDieselCost;
    const savedMin = Math.round(
      runnerUp.estimatedDurationMinutes - best.estimatedDurationMinutes
    );
    const savedLights =
      runnerUp.estimatedTrafficLights - best.estimatedTrafficLights;

    const parts: string[] = [];
    if (savedKm >= 0.2) parts.push(`-${savedKm.toFixed(1)} km`);
    if (savedDiesel >= 0.5) {
      parts.push(`-R$ ${savedDiesel.toFixed(2).replace('.', ',')}`);
    }
    if (savedMin >= 2) parts.push(`-${savedMin} min`);
    if (savedLights >= 3) parts.push(`-${savedLights} faróis`);

    let headline = 'Melhor equilíbrio geral';
    if (best.totalDistanceKm <= minKm + 0.05 && best.estimatedDieselCost <= minDiesel + 0.05) {
      headline =
        best.estimatedDurationMinutes <= minTime + 1
          ? 'Menor km, diesel e tempo'
          : 'Menor km e diesel';
    } else if (best.estimatedDieselCost <= minDiesel + 0.05) {
      headline = 'Menor custo de diesel';
    } else if (best.estimatedDurationMinutes <= minTime + 1) {
      headline = 'Mais rápida e menos trânsito';
    }

    return parts.length > 0 ? `${headline} (${parts.join(' · ')})` : headline;
  }

  private buildTwoOptRoundTripEntries(
    originWaypoint: Waypoint | null,
    returnWaypoint: Waypoint | null,
    initial: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
  ): Array<{ store: Store; waypoint: Waypoint }> {
    if (initial.length < 3) return [...initial];

    const routeCost = (
      seq: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
    ): number => {
      let total = 0;
      let prev = originWaypoint?.coordinate ?? seq[0].waypoint.coordinate;
      for (const item of seq) {
        total += prev.distanceKmTo(item.waypoint.coordinate);
        prev = item.waypoint.coordinate;
      }
      if (returnWaypoint) {
        total += prev.distanceKmTo(returnWaypoint.coordinate);
      }
      return total;
    };

    let best = [...initial];
    let bestCost = routeCost(best);
    let improved = true;

    while (improved) {
      improved = false;
      for (let i = 0; i < best.length - 1; i++) {
        for (let j = i + 1; j < best.length; j++) {
          const candidate = [
            ...best.slice(0, i),
            ...best.slice(i, j + 1).reverse(),
            ...best.slice(j + 1),
          ];
          const cost = routeCost(candidate);
          if (cost + 0.01 < bestCost) {
            best = candidate;
            bestCost = cost;
            improved = true;
          }
        }
      }
    }

    return best;
  }

  private markBestTrial(trials: ReadonlyArray<RouteTrialEntry>): RouteTrialEntry[] {
    if (trials.length === 0) return [];
    const scoreOf = (t: RouteTrialEntry): number =>
      t.estimatedDieselCost + t.estimatedDurationMinutes * 0.45 + t.estimatedTrafficLights * 0.25;

    const best = trials.reduce((min, cur) =>
      scoreOf(cur) < scoreOf(min) ? cur : min
    );
    return trials.map((t) => ({ ...t, isBest: t.id === best.id }));
  }

  private buildNearestOrderEntries(
    originWaypoint: Waypoint | null,
    entries: ReadonlyArray<{ store: Store; waypoint: Waypoint }>
  ): Array<{ store: Store; waypoint: Waypoint }> {
    const remaining = [...entries];
    const ordered: Array<{ store: Store; waypoint: Waypoint }> = [];
    let currentCoord = originWaypoint?.coordinate ?? remaining[0]?.waypoint.coordinate;

    while (remaining.length > 0 && currentCoord) {
      let bestIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      remaining.forEach((entry, idx) => {
        const dist = currentCoord!.distanceKmTo(entry.waypoint.coordinate);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      const [picked] = remaining.splice(bestIdx, 1);
      ordered.push(picked);
      currentCoord = picked.waypoint.coordinate;
    }

    return ordered;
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
      const routing = await this.routingProvider.calculateRoute(waypoints, truckProfile);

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
        Boolean(existingMetric?.previousDistanceKm !== undefined)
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
    keepBaseline = true
  ): RowRouteMetrics {
    const startMinutes = this.getCurrentMinutes();
    const totalUnloadingMinutes =
      stopCount * this.settings.unloadingMinutesPerStore;
    const totalDurationMinutes = drivingDurationMinutes + totalUnloadingMinutes;
    const stopSchedule = this.buildStopSchedule(
      waypoints,
      drivingDurationMinutes,
      startMinutes
    );

    const lastArrival =
      stopSchedule.length > 0
        ? startMinutes + totalDurationMinutes
        : startMinutes;

    return {
      totalDistanceKm,
      estimatedDurationMinutes: totalDurationMinutes,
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
      stopSchedule,
    };
  }

  private buildStopSchedule(
    waypoints: ReadonlyArray<Waypoint>,
    drivingDurationMinutes: number,
    startMinutes: number
  ): StopScheduleItem[] {
    if (waypoints.length < 2) return [];

    const segmentDistances: number[] = [];
    let totalStraight = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      const dist = waypoints[i].coordinate.distanceKmTo(waypoints[i + 1].coordinate);
      segmentDistances.push(dist);
      totalStraight += dist;
    }

    let elapsed = startMinutes;
    const schedule: StopScheduleItem[] = [];

    for (let i = 1; i < waypoints.length; i++) {
      const wp = waypoints[i];
      const legShare =
        totalStraight > 0
          ? segmentDistances[i - 1] / totalStraight
          : 1 / (waypoints.length - 1);
      elapsed += drivingDurationMinutes * legShare;

      if (wp.role !== 'stop') continue;

      const opensAt = wp.formatReceivingTime();
      const waitMinutes =
        wp.receivingStartMinutes !== null && elapsed < wp.receivingStartMinutes
          ? Math.round(wp.receivingStartMinutes - elapsed)
          : 0;

      schedule.push({
        order: Number(wp.markerText) || schedule.length + 1,
        name: wp.label.replace(/^Loja \d+:\s*/, ''),
        eta: this.formatMinutesAsClock(elapsed),
        opensAt,
        waitMinutes,
      });

      elapsed += this.settings.unloadingMinutesPerStore;
    }

    return schedule;
  }

  private getCurrentMinutes(): number {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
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
        const geocoded = await this.geocoder.search(store.address);
        if (!geocoded) continue;
        coordinate = geocoded.coordinate;
        this.coordinateCache.set(store.id, coordinate);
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
        const geocoded = await this.geocoder.search(store.address);
        if (!geocoded) continue;
        coordinate = geocoded.coordinate;
        this.coordinateCache.set(store.id, coordinate);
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

  private emitMatrixState(): void {
    this.saveRowMetrics();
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

    const title = `Rota (${storeCount} ${storeCount === 1 ? 'loja' : 'lojas'})`;
    const subtitle = [
      driver ? `Capacidade ${driver.truckProfile.weightTons}t` : '',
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
