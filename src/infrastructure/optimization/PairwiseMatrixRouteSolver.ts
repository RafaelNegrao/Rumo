import {
  OptimizationPriority,
  ThinkingEffortLevel,
} from '../../core/events/AppEvents';
import { PairwiseMatrix } from '../../domain/interfaces/IRoutingProvider';

export interface PairwiseSolverInput {
  readonly stopCount: number;
  readonly hasOrigin: boolean;
  readonly hasReturn: boolean;
  readonly matrix: PairwiseMatrix;
  readonly stopReceivingMinutes: ReadonlyArray<number | null>;
  readonly departureMinutes: number;
  readonly unloadingMinutesPerStore: number;
  readonly dieselPricePerLiter: number;
  readonly truckKmPerLiter: number;
  readonly priority: OptimizationPriority;
  readonly thinkingEffort?: ThinkingEffortLevel;
  readonly respectReceivingHours?: boolean;
}

export interface PairwiseCandidateSolution {
  readonly label: string;
  readonly orderedStopIndices: number[];
}

const HELD_KARP_LIMIT_BY_EFFORT: Record<ThinkingEffortLevel, number> = {
  1: 0,
  2: 7,
  3: 10,
  4: 12,
  5: 13,
};

export class PairwiseMatrixRouteSolver {
  public solveCandidates(
    input: PairwiseSolverInput
  ): PairwiseCandidateSolution[] {
    if (input.stopCount <= 1) {
      return [
        {
          label: 'Matriz N×N (Ótima)',
          orderedStopIndices: Array.from(
            { length: input.stopCount },
            (_, idx) => idx
          ),
        },
      ];
    }

    const candidates: PairwiseCandidateSolution[] = [];
    const seen = new Set<string>();

    const pushUnique = (label: string, order: number[]): void => {
      if (order.length !== input.stopCount) return;
      const key = order.join(',');
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ label, orderedStopIndices: order });
    };

    pushUnique(
      'Matriz N×N (Ótima)',
      this.solveForPriority(input, input.priority)
    );

    if (input.priority !== 'shortest') {
      pushUnique(
        'Matriz N×N (Menor km)',
        this.solveForPriority(input, 'shortest')
      );
    }

    if (input.priority !== 'fastest') {
      pushUnique(
        'Matriz N×N (Mais rápida)',
        this.solveForPriority(input, 'fastest')
      );
    }

    if (input.priority !== 'fewest-lights') {
      pushUnique(
        'Matriz N×N (Menos faróis)',
        this.solveForPriority(input, 'fewest-lights')
      );
    }

    if (input.priority !== 'cheapest') {
      pushUnique(
        'Matriz N×N (Menor diesel)',
        this.solveForPriority(input, 'cheapest')
      );
    }

    const insertionOrder = this.refineWithLocalSearch(
      this.buildMultiStartInsertionOrder(input, input.priority),
      input,
      input.priority
    );
    pushUnique('Inserção Global (N×N)', insertionOrder);

    return candidates;
  }

  public solveForPriority(
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number[] {
    if (input.stopCount <= 1) {
      return Array.from({ length: input.stopCount }, (_, idx) => idx);
    }

    const effort: ThinkingEffortLevel = input.thinkingEffort ?? 3;
    const exactLimit = HELD_KARP_LIMIT_BY_EFFORT[effort] ?? 10;

    if (exactLimit > 0 && input.stopCount <= exactLimit) {
      const exactOrder = this.solveExactHeldKarp(input, priority);
      return this.refineWithLocalSearch(exactOrder, input, priority);
    }

    const initial = this.buildMultiStartInsertionOrder(input, priority);
    return this.refineWithLocalSearch(initial, input, priority);
  }

  private solveExactHeldKarp(
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number[] {
    const n = input.stopCount;
    const stateCount = 1 << n;
    const dp = new Float64Array(stateCount * n).fill(Number.POSITIVE_INFINITY);
    const arrival = new Float64Array(stateCount * n).fill(0);
    const parent = new Int16Array(stateCount * n).fill(-1);

    const originIdx = input.hasOrigin ? 0 : -1;
    const returnIdx = input.hasReturn
      ? (input.hasOrigin ? 1 : 0) + n
      : -1;
    const toMatrixIdx = (stopIdx: number): number =>
      input.hasOrigin ? stopIdx + 1 : stopIdx;

    for (let i = 0; i < n; i += 1) {
      const mask = 1 << i;
      const cell = mask * n + i;
      const mIdx = toMatrixIdx(i);

      const legCost =
        originIdx >= 0 ? this.computeEdgeCost(originIdx, mIdx, input, priority) : 0;
      const legMinutes =
        originIdx >= 0 ? input.matrix.durationsMinutes[originIdx][mIdx] : 0;

      const arriveMin = input.departureMinutes + legMinutes;
      const opensAt = input.stopReceivingMinutes[i];
      const waitMin =
        opensAt !== null && arriveMin < opensAt ? opensAt - arriveMin : 0;

      dp[cell] = legCost + this.computeWaitPenalty(waitMin, priority);
      arrival[cell] =
        arriveMin + waitMin + input.unloadingMinutesPerStore;
    }

    for (let mask = 1; mask < stateCount; mask += 1) {
      for (let last = 0; last < n; last += 1) {
        if ((mask & (1 << last)) === 0) continue;

        const fromCell = mask * n + last;
        const currentCost = dp[fromCell];
        if (!Number.isFinite(currentCost)) continue;

        const currentDepart = arrival[fromCell];
        const fromMatrix = toMatrixIdx(last);

        for (let next = 0; next < n; next += 1) {
          if ((mask & (1 << next)) !== 0) continue;

          const nextMask = mask | (1 << next);
          const toCell = nextMask * n + next;
          const toMatrix = toMatrixIdx(next);

          const legCost = this.computeEdgeCost(
            fromMatrix,
            toMatrix,
            input,
            priority
          );
          const legMinutes =
            input.matrix.durationsMinutes[fromMatrix][toMatrix];
          const arriveMin = currentDepart + legMinutes;
          const opensAt = input.stopReceivingMinutes[next];
          const waitMin =
            opensAt !== null && arriveMin < opensAt ? opensAt - arriveMin : 0;

          let inversionMinutes = 0;
          if (opensAt !== null) {
            for (let prev = 0; prev < n; prev += 1) {
              if ((mask & (1 << prev)) === 0) continue;
              const prevOpens = input.stopReceivingMinutes[prev];
              if (prevOpens !== null && prevOpens > opensAt) {
                inversionMinutes += prevOpens - opensAt;
              }
            }
          }

          const candidateCost =
            currentCost +
            legCost +
            this.computeWaitPenalty(waitMin, priority) +
            this.computeOpeningInversionPenalty(inversionMinutes, priority);

          if (candidateCost < dp[toCell]) {
            dp[toCell] = candidateCost;
            arrival[toCell] =
              arriveMin + waitMin + input.unloadingMinutesPerStore;
            parent[toCell] = last;
          }
        }
      }
    }

    const fullMask = stateCount - 1;
    let bestLast = 0;
    let bestTotal = Number.POSITIVE_INFINITY;

    for (let last = 0; last < n; last += 1) {
      const cell = fullMask * n + last;
      let total = dp[cell];
      if (returnIdx >= 0) {
        total += this.computeEdgeCost(
          toMatrixIdx(last),
          returnIdx,
          input,
          priority
        );
      }
      if (total < bestTotal) {
        bestTotal = total;
        bestLast = last;
      }
    }

    const order: number[] = new Array<number>(n);
    let currMask = fullMask;
    let currStop = bestLast;

    for (let pos = n - 1; pos >= 0; pos -= 1) {
      order[pos] = currStop;
      const prevStop = parent[currMask * n + currStop];
      currMask ^= 1 << currStop;
      currStop = prevStop;
    }

    return order;
  }

  private buildMultiStartInsertionOrder(
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number[] {
    const n = input.stopCount;
    const effort: ThinkingEffortLevel = input.thinkingEffort ?? 3;
    const maxSeeds =
      effort === 1
        ? 1
        : effort === 2
          ? Math.min(n, 3)
          : n;
    let bestOrder: number[] = [];
    let bestScore = Number.POSITIVE_INFINITY;

    for (let seed = 0; seed < maxSeeds; seed += 1) {
      const route = [seed];
      const remaining = new Set<number>();
      for (let i = 0; i < n; i += 1) {
        if (i !== seed) remaining.add(i);
      }

      while (remaining.size > 0) {
        let bestCandidate = -1;
        let bestInsertPos = 0;
        let bestDelta = Number.POSITIVE_INFINITY;

        for (const candidate of remaining) {
          for (let pos = 0; pos <= route.length; pos += 1) {
            const delta = this.computeInsertionDelta(
              route,
              pos,
              candidate,
              input,
              priority
            );
            if (delta < bestDelta) {
              bestDelta = delta;
              bestCandidate = candidate;
              bestInsertPos = pos;
            }
          }
        }

        route.splice(bestInsertPos, 0, bestCandidate);
        remaining.delete(bestCandidate);
      }

      const totalScore = this.evaluateSequenceScore(route, input, priority);
      if (totalScore < bestScore) {
        bestScore = totalScore;
        bestOrder = route;
      }
    }

    return bestOrder;
  }

  private computeInsertionDelta(
    route: ReadonlyArray<number>,
    insertPos: number,
    candidateStop: number,
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number {
    const n = input.stopCount;
    const originIdx = input.hasOrigin ? 0 : -1;
    const returnIdx = input.hasReturn
      ? (input.hasOrigin ? 1 : 0) + n
      : -1;
    const toMatrixIdx = (stopIdx: number): number =>
      input.hasOrigin ? stopIdx + 1 : stopIdx;

    const prevMatrixIdx =
      insertPos === 0 ? originIdx : toMatrixIdx(route[insertPos - 1]);
    const nextMatrixIdx =
      insertPos === route.length ? returnIdx : toMatrixIdx(route[insertPos]);
    const candMatrixIdx = toMatrixIdx(candidateStop);

    const addedBefore =
      prevMatrixIdx >= 0
        ? this.computeEdgeCost(prevMatrixIdx, candMatrixIdx, input, priority)
        : 0;
    const addedAfter =
      nextMatrixIdx >= 0
        ? this.computeEdgeCost(candMatrixIdx, nextMatrixIdx, input, priority)
        : 0;
    const removedDirect =
      prevMatrixIdx >= 0 && nextMatrixIdx >= 0
        ? this.computeEdgeCost(prevMatrixIdx, nextMatrixIdx, input, priority)
        : 0;

    return addedBefore + addedAfter - removedDirect;
  }

  private refineWithLocalSearch(
    initial: ReadonlyArray<number>,
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number[] {
    let best = [...initial];
    let bestScore = this.evaluateSequenceScore(best, input, priority);
    const n = best.length;
    if (n < 2) return best;

    const effort: ThinkingEffortLevel = input.thinkingEffort ?? 3;
    const maxGuard =
      effort === 1 ? 6 : effort === 2 ? 14 : effort === 3 ? 30 : effort === 4 ? 45 : 65;
    const chainLengths =
      effort <= 1 ? [] : effort === 2 ? [1] : effort === 3 ? [1, 2] : [1, 2, 3];

    let improved = true;
    let guard = 0;

    while (improved && guard < maxGuard) {
      improved = false;
      guard += 1;

      // 1. Or-opt: relocate chains to every other slot (ideal for asymmetric streets & time windows)
      for (const chainLen of chainLengths) {
        if (chainLen >= n) continue;

        for (let start = 0; start <= n - chainLen; start += 1) {
          const chain = best.slice(start, start + chainLen);
          const without = [
            ...best.slice(0, start),
            ...best.slice(start + chainLen),
          ];

          for (let dest = 0; dest <= without.length; dest += 1) {
            if (dest === start) continue;
            const candidate = [
              ...without.slice(0, dest),
              ...chain,
              ...without.slice(dest),
            ];
            const score = this.evaluateSequenceScore(
              candidate,
              input,
              priority
            );
            if (score + 1e-6 < bestScore) {
              best = candidate;
              bestScore = score;
              improved = true;
              break;
            }
          }
          if (improved) break;
        }
        if (improved) break;
      }

      if (improved) continue;

      // 2. Directed 2-opt: test segment reversals using exact asymmetric matrix costs
      for (let i = 0; i < n - 1; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          const candidate = [
            ...best.slice(0, i),
            ...best.slice(i, j + 1).reverse(),
            ...best.slice(j + 1),
          ];
          const score = this.evaluateSequenceScore(candidate, input, priority);
          if (score + 1e-6 < bestScore) {
            best = candidate;
            bestScore = score;
            improved = true;
            break;
          }
        }
        if (improved) break;
      }
    }

    return best;
  }

  private evaluateSequenceScore(
    order: ReadonlyArray<number>,
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number {
    const n = input.stopCount;
    if (order.length === 0) return 0;

    const originIdx = input.hasOrigin ? 0 : -1;
    const returnIdx = input.hasReturn
      ? (input.hasOrigin ? 1 : 0) + n
      : -1;
    const toMatrixIdx = (stopIdx: number): number =>
      input.hasOrigin ? stopIdx + 1 : stopIdx;

    let totalCost = 0;
    let currentMinutes = input.departureMinutes;
    let prevMatrixIdx = originIdx;

    for (let pos = 0; pos < order.length; pos += 1) {
      const stopIdx = order[pos];
      const currMatrixIdx = toMatrixIdx(stopIdx);
      if (prevMatrixIdx >= 0) {
        totalCost += this.computeEdgeCost(
          prevMatrixIdx,
          currMatrixIdx,
          input,
          priority
        );
        currentMinutes +=
          input.matrix.durationsMinutes[prevMatrixIdx][currMatrixIdx];
      }

      const opensAt = input.stopReceivingMinutes[stopIdx];
      const waitMin =
        opensAt !== null && currentMinutes < opensAt
          ? opensAt - currentMinutes
          : 0;

      let inversionMinutes = 0;
      if (opensAt !== null) {
        for (let prevPos = 0; prevPos < pos; prevPos += 1) {
          const prevOpens = input.stopReceivingMinutes[order[prevPos]];
          if (prevOpens !== null && prevOpens > opensAt) {
            inversionMinutes += prevOpens - opensAt;
          }
        }
      }

      totalCost +=
        this.computeWaitPenalty(waitMin, priority) +
        this.computeOpeningInversionPenalty(inversionMinutes, priority);
      currentMinutes += waitMin + input.unloadingMinutesPerStore;
      prevMatrixIdx = currMatrixIdx;
    }

    if (returnIdx >= 0 && prevMatrixIdx >= 0) {
      totalCost += this.computeEdgeCost(
        prevMatrixIdx,
        returnIdx,
        input,
        priority
      );
    }

    return totalCost;
  }

  private computeEdgeCost(
    fromIdx: number,
    toIdx: number,
    input: PairwiseSolverInput,
    priority: OptimizationPriority
  ): number {
    if (fromIdx === toIdx) return 0;

    const km = input.matrix.distancesKm[fromIdx]?.[toIdx] ?? 0;
    const minutes = input.matrix.durationsMinutes[fromIdx]?.[toIdx] ?? 0;
    const estimatedLights = this.estimateLegLights(fromIdx, toIdx, km, minutes, input);
    const kmPerLiter = input.truckKmPerLiter > 0 ? input.truckKmPerLiter : 3.5;
    const urbanSlowMinutes = Math.max(0, minutes - (km / 58) * 60);
    const dieselCost =
      (km / kmPerLiter + estimatedLights * 0.055 + urbanSlowMinutes * 0.025) *
      input.dieselPricePerLiter;

    switch (priority) {
      case 'shortest':
        return km;
      case 'fastest':
        return minutes;
      case 'cheapest':
        return dieselCost;
      case 'fewest-lights':
        return estimatedLights * 2.5 + km * 0.015;
      case 'balanced':
      default:
        return dieselCost + minutes * 0.32 + estimatedLights * 0.22;
    }
  }

  private estimateLegLights(
    fromIdx: number,
    toIdx: number,
    km: number,
    minutes: number,
    input: PairwiseSolverInput
  ): number {
    const matrixVal = input.matrix.trafficLights?.[fromIdx]?.[toIdx];
    if (typeof matrixVal === 'number' && Number.isFinite(matrixVal)) {
      return matrixVal;
    }
    if (km <= 0.05) return 0;
    const avgSpeedKmh = minutes > 0.05 ? km / (minutes / 60) : 38;
    if (avgSpeedKmh >= 62) {
      return Math.min(3, km * 0.04);
    }
    if (avgSpeedKmh >= 45) {
      return km * 0.28;
    }
    const urbanDelay = Math.max(0, minutes - (km / 50) * 60);
    return km * 0.95 + urbanDelay * 1.25;
  }

  private computeWaitPenalty(
    waitMinutes: number,
    priority: OptimizationPriority
  ): number {
    if (waitMinutes <= 0) return 0;
    switch (priority) {
      case 'fastest':
        return waitMinutes * 1.35;
      case 'balanced':
        return waitMinutes * 1.15;
      case 'cheapest':
        return waitMinutes * 0.85;
      case 'shortest':
        return waitMinutes * 0.75;
      case 'fewest-lights':
        return waitMinutes * 0.95;
      default:
        return waitMinutes;
    }
  }

  private computeOpeningInversionPenalty(
    inversionMinutes: number,
    priority: OptimizationPriority
  ): number {
    if (inversionMinutes <= 0) return 0;
    switch (priority) {
      case 'shortest':
        return inversionMinutes * 0.95;
      case 'cheapest':
        return inversionMinutes * 1.05;
      case 'fewest-lights':
        return inversionMinutes * 1.15;
      case 'fastest':
        return inversionMinutes * 1.25;
      case 'balanced':
      default:
        return inversionMinutes * 1.15;
    }
  }
}
