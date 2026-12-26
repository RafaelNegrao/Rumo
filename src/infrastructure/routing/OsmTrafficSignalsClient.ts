import { Coordinate } from '../../domain/models/Coordinate';

interface OverpassElement {
  type?: string;
  lat?: number;
  lon?: number;
}

interface OverpassResponse {
  elements?: OverpassElement[];
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const REQUEST_TIMEOUT_MS = 3500;
const ROUTE_MATCH_TOLERANCE_KM = 0.028; // 28 meters from actual road polyline
const SIGNAL_CLUSTER_RADIUS_KM = 0.045; // Merge opposite corners of same intersection
const MAX_BBOX_SPAN_DEG = 0.85;

export class OsmTrafficSignalsClient {
  private readonly cache = new Map<string, Coordinate[]>();

  public async fetchAlongRoute(
    geometry: ReadonlyArray<Coordinate>
  ): Promise<Coordinate[] | null> {
    if (geometry.length < 2) return [];

    const bbox = this.computeBoundingBox(geometry);
    const latSpan = bbox.maxLat - bbox.minLat;
    const lngSpan = bbox.maxLng - bbox.minLng;

    const cacheKey = `${bbox.minLat.toFixed(3)},${bbox.minLng.toFixed(3)},${bbox.maxLat.toFixed(3)},${bbox.maxLng.toFixed(3)}:${geometry.length}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const query =
      latSpan <= MAX_BBOX_SPAN_DEG && lngSpan <= MAX_BBOX_SPAN_DEG
        ? `[out:json][timeout:4];node["highway"="traffic_signals"](${bbox.minLat.toFixed(5)},${bbox.minLng.toFixed(5)},${bbox.maxLat.toFixed(5)},${bbox.maxLng.toFixed(5)});out body;`
        : this.buildSampledAroundQuery(geometry);

    if (!query) return null;

    const rawNodes = await this.queryOverpass(query);
    if (!rawNodes) return null;

    const sampledRoute = this.densifyOrSampleRoute(geometry);
    const onRoute: Coordinate[] = [];

    for (const node of rawNodes) {
      if (this.isNearPolyline(node, sampledRoute, ROUTE_MATCH_TOLERANCE_KM)) {
        const duplicate = onRoute.some(
          (existing) => existing.distanceKmTo(node) < SIGNAL_CLUSTER_RADIUS_KM
        );
        if (!duplicate) {
          onRoute.push(node);
        }
      }
    }

    this.cache.set(cacheKey, onRoute);
    return onRoute;
  }

  private async queryOverpass(query: string): Promise<Coordinate[] | null> {
    for (const endpoint of OVERPASS_ENDPOINTS) {
      const controller = new AbortController();
      const timeout = window.setTimeout(
        () => controller.abort(),
        REQUEST_TIMEOUT_MS
      );
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal,
        });
        if (!response.ok) continue;
        const data = (await response.json()) as OverpassResponse;
        const elements = data.elements ?? [];
        const coords: Coordinate[] = [];
        for (const el of elements) {
          if (typeof el.lat === 'number' && typeof el.lon === 'number') {
            coords.push(new Coordinate(el.lat, el.lon));
          }
        }
        return coords;
      } catch {
        // Try next Overpass mirror
      } finally {
        window.clearTimeout(timeout);
      }
    }
    return null;
  }

  private computeBoundingBox(geometry: ReadonlyArray<Coordinate>): {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  } {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;

    for (const pt of geometry) {
      if (pt.lat < minLat) minLat = pt.lat;
      if (pt.lat > maxLat) maxLat = pt.lat;
      if (pt.lng < minLng) minLng = pt.lng;
      if (pt.lng > maxLng) maxLng = pt.lng;
    }

    const pad = 0.001;
    return {
      minLat: minLat - pad,
      maxLat: maxLat + pad,
      minLng: minLng - pad,
      maxLng: maxLng + pad,
    };
  }

  private buildSampledAroundQuery(
    geometry: ReadonlyArray<Coordinate>
  ): string | null {
    const step = Math.max(1, Math.floor(geometry.length / 180));
    const coords: string[] = [];
    for (let i = 0; i < geometry.length; i += step) {
      coords.push(`${geometry[i].lat.toFixed(5)},${geometry[i].lng.toFixed(5)}`);
    }
    const last = geometry[geometry.length - 1];
    coords.push(`${last.lat.toFixed(5)},${last.lng.toFixed(5)}`);
    if (coords.length < 2) return null;
    return `[out:json][timeout:4];node["highway"="traffic_signals"](around:35,${coords.join(',')});out body;`;
  }

  private densifyOrSampleRoute(
    geometry: ReadonlyArray<Coordinate>
  ): Coordinate[] {
    const result: Coordinate[] = [geometry[0]];
    for (let i = 1; i < geometry.length; i++) {
      const prev = geometry[i - 1];
      const curr = geometry[i];
      const distKm = prev.distanceKmTo(curr);
      if (distKm > 0.04) {
        const steps = Math.min(20, Math.ceil(distKm / 0.035));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          result.push(
            new Coordinate(
              prev.lat + (curr.lat - prev.lat) * t,
              prev.lng + (curr.lng - prev.lng) * t
            )
          );
        }
      }
      result.push(curr);
    }
    return result;
  }

  private isNearPolyline(
    point: Coordinate,
    polyline: ReadonlyArray<Coordinate>,
    toleranceKm: number
  ): boolean {
    const latTol = toleranceKm / 110.574;
    const lngTol = toleranceKm / (111.32 * Math.cos((point.lat * Math.PI) / 180));

    for (let i = 0; i < polyline.length; i++) {
      const segPt = polyline[i];
      if (
        Math.abs(segPt.lat - point.lat) > latTol ||
        Math.abs(segPt.lng - point.lng) > lngTol
      ) {
        continue;
      }
      if (segPt.distanceKmTo(point) <= toleranceKm) {
        return true;
      }
    }
    return false;
  }
}
