import {
  OptimizationPriority,
  ThinkingEffortLevel,
} from '../../core/events/AppEvents';
import {
  FleetDeliveryItemInput,
  FleetDriverInput,
  FleetRowAssignment,
} from '../../domain/interfaces/IFleetOptimizer';
import { PairwiseMatrix } from '../../domain/interfaces/IRoutingProvider';
import { HistoricalCoOccurrenceMatrix } from '../../domain/services/HistoricalCoOccurrenceAnalyzer';
import {
  RegionalCorridorClassifier,
  StoreCorridorProfile,
} from '../../domain/services/RegionalCorridorClassifier';

export interface FleetClusteringInput {
  readonly drivers: ReadonlyArray<FleetDriverInput>;
  readonly items: ReadonlyArray<FleetDeliveryItemInput>;
  /**
   * N×N matrix where index 0 is the depot/origin and indices 1..M correspond to `items[0..M-1]`.
   */
  readonly matrixWithDepot: PairwiseMatrix;
  readonly priority: OptimizationPriority;
  readonly dieselPricePerLiter: number;
  readonly truckKmPerLiter: number;
  readonly thinkingEffort?: ThinkingEffortLevel;
  readonly refinementPasses?: number;
  readonly keepSameRegion?: boolean;
  readonly balanceStoresAcrossDrivers?: boolean;
  readonly preferHabitualDriver?: boolean;
  readonly respectReceivingHours?: boolean;
  readonly learnFromHistory?: boolean;
  readonly historicalCoOccurrence?: HistoricalCoOccurrenceMatrix;
  readonly historicalPairAffinities?: ReadonlyMap<string, number>;
  readonly departureMinutes?: number;
  readonly unloadingMinutesPerStore?: number;
}

interface VehicleBin {
  readonly rowId: string;
  readonly driverId: string | null;
  readonly capacityKg: number;
  usedKg: number;
  /** Indices into `items` (0 .. M-1) */
  route: number[];
}

interface InternalCluster {
  nodes: number[];
  weightKg: number;
}

const STRICT_PURE_CORRIDOR_MAX_PENALTY = 45;
const MAX_REBALANCE_REGIONAL_PENALTY = 285;

const LAMBDAS_BY_EFFORT: Record<ThinkingEffortLevel, ReadonlyArray<number>> = {
  1: [1.4],
  2: [1.65],
  3: [1.35, 1.65],
  4: [1.15, 1.45, 1.7, 2.0],
  5: [1.05, 1.25, 1.45, 1.65, 1.85, 2.15],
};

const LNS_CYCLES_BY_EFFORT: Record<ThinkingEffortLevel, number> = {
  1: 0,
  2: 0,
  3: 0,
  4: 2,
  5: 5,
};

const TIME_BUDGET_MS_BY_EFFORT: Record<ThinkingEffortLevel, number> = {
  1: 120,
  2: 240,
  3: 480,
  4: 900,
  5: 1500,
};

export class PairwiseFleetClusterer {
  private readonly corridorClassifier = new RegionalCorridorClassifier();
  private regionalPenaltyMatrix: Float64Array | null = null;
  private regionalPenaltySize = 0;

  public buildOptimalAssignments(
    input: FleetClusteringInput
  ): FleetRowAssignment[] {
    const { drivers, items } = input;
    if (drivers.length === 0 || items.length === 0) {
      return drivers.map((d) => ({ rowId: d.rowId, itemIds: [] }));
    }

    const effort: ThinkingEffortLevel = input.thinkingEffort ?? 3;
    const deadlineMs =
      Date.now() + (TIME_BUDGET_MS_BY_EFFORT[effort] ?? 480);
    const profiles = this.buildProfiles(input);
    this.prepareRegionalPenaltyCache(input, profiles);
    const receivingMinutes = this.parseAllReceivingMinutes(items);
    const lambdas = LAMBDAS_BY_EFFORT[effort] ?? LAMBDAS_BY_EFFORT[3];

    let bestBins: VehicleBin[] | null = null;
    let bestTotalCost = Number.POSITIVE_INFINITY;

    for (let idx = 0; idx < lambdas.length; idx += 1) {
      if (idx > 0 && Date.now() >= deadlineMs) break;
      const lambda = lambdas[idx];
      const candidateBins = this.buildRegionalClustersAndAssignBins(
        input,
        profiles,
        receivingMinutes,
        lambda
      );
      this.polishBins(
        candidateBins,
        input,
        profiles,
        receivingMinutes,
        effort,
        deadlineMs
      );

      const cost = this.evaluateBinsTotalCost(
        candidateBins,
        input,
        profiles,
        receivingMinutes
      );
      if (cost < bestTotalCost) {
        bestTotalCost = cost;
        bestBins = this.cloneBins(candidateBins);
      }
    }

    if (
      effort >= 5 &&
      Date.now() < deadlineMs &&
      items.length >= drivers.length &&
      drivers.length >= 2
    ) {
      const sweepBins = this.buildAngularSweepSeedBins(input, profiles);
      this.polishBins(
        sweepBins,
        input,
        profiles,
        receivingMinutes,
        effort,
        deadlineMs
      );
      const sweepCost = this.evaluateBinsTotalCost(
        sweepBins,
        input,
        profiles,
        receivingMinutes
      );
      if (sweepCost < bestTotalCost) {
        bestTotalCost = sweepCost;
        bestBins = this.cloneBins(sweepBins);
      }
    }

    const lnsCycles = LNS_CYCLES_BY_EFFORT[effort] ?? 0;
    if (bestBins && lnsCycles > 0 && items.length >= 4) {
      for (let cycle = 0; cycle < lnsCycles; cycle += 1) {
        if (Date.now() >= deadlineMs) break;
        const perturbed = this.cloneBins(bestBins);
        this.applyRuinAndRecreateStep(
          perturbed,
          input,
          profiles,
          receivingMinutes,
          cycle
        );
        this.polishBins(
          perturbed,
          input,
          profiles,
          receivingMinutes,
          effort,
          deadlineMs
        );
        const nextCost = this.evaluateBinsTotalCost(
          perturbed,
          input,
          profiles,
          receivingMinutes
        );
        if (nextCost + 0.05 < bestTotalCost) {
          bestTotalCost = nextCost;
          bestBins = perturbed;
        }
      }
    }

    const finalBins = bestBins ?? [];
    return finalBins.map((bin) => ({
      rowId: bin.rowId,
      itemIds: bin.route.map((idx) => items[idx].itemId),
    }));
  }

