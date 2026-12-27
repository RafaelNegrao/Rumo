import { OptimizationPriority } from '../../core/events/AppEvents';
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
  readonly refinementPasses?: number;
  readonly keepSameRegion?: boolean;
  readonly respectReceivingHours?: boolean;
  readonly learnFromHistory?: boolean;
  readonly historicalCoOccurrence?: HistoricalCoOccurrenceMatrix;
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

const EXPRESSWAY_REFERENCE_KMH = 65;
const STRICT_PURE_CORRIDOR_MAX_PENALTY = 45;
const GASKELL_LAMBDA = 1.65;

export class PairwiseFleetClusterer {
  private readonly corridorClassifier = new RegionalCorridorClassifier();

  public buildOptimalAssignments(
    input: FleetClusteringInput
  ): FleetRowAssignment[] {
    const { drivers, items } = input;
    if (drivers.length === 0 || items.length === 0) {
      return drivers.map((d) => ({ rowId: d.rowId, itemIds: [] }));
    }

    const profiles = this.buildProfiles(input);
    const bins = this.buildRegionalClustersAndAssignBins(input, profiles);

    const passes = Math.max(1, Math.min(8, input.refinementPasses ?? 3));
    for (let pass = 0; pass < passes; pass += 1) {
      this.refineWithCrossVehicleMovesAndSwaps(bins, input, profiles);
      for (const bin of bins) {
        this.optimizeBinSequence2Opt(bin, input);
      }
    }

    return bins.map((bin) => ({
      rowId: bin.rowId,
      itemIds: bin.route.map((idx) => items[idx].itemId),
    }));
  }

