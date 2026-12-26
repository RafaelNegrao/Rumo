import { OptimizationPriority } from '../../core/events/AppEvents';
import {
  FleetDeliveryItemInput,
  FleetDriverInput,
  FleetRowAssignment,
} from '../../domain/interfaces/IFleetOptimizer';
import { PairwiseMatrix } from '../../domain/interfaces/IRoutingProvider';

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
}

interface VehicleBin {
  readonly rowId: string;
  readonly driverId: string | null;
  readonly capacityKg: number;
  usedKg: number;
  /** Indices into `items` (0 .. M-1) */
  route: number[];
}

const EXPRESSWAY_REFERENCE_KMH = 65;
const STOP_IMBALANCE_PENALTY = 14;

export class PairwiseFleetClusterer {
  public buildOptimalAssignments(
    input: FleetClusteringInput
  ): FleetRowAssignment[] {
    const { drivers, items } = input;
    if (drivers.length === 0 || items.length === 0) {
      return drivers.map((d) => ({ rowId: d.rowId, itemIds: [] }));
    }

    const bins = this.buildClarkeWrightBins(input);
    this.refineWithCrossVehicleMovesAndSwaps(bins, input);
    this.balanceStopsAcrossBins(bins, input);
    this.refineWithCrossVehicleMovesAndSwaps(bins, input);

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

    this.refineWithCrossVehicleMovesAndSwaps(bins, input);
    this.balanceStopsAcrossBins(bins, input);
    this.refineWithCrossVehicleMovesAndSwaps(bins, input);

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
    const indexByItemId = new Map(items.map((item, idx) => [item.itemId, idx]));
    const counts: number[] = [];
    let total = 0;

    for (const driver of drivers) {
      const found = assignments.find((a) => a.rowId === driver.rowId);
      const route = (found?.itemIds ?? [])
        .map((id) => indexByItemId.get(id))
        .filter((idx): idx is number => idx !== undefined);

      counts.push(route.length);
      const usedKg = route.reduce((sum, idx) => sum + items[idx].weightKg, 0);
      const capKg = this.normalizeCapacityKg(driver.truckWeightTons);
      const overloadKg = Math.max(0, usedKg - capKg);

      total +=
        this.computeBinRouteCost(route, driver.driverId ?? null, input) +
        overloadKg * 2;
    }

    if (counts.length >= 2) {
      const spread = Math.max(...counts) - Math.min(...counts);
      if (spread > 1) {
        total += (spread - 1) * STOP_IMBALANCE_PENALTY;
      }
    }

    return total;
  }