  public refineExistingAssignments(
    rawAssignments: ReadonlyArray<FleetRowAssignment>,
    input: FleetClusteringInput
  ): FleetRowAssignment[] {
    const { drivers, items } = input;
    const effort: ThinkingEffortLevel = input.thinkingEffort ?? 3;
    const deadlineMs =
      Date.now() + Math.round((TIME_BUDGET_MS_BY_EFFORT[effort] ?? 480) * 0.7);
    const profiles = this.buildProfiles(input);
    this.prepareRegionalPenaltyCache(input, profiles);
    const receivingMinutes = this.parseAllReceivingMinutes(items);
    const indexByItemId = new Map(items.map((item, idx) => [item.itemId, idx]));

    const bins: VehicleBin[] = drivers.map((driver) => {
      const found = rawAssignments.find((a) => a.rowId === driver.rowId);
      const route = (found?.itemIds ?? [])
        .map((id) => indexByItemId.get(id))
        .filter((idx): idx is number => idx !== undefined);
      const usedKg = route.reduce((sum, idx) => sum + items[idx].weightKg, 0);

      return {
        rowId: driver.rowId,
        driverId: driver.driverId ?? null,
        capacityKg: this.normalizeCapacityKg(driver.truckWeightTons),
        usedKg,
        route,
      };
    });

    this.polishBins(bins, input, profiles, receivingMinutes, effort, deadlineMs);

    return bins.map((bin) => ({
      rowId: bin.rowId,
      itemIds: bin.route.map((idx) => items[idx].itemId),
    }));
  }

  public evaluateTotalFleetCost(
    assignments: ReadonlyArray<FleetRowAssignment>,
    input: FleetClusteringInput
  ): number {
    const { drivers, items } = input;
    const profiles = this.buildProfiles(input);
    this.prepareRegionalPenaltyCache(input, profiles);
    const receivingMinutes = this.parseAllReceivingMinutes(items);
    const indexByItemId = new Map(items.map((item, idx) => [item.itemId, idx]));
    let total = 0;

    for (const driver of drivers) {
      const found = assignments.find((a) => a.rowId === driver.rowId);
      const route = (found?.itemIds ?? [])
        .map((id) => indexByItemId.get(id))
        .filter((idx): idx is number => idx !== undefined);

      const usedKg = route.reduce((sum, idx) => sum + items[idx].weightKg, 0);
      const capKg = this.normalizeCapacityKg(driver.truckWeightTons);
      const overloadKg = Math.max(0, usedKg - capKg);

      total +=
        this.computeBinRouteCost(
          route,
          driver.driverId ?? null,
          input,
          profiles,
          receivingMinutes
        ) +
        overloadKg * 4.0;
    }

    return total;
  }

  private prepareRegionalPenaltyCache(
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): void {
    const m = input.items.length;
    this.regionalPenaltySize = m;
    if (input.keepSameRegion === false || m === 0) {
      this.regionalPenaltyMatrix = null;
      return;
    }
    const table = new Float64Array(m * m);
    for (let i = 0; i < m; i += 1) {
      for (let j = i + 1; j < m; j += 1) {
        const roadKm = input.matrixWithDepot.distancesKm[i + 1]?.[j + 1] ?? 0;
        const p = this.corridorClassifier.computePairIncompatibilityPenalty(
          profiles[i],
          profiles[j],
          roadKm
        );
        table[i * m + j] = p;
        table[j * m + i] = p;
      }
    }
    this.regionalPenaltyMatrix = table;
  }

  private getPairRegionalPenalty(
    a: number,
    b: number,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): number {
    if (input.keepSameRegion === false || a === b) return 0;
    if (this.regionalPenaltyMatrix && this.regionalPenaltySize === input.items.length) {
      return this.regionalPenaltyMatrix[a * this.regionalPenaltySize + b];
    }
    const roadKm = input.matrixWithDepot.distancesKm[a + 1]?.[b + 1] ?? 0;
    return this.corridorClassifier.computePairIncompatibilityPenalty(
      profiles[a],
      profiles[b],
      roadKm
    );
  }

  private getHistoricalPairAffinity(
    storeIdA: string,
    storeIdB: string,
    input: FleetClusteringInput
  ): number {
    if (input.learnFromHistory === false || storeIdA === storeIdB) return 0;
    if (input.historicalCoOccurrence) {
      return input.historicalCoOccurrence.getPairAffinity(storeIdA, storeIdB);
    }
    if (input.historicalPairAffinities) {
      const key = storeIdA < storeIdB ? `${storeIdA}||${storeIdB}` : `${storeIdB}||${storeIdA}`;
      return input.historicalPairAffinities.get(key) ?? 0;
    }
    return 0;
  }

  private polishBins(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>,
    effort: ThinkingEffortLevel,
    deadlineMs: number
  ): void {
    if (input.balanceStoresAcrossDrivers !== false) {
      this.rebalanceExtremeStopCounts(bins, input, profiles, receivingMinutes);
    }

    for (const bin of bins) {
      this.optimizeBinSequence(bin, input, receivingMinutes, effort);
    }

    const passes =
      effort === 1 ? 1 : effort === 2 ? 2 : effort === 3 ? 3 : effort === 4 ? 4 : 5;
    for (let pass = 0; pass < passes; pass += 1) {
      if (pass > 0 && Date.now() >= deadlineMs) break;
      this.refineWithCrossVehicleMovesAndSwaps(
        bins,
        input,
        profiles,
        receivingMinutes,
        effort,
        deadlineMs
      );
      if (input.balanceStoresAcrossDrivers !== false) {
        this.rebalanceExtremeStopCounts(bins, input, profiles, receivingMinutes);
      }
      for (const bin of bins) {
        this.optimizeBinSequence(bin, input, receivingMinutes, effort);
      }
    }
  }

  private evaluateBinsTotalCost(
    bins: ReadonlyArray<VehicleBin>,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>
  ): number {
    let total = 0;
    for (const bin of bins) {
      const overloadKg = Math.max(0, bin.usedKg - bin.capacityKg);
      total +=
        this.computeBinRouteCost(
          bin.route,
          bin.driverId,
          input,
          profiles,
          receivingMinutes
        ) +
        overloadKg * 4.0;
    }
    return total;
  }

  private cloneBins(bins: ReadonlyArray<VehicleBin>): VehicleBin[] {
    return bins.map((b) => ({
      rowId: b.rowId,
      driverId: b.driverId,
      capacityKg: b.capacityKg,
      usedKg: b.usedKg,
      route: [...b.route],
    }));
  }

