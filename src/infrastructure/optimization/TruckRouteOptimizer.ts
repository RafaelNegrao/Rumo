import {
  IRouteOptimizer,
  OptimizationResult,
} from '../../domain/interfaces/IRouteOptimizer';
import { Waypoint } from '../../domain/models/Waypoint';

const ORDER_VIOLATION_PENALTY_KM = 15;

export class TruckRouteOptimizer implements IRouteOptimizer {
  public async optimize(
    waypoints: ReadonlyArray<Waypoint>
  ): Promise<OptimizationResult> {
    if (waypoints.length <= 2) {
      return { orderedWaypoints: [...waypoints], distanceSavedKm: 0 };
    }

    const originalDistance = this.calculateTotalDistance(waypoints);
    const initialOrder = this.buildInitialOrder(waypoints);
    const refinedOrder = this.applyTwoOptRefinement(initialOrder);
    const optimizedDistance = this.calculateTotalDistance(refinedOrder);

    return {
      orderedWaypoints: refinedOrder,
      distanceSavedKm: Math.max(0, originalDistance - optimizedDistance),
    };
  }

  private buildInitialOrder(waypoints: ReadonlyArray<Waypoint>): Waypoint[] {
    const ordered: Waypoint[] = [waypoints[0]];
    const unvisited = waypoints.slice(1);

    while (unvisited.length > 0) {
      const current = ordered[ordered.length - 1];
      const bestIndex = this.findBestNextIndex(current, unvisited);
      const [next] = unvisited.splice(bestIndex, 1);
      ordered.push(next);
    }

    return ordered;
  }

  private applyTwoOptRefinement(route: Waypoint[]): Waypoint[] {
    let best = [...route];
    let bestCost = this.calculateRouteCost(best);
    let improved = true;

    while (improved) {
      improved = false;
      for (let i = 1; i < best.length - 1; i++) {
        for (let j = i + 1; j < best.length; j++) {
          const candidate = this.reverseSegment(best, i, j);
          const candidateCost = this.calculateRouteCost(candidate);
          if (candidateCost < bestCost) {
            best = candidate;
            bestCost = candidateCost;
            improved = true;
          }
        }
      }
    }

    return best;
  }

  private reverseSegment(route: Waypoint[], start: number, end: number): Waypoint[] {
    return [
      ...route.slice(0, start),
      ...route.slice(start, end + 1).reverse(),
      ...route.slice(end + 1),
    ];
  }

  private findBestNextIndex(
    current: Waypoint,
    candidates: ReadonlyArray<Waypoint>
  ): number {
    let bestIndex = 0;
    let bestScore = Number.POSITIVE_INFINITY;

    const earliestRemaining = this.findEarliestReceivingMinutes(candidates);

    candidates.forEach((candidate, index) => {
      const distance = current.coordinate.distanceKmTo(candidate.coordinate);
      const timePenalty = this.calculateReceivingDelayPenalty(
        candidate.receivingStartMinutes,
        earliestRemaining
      );
      const score = distance + timePenalty;
      if (score < bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });

    return bestIndex;
  }

  private findEarliestReceivingMinutes(
    candidates: ReadonlyArray<Waypoint>
  ): number | null {
    let earliest: number | null = null;
    for (const candidate of candidates) {
      if (candidate.receivingStartMinutes === null) continue;
      if (earliest === null || candidate.receivingStartMinutes < earliest) {
        earliest = candidate.receivingStartMinutes;
      }
    }
    return earliest;
  }

  private calculateReceivingDelayPenalty(
    candidateMinutes: number | null,
    earliestMinutes: number | null
  ): number {
    if (candidateMinutes === null || earliestMinutes === null) return 0;
    const diffHours = Math.max(0, (candidateMinutes - earliestMinutes) / 60);
    return diffHours * ORDER_VIOLATION_PENALTY_KM;
  }

  private calculateRouteCost(waypoints: ReadonlyArray<Waypoint>): number {
    let cost = this.calculateTotalDistance(waypoints);

    for (let i = 1; i < waypoints.length - 1; i++) {
      const a = waypoints[i].receivingStartMinutes;
      if (a === null) continue;

      for (let j = i + 1; j < waypoints.length; j++) {
        const b = waypoints[j].receivingStartMinutes;
        if (b !== null && a > b) {
          cost += ((a - b) / 60) * ORDER_VIOLATION_PENALTY_KM;
        }
      }
    }

    return cost;
  }

  private calculateTotalDistance(waypoints: ReadonlyArray<Waypoint>): number {
    let total = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      total += waypoints[i].coordinate.distanceKmTo(waypoints[i + 1].coordinate);
    }
    return total;
  }
}