  private buildClarkeWrightBins(input: FleetClusteringInput): VehicleBin[] {
    const { drivers, items } = input;
    const m = items.length;
    const maxVehicleCapacity = Math.max(
      ...drivers.map((d) => this.normalizeCapacityKg(d.truckWeightTons))
    );

    interface Cluster {
      nodes: number[];
      weightKg: number;
    }

    const clusters: Array<Cluster | null> = items.map((item, idx) => ({
      nodes: [idx],
      weightKg: item.weightKg,
    }));
    const clusterOfNode = items.map((_, idx) => idx);

    // Compute Clarke-Wright pairwise savings S(i, j) = c(0, i) + c(0, j) - c(i, j) for ALL pairs (i, j)
    const savings: Array<{ i: number; j: number; saving: number }> = [];
    for (let i = 0; i < m; i += 1) {
      for (let j = 0; j < m; j += 1) {
        if (i === j) continue;
        const c0i = this.legCost(0, i + 1, input);
        const cj0 = this.legCost(j + 1, 0, input);
        const cij = this.legCost(i + 1, j + 1, input);

        const sameHabitualBonus =
          items[i].habitualDriverId &&
          items[i].habitualDriverId === items[j].habitualDriverId
            ? 3.5
            : 0;

        savings.push({
          i,
          j,
          saving: cj0 + c0i - cij + sameHabitualBonus,
        });
      }
    }

    savings.sort((a, b) => b.saving - a.saving);

    let activeClusterCount = m;
    for (const pair of savings) {
      if (activeClusterCount <= drivers.length && pair.saving <= 0) {
        break;
      }

      const cIdxA = clusterOfNode[pair.i];
      const cIdxB = clusterOfNode[pair.j];
      if (cIdxA === cIdxB) continue;

      const clusterA = clusters[cIdxA];
      const clusterB = clusters[cIdxB];
      if (!clusterA || !clusterB) continue;

      // Clarke-Wright merges tail of A with head of B
      const isTailOfA = clusterA.nodes[clusterA.nodes.length - 1] === pair.i;
      const isHeadOfB = clusterB.nodes[0] === pair.j;
      if (!isTailOfA || !isHeadOfB) continue;

      if (clusterA.weightKg + clusterB.weightKg > maxVehicleCapacity) {
        continue;
      }

      if (activeClusterCount <= drivers.length) {
        continue;
      }

      clusterA.nodes.push(...clusterB.nodes);
      clusterA.weightKg += clusterB.weightKg;
      for (const node of clusterB.nodes) {
        clusterOfNode[node] = cIdxA;
      }
      clusters[cIdxB] = null;
      activeClusterCount -= 1;
    }

    const survivingClusters = clusters
      .filter((c): c is Cluster => c !== null)
      .sort((a, b) => b.weightKg - a.weightKg);

    const bins: VehicleBin[] = drivers.map((driver) => ({
      rowId: driver.rowId,
      driverId: driver.driverId ?? null,
      capacityKg: this.normalizeCapacityKg(driver.truckWeightTons),
      usedKg: 0,
      route: [],
    }));

    const unassignedNodes: number[] = [];

    // Match largest clusters to best fitting/habitual vehicles first
    for (const cluster of survivingClusters) {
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
          const capSlackScore = -Math.abs(bin.capacityKg - cluster.weightKg) * 0.0001;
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

    // Insert any remaining nodes by lowest actual pairwise insertion delta across all fitting vehicles
    unassignedNodes.sort((a, b) => items[b].weightKg - items[a].weightKg);

    for (const nodeIdx of unassignedNodes) {
      const weight = items[nodeIdx].weightKg;
      const fitting = bins.filter((b) => b.usedKg + weight <= b.capacityKg);
      const pool = fitting.length > 0 ? fitting : bins;

      let chosenBin = pool[0];
      let chosenPos = 0;
      let bestCostDelta = Number.POSITIVE_INFINITY;

      for (const bin of pool) {
        const { pos, delta } = this.findBestInsertionInBin(bin, nodeIdx, input);
        const overloadPenalty =
          bin.usedKg + weight > bin.capacityKg
            ? (bin.usedKg + weight - bin.capacityKg) * 2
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
    input: FleetClusteringInput
  ): void {
    const { items } = input;
    if (bins.length < 2) return;

    let improved = true;
    let guard = 0;

    while (improved && guard < 35) {
      improved = false;
      guard += 1;

      // 1. Relocate single delivery from bin A to bin B when pairwise road cost drops
      for (const binA of bins) {
        if (binA.route.length === 0) continue;

        for (let posA = 0; posA < binA.route.length; posA += 1) {
          const node = binA.route[posA];
          const weight = items[node].weightKg;
          const costBeforeA = this.computeBinRouteCost(
            binA.route,
            binA.driverId,
            input
          );
          const routeWithoutA = [
            ...binA.route.slice(0, posA),
            ...binA.route.slice(posA + 1),
          ];
          const costAfterA = this.computeBinRouteCost(
            routeWithoutA,
            binA.driverId,
            input
          );
          const savingInA = costBeforeA - costAfterA;

          let bestTarget: { bin: VehicleBin; pos: number; gain: number } | null =
            null;

          for (const binB of bins) {
            if (binB === binA) continue;
            if (binB.usedKg + weight > binB.capacityKg) continue;

            // Never increase stop-count imbalance beyond a fair split (e.g. 9 vs 1)
            const currentSpread = binA.route.length - binB.route.length;
            const nextSpread = binB.route.length + 1 - (binA.route.length - 1);
            if (nextSpread > 1 && nextSpread > currentSpread) {
              continue;
            }

            const { pos, delta } = this.findBestInsertionInBin(
              binB,
              node,
              input
            );
            const netGain = savingInA - delta;
            if (netGain > 0.05 && (!bestTarget || netGain > bestTarget.gain)) {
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

      // 2. Pairwise 1-for-1 swap across vehicles (comparing every cross-vehicle pair mutually)
      for (let a = 0; a < bins.length - 1; a += 1) {
        const binA = bins[a];
        if (binA.route.length === 0) continue;

        for (let b = a + 1; b < bins.length; b += 1) {
          const binB = bins[b];
          if (binB.route.length === 0) continue;

          const baseCost =
            this.computeBinRouteCost(binA.route, binA.driverId, input) +
            this.computeBinRouteCost(binB.route, binB.driverId, input);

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
                this.computeBinRouteCost(nextRouteA, binA.driverId, input) +
                this.computeBinRouteCost(nextRouteB, binB.driverId, input);

              if (swappedCost + 0.05 < baseCost) {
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
    }
  }

  private findBestInsertionInBin(
    bin: VehicleBin,
    nodeIdx: number,
    input: FleetClusteringInput
  ): { pos: number; delta: number } {
    const baseCost = this.computeBinRouteCost(bin.route, bin.driverId, input);
    let bestPos = 0;
    let bestDelta = Number.POSITIVE_INFINITY;

    for (let pos = 0; pos <= bin.route.length; pos += 1) {
      const candidate = [
        ...bin.route.slice(0, pos),
        nodeIdx,
        ...bin.route.slice(pos),
      ];
      const delta =
        this.computeBinRouteCost(candidate, bin.driverId, input) - baseCost;
      if (delta < bestDelta) {
        bestDelta = delta;
        bestPos = pos;
      }
    }

    return { pos: bestPos, delta: bestDelta };
  }

  private balanceStopsAcrossBins(
    bins: VehicleBin[],
    input: FleetClusteringInput
  ): void {
    const { items } = input;
    if (bins.length < 2) return;

    const maxGuard = items.length * 2;
    let guard = 0;

    while (guard < maxGuard) {
      guard += 1;

      const sorted = [...bins].sort((a, b) => a.route.length - b.route.length);
      const lightest = sorted[0];
      const heaviest = sorted[sorted.length - 1];

      if (heaviest.route.length - lightest.route.length <= 1) {
        break;
      }

      let bestMove: {
        fromBin: VehicleBin;
        toBin: VehicleBin;
        fromPos: number;
        toPos: number;
        netCost: number;
      } | null = null;

      for (const fromBin of bins) {
        if (fromBin.route.length < heaviest.route.length - 0) {
          continue;
        }

        const costBeforeFrom = this.computeBinRouteCost(
          fromBin.route,
          fromBin.driverId,
          input
        );

        for (let fromPos = 0; fromPos < fromBin.route.length; fromPos += 1) {
          const node = fromBin.route[fromPos];
          const weight = items[node].weightKg;
          const routeWithout = [
            ...fromBin.route.slice(0, fromPos),
            ...fromBin.route.slice(fromPos + 1),
          ];
          const savingFrom =
            costBeforeFrom -
            this.computeBinRouteCost(routeWithout, fromBin.driverId, input);

          for (const toBin of bins) {
            if (toBin === fromBin) continue;
            if (fromBin.route.length - toBin.route.length <= 1) continue;
            if (toBin.usedKg + weight > toBin.capacityKg) continue;

            const { pos: toPos, delta: costTo } = this.findBestInsertionInBin(
              toBin,
              node,
              input
            );
            const netCost = costTo - savingFrom;

            if (!bestMove || netCost < bestMove.netCost) {
              bestMove = { fromBin, toBin, fromPos, toPos, netCost };
            }
          }
        }
      }

      if (!bestMove) break;

      const [movedNode] = bestMove.fromBin.route.splice(bestMove.fromPos, 1);
      const movedWeight = items[movedNode].weightKg;
      bestMove.fromBin.usedKg -= movedWeight;
      bestMove.toBin.route.splice(bestMove.toPos, 0, movedNode);
      bestMove.toBin.usedKg += movedWeight;
    }
  }

  private computeBinRouteCost(
    route: ReadonlyArray<number>,
    driverId: string | null,
    input: FleetClusteringInput
  ): number {
    if (route.length === 0) return 0;

    let cost = this.legCost(0, route[0] + 1, input);
    for (let i = 0; i < route.length - 1; i += 1) {
      cost += this.legCost(route[i] + 1, route[i + 1] + 1, input);
    }
    cost += this.legCost(route[route.length - 1] + 1, 0, input);

    // Reward habitual driver affinity gently so habitual matches win when geographically reasonable
    for (const idx of route) {
      const habitual = input.items[idx].habitualDriverId;
      if (habitual && driverId && habitual === driverId) {
        cost -= 2.2;
      }
    }

    return cost;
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
