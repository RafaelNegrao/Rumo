import {
  IRoutingProvider,
  PairwiseMatrix,
  RouteAlert,
  RouteCalculationOptions,
  RoutingResult,
  TrafficLevel,
  TrafficSegment,
} from '../../domain/interfaces/IRoutingProvider';
import { Coordinate } from '../../domain/models/Coordinate';
import { TruckProfile } from '../../domain/models/TruckProfile';
import { Waypoint } from '../../domain/models/Waypoint';
import { OsmTrafficSignalsClient } from './OsmTrafficSignalsClient';

interface OsrmIntersection {
  location?: [number, number];
  bearings?: number[];
  classes?: string[];
}

interface OsrmStep {
  distance: number;
  duration: number;
  name?: string;
  maneuver?: {
    type?: string;
    modifier?: string;
  };
  intersections?: OsrmIntersection[];
}

interface OsrmLeg {
  duration: number;
  distance: number;
  steps?: OsrmStep[];
  annotation?: {
    speed?: number[];
  };
}

interface OsrmCandidateRoute {
  distance: number;
  duration: number;
  legs?: OsrmLeg[];
  geometry: {
    coordinates: Array<[number, number]>;
  };
}

interface OsrmRouteResponse {
  code: string;
  routes?: OsrmCandidateRoute[];
}

interface OsrmTableResponse {
  code: string;
  distances?: Array<Array<number | null>>;
  durations?: Array<Array<number | null>>;
}

interface UrbanFrictionStats {
  estimatedTrafficLights: number;
  trafficLightLocations: Coordinate[];
  heavyManeuvers: number;
  stopAndGoPenaltyMinutes: number;
}

const OSRM_BASE_URL = 'https://router.project-osrm.org/route/v1/driving';
const OSRM_TABLE_BASE_URL = 'https://router.project-osrm.org/table/v1/driving';
const OSRM_MAX_TABLE_WAYPOINTS = 85;
const OSRM_ROUTE_TIMEOUT_MS = 3800;
const OSRM_TABLE_TIMEOUT_MS = 4500;
const MAX_CONCURRENT_OSRM = 4;
const URBAN_ROAD_DETOUR_FACTOR = 1.28;
const FALLBACK_AVERAGE_SPEED_KMH = 45;

export class OsrmRoutingProvider implements IRoutingProvider {
  private readonly osmSignalsClient = new OsmTrafficSignalsClient();
  private readonly routeCache = new Map<string, RoutingResult>();
  private activeRequests = 0;
  private readonly waitQueue: Array<() => void> = [];
  private osrmCooldownUntil = 0;