  private buildProfiles(
    input: FleetClusteringInput
  ): ReadonlyArray<StoreCorridorProfile> {
    const firstOrigin = input.drivers.find((d) => d.origin)?.origin;
    const depot = firstOrigin
      ? { lat: firstOrigin.lat, lng: firstOrigin.lng }
      : {
          lat:
            input.items.reduce((s, i) => s + i.lat, 0) /
            Math.max(1, input.items.length),
          lng:
            input.items.reduce((s, i) => s + i.lng, 0) /
            Math.max(1, input.items.length),
        };

    return input.items.map((item) =>
      this.corridorClassifier.classify(item, depot)
    );
  }

  private buildAngularSweepSeedBins(
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): VehicleBin[] {
    const { drivers, items } = input;
    const sortedIndices = items
      .map((_, idx) => idx)
      .sort((a, b) => {
        if (
          input.keepSameRegion !== false &&
          profiles[a].macroGroup !== profiles[b].macroGroup
        ) {
          return profiles[a].bearingDeg - profiles[b].bearingDeg;
        }
        return (
          profiles[a].bearingDeg - profiles[b].bearingDeg ||
          profiles[a].distanceFromDepotKm - profiles[b].distanceFromDepotKm
        );
      });

    const bins: VehicleBin[] = drivers.map((driver) => ({
      rowId: driver.rowId,
      driverId: driver.driverId ?? null,
      capacityKg: this.normalizeCapacityKg(driver.truckWeightTons),
      usedKg: 0,
      route: [],
    }));

    const targetPerBin = Math.max(1, Math.ceil(items.length / drivers.length));
    let binCursor = 0;

    for (const nodeIdx of sortedIndices) {
      const weight = items[nodeIdx].weightKg;
      let placed = false;

      for (let offset = 0; offset < bins.length; offset += 1) {
        const candidate = bins[(binCursor + offset) % bins.length];
        const withinStopTarget =
          input.balanceStoresAcrossDrivers === false ||
          candidate.route.length < targetPerBin;
        if (
          candidate.usedKg + weight <= candidate.capacityKg &&
          (withinStopTarget || offset === bins.length - 1)
        ) {
          candidate.route.push(nodeIdx);
          candidate.usedKg += weight;
          if (
            input.balanceStoresAcrossDrivers !== false &&
            candidate.route.length >= targetPerBin
          ) {
            binCursor = (binCursor + 1) % bins.length;
          }
          placed = true;
          break;
        }
      }

      if (!placed) {
        const fallback = bins.reduce((best, curr) =>
          curr.capacityKg - curr.usedKg > best.capacityKg - best.usedKg
            ? curr
            : best
        );
        fallback.route.push(nodeIdx);
        fallback.usedKg += weight;
      }
    }

    return bins;
  }

  private applyRuinAndRecreateStep(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>,
    seedOffset: number
  ): void {
    const { items } = input;
    const removalCount = Math.max(
      2,
      Math.min(8, Math.ceil(items.length * 0.18))
    );

    const contributions: Array<{
      binIdx: number;
      node: number;
      marginalCost: number;
    }> = [];

    bins.forEach((bin, binIdx) => {
      if (bin.route.length <= 1) return;
      const fullCost = this.computeBinRouteCost(
        bin.route,
        bin.driverId,
        input,
        profiles,
        receivingMinutes
      );
      bin.route.forEach((node, pos) => {
        const without = [
          ...bin.route.slice(0, pos),
          ...bin.route.slice(pos + 1),
        ];
        const reducedCost = this.computeBinRouteCost(
          without,
          bin.driverId,
          input,
          profiles,
          receivingMinutes
        );
        contributions.push({
          binIdx,
          node,
          marginalCost: fullCost - reducedCost + ((node + seedOffset) % 5) * 1.5,
        });
      });
    });

    contributions.sort((a, b) => b.marginalCost - a.marginalCost);
    const removedNodes: number[] = [];

    for (const entry of contributions) {
      if (removedNodes.length >= removalCount) break;
      const bin = bins[entry.binIdx];
      if (bin.route.length <= 1) continue;
      const idxInBin = bin.route.indexOf(entry.node);
      if (idxInBin < 0) continue;
      bin.route.splice(idxInBin, 1);
      bin.usedKg -= items[entry.node].weightKg;
      removedNodes.push(entry.node);
    }

    removedNodes.sort((a, b) => items[b].weightKg - items[a].weightKg);

    for (const nodeIdx of removedNodes) {
      const weight = items[nodeIdx].weightKg;
      const fitting = bins.filter((b) => b.usedKg + weight <= b.capacityKg);
      const pool = fitting.length > 0 ? fitting : bins;

      let bestBin = pool[0];
      let bestPos = 0;
      let bestDelta = Number.POSITIVE_INFINITY;

      for (const bin of pool) {
        const { pos, delta } = this.findBestInsertionInBin(
          bin,
          nodeIdx,
          input,
          profiles,
          receivingMinutes
        );
        const overload =
          bin.usedKg + weight > bin.capacityKg
            ? (bin.usedKg + weight - bin.capacityKg) * 4.0
            : 0;
        if (delta + overload < bestDelta) {
          bestDelta = delta + overload;
          bestBin = bin;
          bestPos = pos;
        }
      }

      bestBin.route.splice(bestPos, 0, nodeIdx);
      bestBin.usedKg += weight;
    }
  }