  public refineExistingAssignments(
    rawAssignments: ReadonlyArray<FleetRowAssignment>,
    input: FleetClusteringInput
  ): FleetRowAssignment[] {
    const { drivers, items } = input;
    const profiles = this.buildProfiles(input);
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

    const passes = Math.max(1, Math.min(8, input.refinementPasses ?? 3));
    for (let pass = 0; pass < passes; pass += 1) {
      this.refineWithCrossVehicleMovesAndSwaps(bins, input, profiles);
      for (const bin of bins) {
        this.optimizeBinSequence2Opt(bin, input);
      }
    }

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
          profiles
        ) +
        overloadKg * 3.5;
    }

    return total;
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

  private buildRegionalClustersAndAssignBins(
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): VehicleBin[] {
    const { drivers, items } = input;
    const m = items.length;
    const capacities = drivers
      .map((d) => this.normalizeCapacityKg(d.truckWeightTons))
      .sort((a, b) => a - b);
    const medianCapacity =
      capacities[Math.floor(capacities.length / 2)] ?? 2000;
    const maxVehicleCapacity = capacities[capacities.length - 1] ?? 2000;

    const clusters: Array<InternalCluster | null> = items.map((item, idx) => ({
      nodes: [idx],
      weightKg: item.weightKg,
    }));
    const clusterOfNode = items.map((_, idx) => idx);

    // Stage 1: Parametrized Yellow-Gaskell Savings strictly within compatible corridors
    const savings: Array<{ i: number; j: number; saving: number }> = [];
    for (let i = 0; i < m; i += 1) {
      for (let j = 0; j < m; j += 1) {
        if (i === j) continue;
        const c0i = this.legCost(0, i + 1, input);
        const cj0 = this.legCost(j + 1, 0, input);
        const cij = this.legCost(i + 1, j + 1, input);
        const roadKm = input.matrixWithDepot.distancesKm[i + 1]?.[j + 1] ?? 0;
        const enforceRegion = input.keepSameRegion !== false;
        const penalty = enforceRegion
          ? this.corridorClassifier.computePairIncompatibilityPenalty(
              profiles[i],
              profiles[j],
              roadKm
            )
          : 0;
        if (enforceRegion && penalty > STRICT_PURE_CORRIDOR_MAX_PENALTY) {
          continue;
        }

        const sameCorridorBonus =
          enforceRegion && profiles[i].corridorId === profiles[j].corridorId
            ? 28
            : 0;
        const useHistory = input.learnFromHistory !== false;
        const sameHabitualBonus =
          useHistory &&
          items[i].habitualDriverId &&
          items[i].habitualDriverId === items[j].habitualDriverId
            ? 3.5
            : 0;
        const historyAffinity =
          useHistory && input.historicalCoOccurrence
            ? input.historicalCoOccurrence.getPairAffinity(
                items[i].storeId,
                items[j].storeId
              )
            : 0;
        const historyBonus = historyAffinity * 18;

        const saving =
          c0i +
          cj0 -
          GASKELL_LAMBDA * cij -
          penalty +
          sameCorridorBonus +
          sameHabitualBonus +
          historyBonus;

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

      if (
        input.keepSameRegion !== false &&
        this.maxCrossClusterPenalty(clusterA.nodes, clusterB.nodes, input, profiles) >
          STRICT_PURE_CORRIDOR_MAX_PENALTY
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

    let activeClusters: InternalCluster[] = clusters.filter(
      (c): c is InternalCluster => c !== null
    );

    // Stage 2 (Low-vehicle exception): If we have more regional clusters than available trucks,
    // merge the most geographically compatible clusters first while respecting vehicle capacity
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
            this.computeBinRouteCost(cA.nodes, null, input, profiles) +
            this.computeBinRouteCost(cB.nodes, null, input, profiles);

          const candidateAB = [...cA.nodes, ...cB.nodes];
          const candidateBA = [...cB.nodes, ...cA.nodes];
          const costAB = this.computeBinRouteCost(
            candidateAB,
            null,
            input,
            profiles
          );
          const costBA = this.computeBinRouteCost(
            candidateBA,
            null,
            input,
            profiles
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

    // Stage 3 (Extra vehicles available): Split largest single-region clusters cleanly along
    // radial/angular progression so extra trucks split heavy corridors instead of mixing regions
    while (
      activeClusters.length < drivers.length &&
      activeClusters.some((c) => c.nodes.length >= 2)
    ) {
      let splitIdx = -1;
      let bestScore = -1;

      activeClusters.forEach((c, idx) => {
        if (c.nodes.length < 2) return;
        // Prioritize splitting overcrowded clusters (e.g. 8 stops) before smaller ones (e.g. 3 stops)
        const score = c.nodes.length * 600 + c.weightKg;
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

    // Peripheral corridors claim dedicated trucks FIRST; Metro acts as the elastic central buffer
    const clusterPriority = (c: InternalCluster): number => {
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
          const habitualMatches = cluster.nodes.filter(
            (idx) =>
              bin.driverId && items[idx].habitualDriverId === bin.driverId
          ).length;
          const capSlackScore =
            -Math.abs(bin.capacityKg - cluster.weightKg) * 0.0001;
          const affinity = habitualMatches * 10 + capSlackScore;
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

    // Place peripheral unassigned nodes BEFORE metro buffer nodes so peripheral overflow
    // never gets forced into an incompatible interior/coastal truck due to tight capacity
    unassignedNodes.sort((a, b) => {
      const pA = profiles[a].macroGroup !== 'metro' ? 1 : 0;
      const pB = profiles[b].macroGroup !== 'metro' ? 1 : 0;
      if (pA !== pB) return pB - pA;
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
          profiles
        );
        const overloadPenalty =
          bin.usedKg + weight > bin.capacityKg
            ? (bin.usedKg + weight - bin.capacityKg) * 3.5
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

  private refineWithCrossVehicleMovesAndSwaps(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): void {
    const { items } = input;
    if (bins.length < 2) return;

    const shouldKeepAllVehiclesActive = items.length >= bins.length;
    let improved = true;
    let guard = 0;

    while (improved && guard < 40) {
      improved = false;
      guard += 1;

      // 1. Relocate single delivery from bin A to bin B when regional + road cost drops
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
            profiles
          );
          const routeWithoutA = [
            ...binA.route.slice(0, posA),
            ...binA.route.slice(posA + 1),
          ];
          const costAfterA = this.computeBinRouteCost(
            routeWithoutA,
            binA.driverId,
            input,
            profiles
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
              profiles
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

      // 2. Pairwise 1-for-1 swap across vehicles (strongly expels out-of-region outliers)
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
              profiles
            ) +
            this.computeBinRouteCost(
              binB.route,
              binB.driverId,
              input,
              profiles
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
                  profiles
                ) +
                this.computeBinRouteCost(
                  nextRouteB,
                  binB.driverId,
                  input,
                  profiles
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

      // 3. 1-for-2 swap to untangle tight-capacity regional outliers (e.g. 1 heavy store <-> 2 lighter stores)
      if (this.tryOneForTwoRegionalSwap(bins, input, profiles)) {
        improved = true;
      }
    }
  }

  private tryOneForTwoRegionalSwap(
    bins: VehicleBin[],
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): boolean {
    const { items } = input;

    for (const binA of bins) {
      if (binA.route.length < 2) continue;
      const penA = this.computeRouteRegionalPenalty(binA.route, input, profiles);

      for (const binB of bins) {
        if (binB === binA || binB.route.length < 2) continue;
        const penB = this.computeRouteRegionalPenalty(binB.route, input, profiles);
        if (penA < 60 && penB < 60) continue;

        const baseCost =
          this.computeBinRouteCost(binA.route, binA.driverId, input, profiles) +
          this.computeBinRouteCost(binB.route, binB.driverId, input, profiles);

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
                  profiles
                ) +
                this.computeBinRouteCost(
                  nextRouteB,
                  binB.driverId,
                  input,
                  profiles
                );

              if (nextCost + 5 < baseCost) {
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

  private optimizeBinSequence2Opt(
    bin: VehicleBin,
    input: FleetClusteringInput
  ): void {
    if (bin.route.length < 3) return;
    let improved = true;
    let guard = 0;

    while (improved && guard < 20) {
      improved = false;
      guard += 1;

      let bestCost = this.computePureTravelCost(bin.route, input);
      for (let i = 0; i < bin.route.length - 1; i += 1) {
        for (let k = i + 1; k < bin.route.length; k += 1) {
          const reversed = [
            ...bin.route.slice(0, i),
            ...bin.route.slice(i, k + 1).reverse(),
            ...bin.route.slice(k + 1),
          ];
          const candidateCost = this.computePureTravelCost(reversed, input);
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
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): { pos: number; delta: number } {
    const baseCost = this.computeBinRouteCost(
      bin.route,
      bin.driverId,
      input,
      profiles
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
        this.computeBinRouteCost(candidate, bin.driverId, input, profiles) -
        baseCost;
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
        const roadKm = input.matrixWithDepot.distancesKm[a + 1]?.[b + 1] ?? 0;
        const p = this.corridorClassifier.computePairIncompatibilityPenalty(
          profiles[a],
          profiles[b],
          roadKm
        );
        if (p > maxPenalty) maxPenalty = p;
      }
    }
    return maxPenalty;
  }

  private computeBinRouteCost(
    route: ReadonlyArray<number>,
    driverId: string | null,
    input: FleetClusteringInput,
    profiles: ReadonlyArray<StoreCorridorProfile>
  ): number {
    if (route.length === 0) return 0;

    let cost = this.computePureTravelCost(route, input);
    cost += this.computeRouteRegionalPenalty(route, input, profiles);
    cost += this.computeWorkloadBalancePenalty(route.length, input);

    if (input.learnFromHistory !== false) {
      for (const idx of route) {
        const habitual = input.items[idx].habitualDriverId;
        if (habitual && driverId && habitual === driverId) {
          cost -= 2.2;
        }
      }

      if (input.historicalCoOccurrence && route.length >= 2) {
        let coAffinitySum = 0;
        for (let i = 0; i < route.length - 1; i += 1) {
          for (let j = i + 1; j < route.length; j += 1) {
            coAffinitySum += input.historicalCoOccurrence.getPairAffinity(
              input.items[route[i]].storeId,
              input.items[route[j]].storeId
            );
          }
        }
        // Cap reward so history strongly guides grouping without overriding regional barriers
        cost -= Math.min(95, coAffinitySum * 8.5);
      }
    }

    return cost;
  }

  /**
   * Soft workload balance penalty that discourages 1-stop orphan trucks and overcrowded
   * 8+ stop trucks within compatible regions, while remaining strictly smaller than
   * cross-region barriers so it never mixes incompatible corridors (e.g. Campinas + Ubatuba).
   */
  private computeWorkloadBalancePenalty(
    stopCount: number,
    input: FleetClusteringInput
  ): number {
    if (input.drivers.length < 2 || input.items.length < 3 || stopCount === 0) {
      return 0;
    }

    const avgStops = input.items.length / input.drivers.length;
    const minComfortable = Math.max(2, Math.floor(avgStops) - 1);
    const maxComfortable = Math.ceil(avgStops) + 1;

    let penalty = 0;
    if (avgStops >= 2.2 && stopCount < minComfortable) {
      const deficit = minComfortable - stopCount;
      penalty += deficit * 52;
    } else if (stopCount > maxComfortable) {
      const excess = stopCount - maxComfortable;
      penalty += excess * 42;
    }

    return penalty;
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
        const a = route[i];
        const b = route[j];
        const roadKm = input.matrixWithDepot.distancesKm[a + 1]?.[b + 1] ?? 0;
        const p = this.corridorClassifier.computePairIncompatibilityPenalty(
          profiles[a],
          profiles[b],
          roadKm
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
    const freeFlowMinutes = (km / EXPRESSWAY_REFERENCE_KMH) * 60;
    const urbanDelay = Math.max(0, minutes - freeFlowMinutes);
    const lights = urbanDelay * 1.35 + km * 0.45;
    const kmPerLiter = input.truckKmPerLiter > 0 ? input.truckKmPerLiter : 3.5;
    const diesel =
      (km / kmPerLiter + lights * 0.032) * input.dieselPricePerLiter;

    switch (input.priority) {
      case 'shortest':
        return km;
      case 'fastest':
        return minutes;
      case 'cheapest':
        return diesel;
      case 'fewest-lights':
        return lights + km * 0.05;
      case 'balanced':
      default:
        return diesel + minutes * 0.12;
    }
  }

  private normalizeCapacityKg(rawValue: number): number {
    if (!Number.isFinite(rawValue) || rawValue <= 0) return 2000;
    return rawValue <= 100 ? Math.round(rawValue * 1000) : Math.round(rawValue);
  }
}