  public async calculateRoute(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile,
    options?: RouteCalculationOptions
  ): Promise<RoutingResult> {
    if (waypoints.length < 2) {
      return {
        geometry: [],
        trafficSegments: [],
        trafficLightLocations: [],
        alerts: [],
        totalDistanceKm: 0,
        estimatedDurationMinutes: 0,
        estimatedTrafficLights: 0,
        heavyManeuvers: 0,
      };
    }

    if (Date.now() < this.osrmCooldownUntil) {
      return this.buildFallbackRoute(waypoints, truckProfile);
    }

    const cacheKey = `${waypoints.map((w) => `${w.coordinate.lat.toFixed(5)},${w.coordinate.lng.toFixed(5)}`).join('|')}::${truckProfile.weightTons.toFixed(2)}::${Boolean(options?.fetchExactTrafficLights)}`;
    const cached = this.routeCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    await this.acquireSlot();
    try {
      const result = await this.fetchOsrmRoute(waypoints, truckProfile, options);
      if (this.routeCache.size > 400) {
        this.routeCache.clear();
      }
      this.routeCache.set(cacheKey, result);
      return result;
    } catch {
      return this.buildFallbackRoute(waypoints, truckProfile);
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.activeRequests < MAX_CONCURRENT_OSRM) {
      this.activeRequests += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waitQueue.push(() => {
        this.activeRequests += 1;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    const next = this.waitQueue.shift();
    if (next) next();
  }

  public async calculatePairwiseMatrix(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile
  ): Promise<PairwiseMatrix> {
    const size = waypoints.length;
    if (size === 0) {
      return { size: 0, distancesKm: [], durationsMinutes: [] };
    }

    if (size <= OSRM_MAX_TABLE_WAYPOINTS && Date.now() >= this.osrmCooldownUntil) {
      await this.acquireSlot();
      try {
        return await this.fetchOsrmPairwiseMatrix(waypoints, truckProfile);
      } catch {
        // Fall back to road-adjusted geometric matrix below
      } finally {
        this.releaseSlot();
      }
    }

    return this.buildFallbackPairwiseMatrix(waypoints, truckProfile);
  }

  private async fetchOsrmPairwiseMatrix(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile
  ): Promise<PairwiseMatrix> {
    const coordsPath = waypoints
      .map((wp) => `${wp.coordinate.lng},${wp.coordinate.lat}`)
      .join(';');

    const url = `${OSRM_TABLE_BASE_URL}/${coordsPath}?annotations=distance,duration`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), OSRM_TABLE_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(url, { signal: controller.signal });
    } catch (err) {
      this.osrmCooldownUntil = Date.now() + 8000;
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        this.osrmCooldownUntil = Date.now() + 8000;
      }
      throw new Error(`OSRM Table API status ${response.status}`);
    }

    const data = (await response.json()) as OsrmTableResponse;
    if (data.code !== 'Ok' || !data.durations) {
      throw new Error('Invalid OSRM Table API response');
    }

    const size = waypoints.length;
    const durationMultiplier =
      truckProfile.getTruckDurationMultiplier() * this.getRushHourMultiplier();
    const fallback = this.buildFallbackPairwiseMatrix(waypoints, truckProfile);

    const distancesKm: number[][] = Array.from({ length: size }, () =>
      new Array<number>(size).fill(0)
    );
    const durationsMinutes: number[][] = Array.from({ length: size }, () =>
      new Array<number>(size).fill(0)
    );

    for (let i = 0; i < size; i += 1) {
      for (let j = 0; j < size; j += 1) {
        if (i === j) continue;

        const rawDistMeters = data.distances?.[i]?.[j] ?? null;
        const rawDurSeconds = data.durations[i]?.[j] ?? null;

        distancesKm[i][j] =
          rawDistMeters !== null && Number.isFinite(rawDistMeters)
            ? rawDistMeters / 1000
            : fallback.distancesKm[i][j];

        durationsMinutes[i][j] =
          rawDurSeconds !== null && Number.isFinite(rawDurSeconds)
            ? (rawDurSeconds / 60) * durationMultiplier
            : fallback.durationsMinutes[i][j];
      }
    }

    return { size, distancesKm, durationsMinutes };
  }

  private buildFallbackPairwiseMatrix(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile
  ): PairwiseMatrix {
    const size = waypoints.length;
    const durationMultiplier =
      truckProfile.getTruckDurationMultiplier() * this.getRushHourMultiplier();

    const distancesKm: number[][] = Array.from({ length: size }, () =>
      new Array<number>(size).fill(0)
    );
    const durationsMinutes: number[][] = Array.from({ length: size }, () =>
      new Array<number>(size).fill(0)
    );

    for (let i = 0; i < size; i += 1) {
      for (let j = 0; j < size; j += 1) {
        if (i === j) continue;
        const roadKm =
          waypoints[i].coordinate.distanceKmTo(waypoints[j].coordinate) *
          URBAN_ROAD_DETOUR_FACTOR;
        const baseMinutes = (roadKm / FALLBACK_AVERAGE_SPEED_KMH) * 60;
        distancesKm[i][j] = roadKm;
        durationsMinutes[i][j] = baseMinutes * durationMultiplier;
      }
    }

    return { size, distancesKm, durationsMinutes };
  }