  private buildRegionalClustersAndAssignBins(
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>,
    gaskellLambda: number
  ): VehicleBin[] {
    const { drivers, items } = input;
    const m = items.length;
    const enforceRegion = input.keepSameRegion !== false;
    const balanceStores = input.balanceStoresAcrossDrivers !== false;
    const useHabitual = input.preferHabitualDriver !== false;

    const capacities = drivers
      .map((d) => this.normalizeCapacityKg(d.truckWeightTons))
      .sort((a, b) => a - b);
    const medianCapacity =
      capacities[Math.floor(capacities.length / 2)] ?? 2000;
    const maxVehicleCapacity = capacities[capacities.length - 1] ?? 2000;
    const avgStops = m / Math.max(1, drivers.length);
    const maxClusterStops = balanceStores
      ? Math.max(2, Math.ceil(avgStops) + 1)
      : Number.POSITIVE_INFINITY;

    const clusters: Array<InternalCluster | null> = items.map((item, idx) => ({
      nodes: [idx],
      weightKg: item.weightKg,
    }));
    const clusterOfNode = items.map((_, idx) => idx);

    // Stage 1: Parametrized Yellow-Gaskell Savings
    const savings: Array<{ i: number; j: number; saving: number }> = [];
    for (let i = 0; i < m; i += 1) {
      for (let j = 0; j < m; j += 1) {
        if (i === j) continue;
        const c0i = this.legCost(0, i + 1, input);
        const cj0 = this.legCost(j + 1, 0, input);
        const cij = this.legCost(i + 1, j + 1, input);
        const penalty = this.getPairRegionalPenalty(i, j, input, profiles);
        if (enforceRegion && penalty > STRICT_PURE_CORRIDOR_MAX_PENALTY) {
          continue;
        }

        const sameCorridorBonus =
          enforceRegion && profiles[i].corridorId === profiles[j].corridorId
            ? 32
            : 0;
        const sameHabitualBonus =
          useHabitual &&
          items[i].habitualDriverId &&
          items[i].habitualDriverId === items[j].habitualDriverId
            ? 24
            : 0;
        const historyAffinity = this.getHistoricalPairAffinity(
          items[i].storeId,
          items[j].storeId,
          input
        );
        const historyBonus = historyAffinity * 48;

        let timeOrderBonus = 0;
        if (input.respectReceivingHours !== false) {
          const openI = receivingMinutes[i];
          const openJ = receivingMinutes[j];
          if (openI !== null && openJ !== null) {
            if (openI <= openJ) {
              timeOrderBonus = 8;
            } else {
              timeOrderBonus = -Math.min(35, (openI - openJ) * 0.45);
            }
          }
        }

        const saving =
          c0i +
          cj0 -
          gaskellLambda * cij -
          penalty +
          sameCorridorBonus +
          sameHabitualBonus +
          historyBonus +
          timeOrderBonus;

        if (saving > 0) {
          savings.push({ i, j, saving });
        }
      }
    }

    savings.sort((a, b) => b.saving - a.saving);

    for (const pair of savings) {
      const cIdxA = clusterOfNode[pair.i];
      const cIdxB = clusterOfNode[pair.j];
      if (cIdxA === cIdxB) continue;

      const clusterA = clusters[cIdxA];
      const clusterB = clusters[cIdxB];
      if (!clusterA || !clusterB) continue;

      const isTailOfA = clusterA.nodes[clusterA.nodes.length - 1] === pair.i;
      const isHeadOfB = clusterB.nodes[0] === pair.j;
      if (!isTailOfA || !isHeadOfB) continue;

      if (clusterA.weightKg + clusterB.weightKg > medianCapacity) {
        continue;
      }

      if (clusterA.nodes.length + clusterB.nodes.length > maxClusterStops) {
        continue;
      }

      if (
        enforceRegion &&
        this.maxCrossClusterPenalty(
          clusterA.nodes,
          clusterB.nodes,
          input,
          profiles
        ) > STRICT_PURE_CORRIDOR_MAX_PENALTY
      ) {
        continue;
      }

      clusterA.nodes.push(...clusterB.nodes);
      clusterA.weightKg += clusterB.weightKg;
      for (const node of clusterB.nodes) {
        clusterOfNode[node] = cIdxA;
      }
      clusters[cIdxB] = null;
    }

    const activeClusters: InternalCluster[] = clusters.filter(
      (c): c is InternalCluster => c !== null
    );

    // Stage 2: Merge excess clusters down to driver count
    while (activeClusters.length > drivers.length) {
      let bestPair: {
        aIdx: number;
        bIdx: number;
        mergedOrder: number[];
        deltaCost: number;
      } | null = null;

      for (let a = 0; a < activeClusters.length - 1; a += 1) {
        for (let b = a + 1; b < activeClusters.length; b += 1) {
          const cA = activeClusters[a];
          const cB = activeClusters[b];
          if (cA.weightKg + cB.weightKg > maxVehicleCapacity) continue;

          const costSeparate =
            this.computeBinRouteCost(
              cA.nodes,
              null,
              input,
              profiles,
              receivingMinutes
            ) +
            this.computeBinRouteCost(
              cB.nodes,
              null,
              input,
              profiles,
              receivingMinutes
            );

          const candidateAB = [...cA.nodes, ...cB.nodes];
          const candidateBA = [...cB.nodes, ...cA.nodes];
          const costAB = this.computeBinRouteCost(
            candidateAB,
            null,
            input,
            profiles,
            receivingMinutes
          );
          const costBA = this.computeBinRouteCost(
            candidateBA,
            null,
            input,
            profiles,
            receivingMinutes
          );
          const mergedOrder = costAB <= costBA ? candidateAB : candidateBA;
          const deltaCost = Math.min(costAB, costBA) - costSeparate;

          if (!bestPair || deltaCost < bestPair.deltaCost) {
            bestPair = { aIdx: a, bIdx: b, mergedOrder, deltaCost };
          }
        }
      }

      if (!bestPair) break;

      const target = activeClusters[bestPair.aIdx];
      const absorbed = activeClusters[bestPair.bIdx];
      target.nodes = bestPair.mergedOrder;
      target.weightKg += absorbed.weightKg;
      activeClusters.splice(bestPair.bIdx, 1);
    }

    // Stage 3: Split largest clusters when extra vehicles are available
    while (
      activeClusters.length < drivers.length &&
      activeClusters.some((c) => c.nodes.length >= 2)
    ) {
      let splitIdx = -1;
      let bestScore = -1;

      activeClusters.forEach((c, idx) => {
        if (c.nodes.length < 2) return;
        const score =
          (balanceStores ? c.nodes.length * 900 : c.nodes.length * 250) +
          c.weightKg;
        if (score > bestScore) {
          bestScore = score;
          splitIdx = idx;
        }
      });

      if (splitIdx < 0) break;

      const clusterToSplit = activeClusters[splitIdx];
      const sortedNodes = [...clusterToSplit.nodes].sort((n1, n2) => {
        const p1 = profiles[n1];
        const p2 = profiles[n2];
        if (!enforceRegion) {
          return p1.bearingDeg - p2.bearingDeg;
        }
        if (p1.macroGroup === 'metro' && p2.macroGroup === 'metro') {
          return p1.bearingDeg - p2.bearingDeg;
        }
        return p1.distanceFromDepotKm - p2.distanceFromDepotKm;
      });

      const mid = Math.ceil(sortedNodes.length / 2);
      const firstHalf = sortedNodes.slice(0, mid);
      const secondHalf = sortedNodes.slice(mid);

      activeClusters.splice(
        splitIdx,
        1,
        {
          nodes: firstHalf,
          weightKg: firstHalf.reduce((s, n) => s + items[n].weightKg, 0),
        },
        {
          nodes: secondHalf,
          weightKg: secondHalf.reduce((s, n) => s + items[n].weightKg, 0),
        }
      );
    }

    const clusterPriority = (c: InternalCluster): number => {
      if (!enforceRegion) {
        return c.weightKg + c.nodes.length * 100;
      }
      const hasPeripheral = c.nodes.some(
        (idx) => profiles[idx].macroGroup !== 'metro'
      );
      const maxDist = Math.max(
        ...c.nodes.map((idx) => profiles[idx].distanceFromDepotKm)
      );
      return (hasPeripheral ? 100000 : 0) + (maxDist > 90 ? 20000 : 0) + c.weightKg;
    };

    activeClusters.sort((a, b) => clusterPriority(b) - clusterPriority(a));

    const bins: VehicleBin[] = drivers.map((driver) => ({
      rowId: driver.rowId,
      driverId: driver.driverId ?? null,
      capacityKg: this.normalizeCapacityKg(driver.truckWeightTons),
      usedKg: 0,
      route: [],
    }));

    const unassignedNodes: number[] = [];

    for (const cluster of activeClusters) {
      const emptyFittingBins = bins.filter(
        (b) => b.route.length === 0 && b.capacityKg >= cluster.weightKg
      );

      if (emptyFittingBins.length > 0) {
        let bestBin = emptyFittingBins[0];
        let bestAffinity = Number.NEGATIVE_INFINITY;

        for (const bin of emptyFittingBins) {
          const habitualMatches = useHabitual
            ? cluster.nodes.filter(
                (idx) =>
                  bin.driverId && items[idx].habitualDriverId === bin.driverId
              ).length
            : 0;
          const capSlackScore =
            -Math.abs(bin.capacityKg - cluster.weightKg) * 0.0001;
          const affinity = habitualMatches * 65 + capSlackScore;
          if (affinity > bestAffinity) {
            bestAffinity = affinity;
            bestBin = bin;
          }
        }

        bestBin.route = [...cluster.nodes];
        bestBin.usedKg = cluster.weightKg;
      } else {
        unassignedNodes.push(...cluster.nodes);
      }
    }

    unassignedNodes.sort((a, b) => {
      if (enforceRegion) {
        const pA = profiles[a].macroGroup !== 'metro' ? 1 : 0;
        const pB = profiles[b].macroGroup !== 'metro' ? 1 : 0;
        if (pA !== pB) return pB - pA;
      }
      return items[b].weightKg - items[a].weightKg;
    });

    for (const nodeIdx of unassignedNodes) {
      const weight = items[nodeIdx].weightKg;
      const fitting = bins.filter((b) => b.usedKg + weight <= b.capacityKg);
      const pool = fitting.length > 0 ? fitting : bins;

      let chosenBin = pool[0];
      let chosenPos = 0;
      let bestCostDelta = Number.POSITIVE_INFINITY;

      for (const bin of pool) {
        const { pos, delta } = this.findBestInsertionInBin(
          bin,
          nodeIdx,
          input,
          profiles,
          receivingMinutes
        );
        const overloadPenalty =
          bin.usedKg + weight > bin.capacityKg
            ? (bin.usedKg + weight - bin.capacityKg) * 4.0
            : 0;
        const totalDelta = delta + overloadPenalty;
        if (totalDelta < bestCostDelta) {
          bestCostDelta = totalDelta;
          chosenBin = bin;
          chosenPos = pos;
        }
      }

      chosenBin.route.splice(chosenPos, 0, nodeIdx);
      chosenBin.usedKg += weight;
    }

    return bins;
  }

  /**
   * Dedicated rebalancing pass when `balanceStoresAcrossDrivers` is enabled:
   * prevents extreme distributions (such as 15 stores on one driver and 1 store on another)
   * by transferring compatible boundary stops from overcrowded vehicles to underloaded vehicles
   * while strictly respecting truck weight capacity and avoiding cross-Serra corridor violations.
   */
  private rebalanceExtremeStopCounts(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>
  ): void {
    const { items } = input;
    if (bins.length < 2 || items.length < 3) return;

    const avgStops = items.length / bins.length;
    const minTarget =
      avgStops >= 2.1 ? Math.max(2, Math.floor(avgStops) - 1) : 1;
    const maxTarget = Math.ceil(avgStops) + 1;
    const enforceRegion = input.keepSameRegion !== false;

    let guard = 0;
    while (guard < 35) {
      guard += 1;

      const maxLen = Math.max(...bins.map((b) => b.route.length));
      const minLen = Math.min(...bins.map((b) => b.route.length));
      const hasOvercrowded = maxLen > maxTarget;
      const hasStarved = minLen < minTarget && maxLen >= minLen + 2;
      const hasWideSpread = maxLen - minLen >= 4;

      if (!hasOvercrowded && !hasStarved && !hasWideSpread) {
        break;
      }

      let bestTransfer: {
        donor: VehicleBin;
        donorPos: number;
        receiver: VehicleBin;
        receiverPos: number;
        transferPenalty: number;
      } | null = null;

      for (const donor of bins) {
        if (donor.route.length <= Math.max(2, minLen + 1)) continue;
        if (
          donor.route.length <= maxTarget &&
          minLen >= minTarget &&
          donor.route.length - minLen < 4
        ) {
          continue;
        }

        for (let pos = 0; pos < donor.route.length; pos += 1) {
          const node = donor.route[pos];
          const weight = items[node].weightKg;
          const donorWithout = [
            ...donor.route.slice(0, pos),
            ...donor.route.slice(pos + 1),
          ];
          const donorTravelSaved =
            this.computePureTravelCost(donor.route, input) -
            this.computePureTravelCost(donorWithout, input);

          for (const receiver of bins) {
            if (receiver === donor) continue;
            if (receiver.route.length >= donor.route.length - 1) continue;
            if (receiver.usedKg + weight > receiver.capacityKg) continue;

            if (enforceRegion && receiver.route.length > 0) {
              const worstRegPen = this.maxCrossClusterPenalty(
                [node],
                receiver.route,
                input,
                profiles
              );
              // Never cross extreme Serra / opposite-state barriers during balancing
              if (worstRegPen > MAX_REBALANCE_REGIONAL_PENALTY) {
                continue;
              }
            }

            const { pos: insertPos } = this.findBestInsertionInBin(
              receiver,
              node,
              input,
              profiles,
              receivingMinutes
            );
            const candidateReceiverRoute = [
              ...receiver.route.slice(0, insertPos),
              node,
              ...receiver.route.slice(insertPos),
            ];

            const receiverTravelAdded =
              this.computePureTravelCost(candidateReceiverRoute, input) -
              this.computePureTravelCost(receiver.route, input);
            const regionalAdded =
              this.computeRouteRegionalPenalty(
                candidateReceiverRoute,
                input,
                profiles
              ) -
              this.computeRouteRegionalPenalty(receiver.route, input, profiles);

            const spreadBonus = (donor.route.length - receiver.route.length) * 24;
            const transferPenalty =
              receiverTravelAdded -
              donorTravelSaved +
              regionalAdded * 0.85 -
              spreadBonus;

            if (
              !bestTransfer ||
              transferPenalty < bestTransfer.transferPenalty
            ) {
              bestTransfer = {
                donor,
                donorPos: pos,
                receiver,
                receiverPos: insertPos,
                transferPenalty,
              };
            }
          }
        }
      }

      if (!bestTransfer || bestTransfer.transferPenalty > 210) {
        break;
      }

      const [movedNode] = bestTransfer.donor.route.splice(
        bestTransfer.donorPos,
        1
      );
      const movedWeight = items[movedNode].weightKg;
      bestTransfer.donor.usedKg -= movedWeight;
      bestTransfer.receiver.route.splice(
        bestTransfer.receiverPos,
        0,
        movedNode
      );
      bestTransfer.receiver.usedKg += movedWeight;
    }
  }