  private async fetchOsrmRoute(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile,
    options?: RouteCalculationOptions
  ): Promise<RoutingResult> {
    const coordsPath = waypoints
      .map((wp) => `${wp.coordinate.lng},${wp.coordinate.lat}`)
      .join(';');

    const url = `${OSRM_BASE_URL}/${coordsPath}?overview=full&geometries=geojson&annotations=speed&steps=true&alternatives=true`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), OSRM_ROUTE_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(url, { signal: controller.signal });
    } catch (err) {
      this.osrmCooldownUntil = Date.now() + 6000;
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        this.osrmCooldownUntil = Date.now() + 6000;
      }
      throw new Error(`Routing API status ${response.status}`);
    }

    const data = (await response.json()) as OsrmRouteResponse;
    const candidates = data.routes ?? [];
    if (candidates.length === 0) {
      throw new Error('No route returned by OSRM');
    }

    const rushMultiplier = this.getRushHourMultiplier(options?.departureMinutes);
    const evaluated = candidates.map((route) => {
      const friction = this.analyzeUrbanFriction(route.legs ?? []);
      const totalDistanceKm = route.distance / 1000;
      const baseMinutes =
        (route.duration / 60) *
        truckProfile.getTruckDurationMultiplier() *
        rushMultiplier;
      const estimatedDurationMinutes =
        baseMinutes + friction.stopAndGoPenaltyMinutes;

      return { route, friction, totalDistanceKm, estimatedDurationMinutes };
    });

    // Pick route with lowest effective truck cost (time + stop-and-go friction)
    const best = evaluated.reduce((prev, curr) => {
      const prevScore =
        prev.estimatedDurationMinutes + prev.friction.estimatedTrafficLights * 0.3;
      const currScore =
        curr.estimatedDurationMinutes + curr.friction.estimatedTrafficLights * 0.3;
      return currScore < prevScore ? curr : prev;
    });

    const geometry = best.route.geometry.coordinates.map(
      ([lng, lat]) => new Coordinate(lat, lng)
    );

    const speedsMps = (best.route.legs ?? []).flatMap(
      (leg) => leg.annotation?.speed ?? []
    );
    const trafficSegments = this.buildTrafficSegments(
      geometry,
      speedsMps,
      rushMultiplier
    );
    let trafficLightLocations = best.friction.trafficLightLocations;
    let estimatedTrafficLights = best.friction.estimatedTrafficLights;

    if (options?.fetchExactTrafficLights) {
      const exactSignals = await this.osmSignalsClient.fetchAlongRoute(geometry);
      if (exactSignals !== null) {
        trafficLightLocations = exactSignals;
        estimatedTrafficLights = exactSignals.length;
      }
    }

    const alerts = this.detectRouteAlerts(
      waypoints,
      best.route.legs ?? [],
      trafficSegments,
      truckProfile,
      rushMultiplier,
      {
        ...best.friction,
        estimatedTrafficLights,
        trafficLightLocations,
      },
      options
    );

    return {
      geometry,
      trafficSegments,
      trafficLightLocations,
      alerts,
      totalDistanceKm: best.totalDistanceKm,
      estimatedDurationMinutes: best.estimatedDurationMinutes,
      estimatedTrafficLights,
      heavyManeuvers: best.friction.heavyManeuvers,
    };
  }

  private analyzeUrbanFriction(legs: ReadonlyArray<OsrmLeg>): UrbanFrictionStats {
    let signalScore = 0;
    let heavyManeuvers = 0;
    const candidateLocations: Coordinate[] = [];

    for (const leg of legs) {
      for (const step of leg.steps ?? []) {
        const stepSpeedKmh =
          step.duration > 0 ? (step.distance / step.duration) * 3.6 : 40;
        const isExpressway =
          stepSpeedKmh >= 62 ||
          (step.intersections ?? []).some((i) =>
            i.classes?.includes('motorway')
          );

        const mod = step.maneuver?.modifier ?? '';
        const type = step.maneuver?.type ?? '';

        if (
          type === 'roundabout' ||
          type === 'rotary' ||
          mod === 'uturn' ||
          mod.includes('sharp') ||
          (!isExpressway && mod === 'left')
        ) {
          heavyManeuvers += 1;
        }

        if (isExpressway) continue;

        if (type === 'turn' || type === 'end of road') {
          signalScore += 0.55;
        }

        for (const intersection of step.intersections ?? []) {
          const degree = intersection.bearings?.length ?? 0;
          const isSignalCandidate =
            degree >= 4 || (degree === 3 && stepSpeedKmh < 40);

          if (degree >= 4) {
            signalScore += 0.34;
          } else if (degree === 3 && stepSpeedKmh < 40) {
            signalScore += 0.14;
          }

          if (isSignalCandidate && intersection.location) {
            const coord = new Coordinate(
              intersection.location[1],
              intersection.location[0]
            );
            const tooClose = candidateLocations.some(
              (existing) => existing.distanceKmTo(coord) < 0.18
            );
            if (!tooClose) {
              candidateLocations.push(coord);
            }
          }
        }
      }
    }

    const estimatedTrafficLights = Math.max(0, Math.round(signalScore));
    const trafficLightLocations = candidateLocations.slice(
      0,
      Math.max(estimatedTrafficLights, 1)
    );
    const stopAndGoPenaltyMinutes =
      estimatedTrafficLights * 0.42 + heavyManeuvers * 0.25;

    return {
      estimatedTrafficLights,
      trafficLightLocations,
      heavyManeuvers,
      stopAndGoPenaltyMinutes,
    };
  }

  private buildTrafficSegments(
    geometry: ReadonlyArray<Coordinate>,
    speedsMps: ReadonlyArray<number>,
    rushMultiplier: number
  ): TrafficSegment[] {
    if (geometry.length < 2) return [];

    const segments: TrafficSegment[] = [];
    let currentLevel: TrafficLevel | null = null;
    let currentCoords: Coordinate[] = [];

    for (let i = 0; i < geometry.length - 1; i++) {
      const speedIdx = Math.min(
        speedsMps.length - 1,
        Math.floor((i / Math.max(1, geometry.length - 1)) * speedsMps.length)
      );
      const rawSpeedKmh =
        speedsMps.length > 0 ? (speedsMps[speedIdx] ?? 12) * 3.6 : 45;
      const effectiveSpeedKmh = rawSpeedKmh / rushMultiplier;

      const level: TrafficLevel =
        effectiveSpeedKmh < 24
          ? 'heavy'
          : effectiveSpeedKmh < 42
            ? 'moderate'
            : 'free';

      if (level !== currentLevel) {
        if (currentLevel && currentCoords.length >= 2) {
          segments.push({ coordinates: currentCoords, level: currentLevel });
        }
        currentLevel = level;
        currentCoords = [geometry[i], geometry[i + 1]];
      } else {
        currentCoords.push(geometry[i + 1]);
      }
    }

    if (currentLevel && currentCoords.length >= 2) {
      segments.push({ coordinates: currentCoords, level: currentLevel });
    }

    return segments;
  }

  private detectRouteAlerts(
    waypoints: ReadonlyArray<Waypoint>,
    legs: ReadonlyArray<OsrmLeg>,
    trafficSegments: ReadonlyArray<TrafficSegment>,
    truckProfile: TruckProfile,
    rushMultiplier: number,
    friction: UrbanFrictionStats,
    options?: RouteCalculationOptions
  ): RouteAlert[] {
    const alerts: RouteAlert[] = [];

    const heavySegments = trafficSegments.filter((s) => s.level === 'heavy');
    if (heavySegments.length > 0) {
      const worstSegment = heavySegments.reduce((a, b) =>
        b.coordinates.length > a.coordinates.length ? b : a
      );
      const midPoint =
        worstSegment.coordinates[Math.floor(worstSegment.coordinates.length / 2)];
      alerts.push({
        severity: 'danger',
        title:
          rushMultiplier > 1.1
            ? `Trânsito intenso (${heavySegments.length} ${heavySegments.length === 1 ? 'trecho lento' : 'trechos lentos'} no pico)`
            : `Lentidão detectada em ${heavySegments.length} ${heavySegments.length === 1 ? 'trecho urbano' : 'trechos urbanos'}`,
        coordinate: midPoint,
      });
    }

    if (friction.estimatedTrafficLights >= 15) {
      alerts.push({
        severity: 'warning',
        title: `Alto para-e-anda: ~${friction.estimatedTrafficLights} faróis e ${friction.heavyManeuvers} conversões`,
      });
    }

    const now = new Date();
    let elapsedMinutes =
      typeof options?.departureMinutes === 'number' &&
      Number.isFinite(options.departureMinutes)
        ? options.departureMinutes
        : now.getHours() * 60 + now.getMinutes();
    const unloadingMinutes = Math.max(0, options?.unloadingMinutesPerStore ?? 0);
    const factor = truckProfile.getTruckDurationMultiplier() * rushMultiplier;

    for (let i = 0; i < legs.length; i++) {
      elapsedMinutes += (legs[i].duration / 60) * factor;
      const target = waypoints[i + 1];
      if (!target) continue;

      if (target.receivingStartMinutes !== null) {
        if (elapsedMinutes < target.receivingStartMinutes - 5) {
          const waitMin = Math.round(target.receivingStartMinutes - elapsedMinutes);
          alerts.push({
            severity: 'warning',
            title: `${target.label}: chegada ~${waitMin} min antes da abertura`,
            coordinate: target.coordinate,
          });
          elapsedMinutes = target.receivingStartMinutes;
        } else if (elapsedMinutes < target.receivingStartMinutes) {
          elapsedMinutes = target.receivingStartMinutes;
        }
      }

      if (target.role === 'stop') {
        elapsedMinutes += unloadingMinutes;
      }
    }

    if (truckProfile.weightTons >= 15 && heavySegments.length > 0) {
      alerts.push({
        severity: 'info',
        title: `Atenção a restrição de caminhões (${truckProfile.weightTons}t) em vias locais`,
      });
    }

    return alerts;
  }

  private getRushHourMultiplier(departureMinutes?: number): number {
    const hour =
      typeof departureMinutes === 'number' && Number.isFinite(departureMinutes)
        ? Math.floor((((Math.round(departureMinutes) % 1440) + 1440) % 1440) / 60)
        : new Date().getHours();
    if ((hour >= 7 && hour <= 9) || (hour >= 17 && hour <= 19)) {
      return 1.28;
    }
    if (hour >= 12 && hour <= 13) {
      return 1.12;
    }
    return 1.0;
  }

  private buildFallbackRoute(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile
  ): RoutingResult {
    const geometry = waypoints.map((wp) => wp.coordinate);
    let totalDistanceKm = 0;

    for (let i = 0; i < waypoints.length - 1; i++) {
      totalDistanceKm += waypoints[i].coordinate.distanceKmTo(
        waypoints[i + 1].coordinate
      );
    }

    const estimatedTrafficLights = Math.round(totalDistanceKm * 1.1);
    const heavyManeuvers = Math.max(0, waypoints.length - 1);
    const baseMinutes = (totalDistanceKm / FALLBACK_AVERAGE_SPEED_KMH) * 60;
    const estimatedDurationMinutes =
      baseMinutes * truckProfile.getTruckDurationMultiplier() +
      estimatedTrafficLights * 0.42;

    return {
      geometry,
      trafficSegments: [{ coordinates: geometry, level: 'free' }],
      trafficLightLocations: [],
      alerts: [
        {
          severity: 'warning',
          title: 'Modo offline: trajeto aproximado sem dados ao vivo',
        },
      ],
      totalDistanceKm,
      estimatedDurationMinutes,
      estimatedTrafficLights,
      heavyManeuvers,
    };
  }
}