  private refineWithCrossVehicleMovesAndSwaps(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>,
    effort: ThinkingEffortLevel,
    deadlineMs: number
  ): void {
    const { items } = input;
    if (bins.length < 2) return;

    const shouldKeepAllVehiclesActive =
      input.balanceStoresAcrossDrivers !== false && items.length >= bins.length;
    const maxGuard =
      effort === 1 ? 6 : effort === 2 ? 16 : effort === 3 ? 28 : 42;
    let improved = true;
    let guard = 0;

    while (improved && guard < maxGuard && Date.now() < deadlineMs) {
      improved = false;
      guard += 1;

      // 1. Relocate single delivery from bin A to bin B
      for (const binA of bins) {
        if (binA.route.length === 0) continue;
        if (shouldKeepAllVehiclesActive && binA.route.length <= 1) continue;

        for (let posA = 0; posA < binA.route.length; posA += 1) {
          const node = binA.route[posA];
          const weight = items[node].weightKg;
          const costBeforeA = this.computeBinRouteCost(
            binA.route,
            binA.driverId,
            input,
            profiles,
            receivingMinutes
          );
          const routeWithoutA = [
            ...binA.route.slice(0, posA),
            ...binA.route.slice(posA + 1),
          ];
          const costAfterA = this.computeBinRouteCost(
            routeWithoutA,
            binA.driverId,
            input,
            profiles,
            receivingMinutes
          );
          const savingInA = costBeforeA - costAfterA;

          let bestTarget: { bin: VehicleBin; pos: number; gain: number } | null =
            null;

          for (const binB of bins) {
            if (binB === binA) continue;
            if (binB.usedKg + weight > binB.capacityKg) continue;

            const { pos, delta } = this.findBestInsertionInBin(
              binB,
              node,
              input,
              profiles,
              receivingMinutes
            );
            const netGain = savingInA - delta;
            if (netGain > 0.25 && (!bestTarget || netGain > bestTarget.gain)) {
              bestTarget = { bin: binB, pos, gain: netGain };
            }
          }

          if (bestTarget) {
            binA.route = routeWithoutA;
            binA.usedKg -= weight;
            bestTarget.bin.route.splice(bestTarget.pos, 0, node);
            bestTarget.bin.usedKg += weight;
            improved = true;
            break;
          }
        }
        if (improved) break;
      }

      if (improved) continue;

      // 2. Pairwise 1-for-1 swap across vehicles
      for (let a = 0; a < bins.length - 1; a += 1) {
        const binA = bins[a];
        if (binA.route.length === 0) continue;

        for (let b = a + 1; b < bins.length; b += 1) {
          const binB = bins[b];
          if (binB.route.length === 0) continue;

          const baseCost =
            this.computeBinRouteCost(
              binA.route,
              binA.driverId,
              input,
              profiles,
              receivingMinutes
            ) +
            this.computeBinRouteCost(
              binB.route,
              binB.driverId,
              input,
              profiles,
              receivingMinutes
            );

          for (let i = 0; i < binA.route.length; i += 1) {
            const nodeA = binA.route[i];
            const weightA = items[nodeA].weightKg;

            for (let j = 0; j < binB.route.length; j += 1) {
              const nodeB = binB.route[j];
              const weightB = items[nodeB].weightKg;

              const nextUsedA = binA.usedKg - weightA + weightB;
              const nextUsedB = binB.usedKg - weightB + weightA;
              if (nextUsedA > binA.capacityKg || nextUsedB > binB.capacityKg) {
                continue;
              }

              const nextRouteA = [...binA.route];
              nextRouteA[i] = nodeB;
              const nextRouteB = [...binB.route];
              nextRouteB[j] = nodeA;

              const swappedCost =
                this.computeBinRouteCost(
                  nextRouteA,
                  binA.driverId,
                  input,
                  profiles,
                  receivingMinutes
                ) +
                this.computeBinRouteCost(
                  nextRouteB,
                  binB.driverId,
                  input,
                  profiles,
                  receivingMinutes
                );

              if (swappedCost + 0.25 < baseCost) {
                binA.route = nextRouteA;
                binA.usedKg = nextUsedA;
                binB.route = nextRouteB;
                binB.usedKg = nextUsedB;
                improved = true;
                break;
              }
            }
            if (improved) break;
          }
          if (improved) break;
        }
        if (improved) break;
      }

      if (improved) continue;

      // 3. 1-for-2 swap (enabled at effort >= 3)
      if (
        effort >= 3 &&
        this.tryOneForTwoRegionalSwap(bins, input, profiles, receivingMinutes)
      ) {
        improved = true;
      }
    }
  }

  private tryOneForTwoRegionalSwap(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>
  ): boolean {
    const { items } = input;

    for (const binA of bins) {
      if (binA.route.length < 2) continue;
      const penA = this.computeRouteRegionalPenalty(binA.route, input, profiles);

      for (const binB of bins) {
        if (binB === binA || binB.route.length < 2) continue;
        const penB = this.computeRouteRegionalPenalty(binB.route, input, profiles);
        const imbalanced = Math.abs(binA.route.length - binB.route.length) >= 3;
        if (penA < 60 && penB < 60 && !imbalanced) continue;

        const baseCost =
          this.computeBinRouteCost(
            binA.route,
            binA.driverId,
            input,
            profiles,
            receivingMinutes
          ) +
          this.computeBinRouteCost(
            binB.route,
            binB.driverId,
            input,
            profiles,
            receivingMinutes
          );

        for (let i = 0; i < binA.route.length; i += 1) {
          const nodeA = binA.route[i];
          const wA = items[nodeA].weightKg;

          for (let j1 = 0; j1 < binB.route.length - 1; j1 += 1) {
            for (let j2 = j1 + 1; j2 < binB.route.length; j2 += 1) {
              const nB1 = binB.route[j1];
              const nB2 = binB.route[j2];
              const wB = items[nB1].weightKg + items[nB2].weightKg;

              const nextUsedA = binA.usedKg - wA + wB;
              const nextUsedB = binB.usedKg - wB + wA;
              if (nextUsedA > binA.capacityKg || nextUsedB > binB.capacityKg) {
                continue;
              }

              const nextRouteA = [
                ...binA.route.slice(0, i),
                nB1,
                nB2,
                ...binA.route.slice(i + 1),
              ];
              const nextRouteB = binB.route.filter(
                (_, idx) => idx !== j1 && idx !== j2
              );
              nextRouteB.splice(j1, 0, nodeA);

              const nextCost =
                this.computeBinRouteCost(
                  nextRouteA,
                  binA.driverId,
                  input,
                  profiles,
                  receivingMinutes
                ) +
                this.computeBinRouteCost(
                  nextRouteB,
                  binB.driverId,
                  input,
                  profiles,
                  receivingMinutes
                );

              if (nextCost + 4 < baseCost) {
                binA.route = nextRouteA;
                binA.usedKg = nextUsedA;
                binB.route = nextRouteB;
                binB.usedKg = nextUsedB;
                return true;
              }
            }
          }
        }
      }
    }

    return false;
  }

  private optimizeBinSequence(
    bin: VehicleBin,
    input: FleetClusteringInput,
    receivingMinutes: ReadonlyArray<number | null>,
    effort: ThinkingEffortLevel
  ): void {
    if (bin.route.length < 2) return;

    const evalSeq = (seq: ReadonlyArray<number>): number =>
      this.computePureTravelCost(seq, input) +
      this.computeRouteTimeWindowPenalty(seq, input, receivingMinutes);

    let improved = true;
    let guard = 0;
    const maxGuard = effort <= 1 ? 6 : 22;

    while (improved && guard < maxGuard) {
      improved = false;
      guard += 1;

      let bestCost = evalSeq(bin.route);

      // 1. Single-stop Or-opt relocation (essential for moving early-opening stores forward)
      if (effort >= 2) {
        for (let from = 0; from < bin.route.length; from += 1) {
          const node = bin.route[from];
          const without = [
            ...bin.route.slice(0, from),
            ...bin.route.slice(from + 1),
          ];
          for (let to = 0; to <= without.length; to += 1) {
            if (to === from) continue;
            const candidate = [
              ...without.slice(0, to),
              node,
              ...without.slice(to),
            ];
            const candidateCost = evalSeq(candidate);
            if (candidateCost + 0.05 < bestCost) {
              bin.route = candidate;
              bestCost = candidateCost;
              improved = true;
              break;
            }
          }
          if (improved) break;
        }
      }

      if (improved || bin.route.length < 3) continue;

      // 2. Directed 2-opt segment reversal
      for (let i = 0; i < bin.route.length - 1; i += 1) {
        for (let k = i + 1; k < bin.route.length; k += 1) {
          const reversed = [
            ...bin.route.slice(0, i),
            ...bin.route.slice(i, k + 1).reverse(),
            ...bin.route.slice(k + 1),
          ];
          const candidateCost = evalSeq(reversed);
          if (candidateCost + 0.05 < bestCost) {
            bin.route = reversed;
            bestCost = candidateCost;
            improved = true;
          }
        }
      }
    }
  }

  private findBestInsertionInBin(
    bin: VehicleBin,
    nodeIdx: number,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>
  ): { pos: number; delta: number } {
    const baseCost = this.computeBinRouteCost(
      bin.route,
      bin.driverId,
      input,
      profiles,
      receivingMinutes
    );
    let bestPos = 0;
    let bestDelta = Number.POSITIVE_INFINITY;

    for (let pos = 0; pos <= bin.route.length; pos += 1) {
      const candidate = [
        ...bin.route.slice(0, pos),
        nodeIdx,
        ...bin.route.slice(pos),
      ];
      const delta =
        this.computeBinRouteCost(
          candidate,
          bin.driverId,
          input,
          profiles,
          receivingMinutes
        ) - baseCost;
      if (delta < bestDelta) {
        bestDelta = delta;
        bestPos = pos;
      }
    }

    return { pos: bestPos, delta: bestDelta };
  }

  private maxCrossClusterPenalty(
    nodesA: ReadonlyArray<number>,
    nodesB: ReadonlyArray<number>,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): number {
    let maxPenalty = 0;
    for (const a of nodesA) {
      for (const b of nodesB) {
        const p = this.getPairRegionalPenalty(a, b, input, profiles);
        if (p > maxPenalty) maxPenalty = p;
      }
    }
    return maxPenalty;
  }

  private computeBinRouteCost(
    route: ReadonlyArray<number>,
    driverId: string | null,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>,
    receivingMinutes: ReadonlyArray<number | null>
  ): number {
    if (route.length === 0) {
      return this.computeWorkloadBalancePenalty(0, input);
    }

    let cost = this.computePureTravelCost(route, input);
    cost += this.computeRouteRegionalPenalty(route, input, profiles);
    cost += this.computeWorkloadBalancePenalty(route.length, input);
    cost += this.computeRouteTimeWindowPenalty(route, input, receivingMinutes);

    if (input.preferHabitualDriver !== false && driverId) {
      for (const idx of route) {
        const habitual = input.items[idx].habitualDriverId;
        if (habitual && habitual === driverId) {
          cost -= 42;
        }
      }
    }

    if (input.learnFromHistory !== false) {
      if (
        (input.historicalCoOccurrence || input.historicalPairAffinities) &&
        route.length >= 2
      ) {
        let coAffinitySum = 0;
        for (let i = 0; i < route.length - 1; i += 1) {
          for (let j = i + 1; j < route.length; j += 1) {
            coAffinitySum += this.getHistoricalPairAffinity(
              input.items[route[i]].storeId,
              input.items[route[j]].storeId,
              input
            );
          }
        }
        cost -= Math.min(190, coAffinitySum * 24);
      }
    }

    return cost;
  }

  private computeWorkloadBalancePenalty(
    stopCount: number,
    input: FleetClusteringInput
  ): number {
    if (input.balanceStoresAcrossDrivers === false) {
      return 0;
    }
    if (input.drivers.length < 2 || input.items.length < 2) {
      return 0;
    }

    const avgStops = input.items.length / input.drivers.length;
    if (stopCount === 0) {
      return input.items.length >= input.drivers.length ? 360 : 0;
    }

    const minComfortable =
      avgStops >= 2.1 ? Math.max(2, Math.floor(avgStops) - 1) : 1;
    const maxComfortable = Math.ceil(avgStops) + 1;

    let penalty = Math.abs(stopCount - avgStops) * 14;
    if (stopCount < minComfortable) {
      const deficit = minComfortable - stopCount;
      penalty += deficit * (140 + deficit * 55);
    } else if (stopCount > maxComfortable) {
      const excess = stopCount - maxComfortable;
      penalty += excess * (130 + excess * 55);
    }

    return penalty;
  }

  private computeRouteTimeWindowPenalty(
    route: ReadonlyArray<number>,
    input: FleetClusteringInput,
    receivingMinutes: ReadonlyArray<number | null>
  ): number {
    if (input.respectReceivingHours === false || route.length === 0) {
      return 0;
    }

    const departure = input.departureMinutes ?? 360;
    const unloading = input.unloadingMinutesPerStore ?? 25;
    let currentMinutes = departure;
    let prevMatrixIdx = 0;
    let waitPenalty = 0;
    let inversionMinutes = 0;

    for (let pos = 0; pos < route.length; pos += 1) {
      const itemIdx = route[pos];
      const currMatrixIdx = itemIdx + 1;
      currentMinutes +=
        input.matrixWithDepot.durationsMinutes[prevMatrixIdx]?.[
          currMatrixIdx
        ] ?? 0;

      const opensAt = receivingMinutes[itemIdx];
      const waitMin =
        opensAt !== null && currentMinutes < opensAt
          ? opensAt - currentMinutes
          : 0;
      waitPenalty += waitMin * 0.9;

      if (opensAt !== null) {
        for (let prevPos = 0; prevPos < pos; prevPos += 1) {
          const prevOpens = receivingMinutes[route[prevPos]];
          if (prevOpens !== null && prevOpens > opensAt) {
            inversionMinutes += prevOpens - opensAt;
          }
        }
      }

      currentMinutes += waitMin + unloading;
      prevMatrixIdx = currMatrixIdx;
    }

    return waitPenalty + inversionMinutes * 0.95;
  }

  private computePureTravelCost(
    route: ReadonlyArray<number>,
    input: FleetClusteringInput
  ): number {
    if (route.length === 0) return 0;
    let cost = this.legCost(0, route[0] + 1, input);
    for (let i = 0; i < route.length - 1; i += 1) {
      cost += this.legCost(route[i] + 1, route[i + 1] + 1, input);
    }
    cost += this.legCost(route[route.length - 1] + 1, 0, input);
    return cost;
  }

  private computeRouteRegionalPenalty(
    route: ReadonlyArray<number>,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): number {
    if (input.keepSameRegion === false || route.length <= 1) return 0;

    let maxPairPenalty = 0;
    let adjacentPenaltySum = 0;

    for (let i = 0; i < route.length; i += 1) {
      for (let j = i + 1; j < route.length; j += 1) {
        const p = this.getPairRegionalPenalty(
          route[i],
          route[j],
          input,
          profiles
        );
        if (p > maxPairPenalty) maxPairPenalty = p;
        if (j === i + 1) adjacentPenaltySum += p;
      }
    }

    return maxPairPenalty + adjacentPenaltySum * 0.45;
  }

  private legCost(
    fromMatrixIdx: number,
    toMatrixIdx: number,
    input: FleetClusteringInput
  ): number {
    if (fromMatrixIdx === toMatrixIdx) return 0;

    const km =
      input.matrixWithDepot.distancesKm[fromMatrixIdx]?.[toMatrixIdx] ?? 0;
    const minutes =
      input.matrixWithDepot.durationsMinutes[fromMatrixIdx]?.[toMatrixIdx] ?? 0;
    const lights = this.estimateMatrixLights(
      fromMatrixIdx,
      toMatrixIdx,
      km,
      minutes,
      input
    );
    const kmPerLiter = input.truckKmPerLiter > 0 ? input.truckKmPerLiter : 3.5;
    const urbanSlowMin = Math.max(0, minutes - (km / 58) * 60);
    const diesel =
      (km / kmPerLiter + lights * 0.055 + urbanSlowMin * 0.025) *
      input.dieselPricePerLiter;

    switch (input.priority) {
      case 'shortest':
        return km;
      case 'fastest':
        return minutes;
      case 'cheapest':
        return diesel;
      case 'fewest-lights':
        return lights * 2.5 + km * 0.015;
      case 'balanced':
      default:
        return diesel + minutes * 0.32 + lights * 0.22;
    }
  }

  private estimateMatrixLights(
    fromMatrixIdx: number,
    toMatrixIdx: number,
    km: number,
    minutes: number,
    input: FleetClusteringInput
  ): number {
    const matrixVal =
      input.matrixWithDepot.trafficLights?.[fromMatrixIdx]?.[toMatrixIdx];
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

  private parseAllReceivingMinutes(
    items: ReadonlyArray<FleetDeliveryItemInput>
  ): ReadonlyArray<number | null> {
    return items.map((item) => {
      if (!item.receivingStartTime) return null;
      const [h, m] = item.receivingStartTime.split(':').map(Number);
      return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
    });
  }

  private normalizeCapacityKg(rawValue: number): number {
    if (!Number.isFinite(rawValue) || rawValue <= 0) return 2000;
    return rawValue <= 100 ? Math.round(rawValue * 1000) : Math.round(rawValue);
  }
}
