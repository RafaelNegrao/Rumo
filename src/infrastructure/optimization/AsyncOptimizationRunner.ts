import { FleetRowAssignment } from '../../domain/interfaces/IFleetOptimizer';
import {
  OptimizationWorkerRequest,
  OptimizationWorkerResponse,
  WorkerFleetInput,
} from './OptimizationWorker';
import { PairwiseFleetClusterer } from './PairwiseFleetClusterer';
import {
  PairwiseCandidateSolution,
  PairwiseMatrixRouteSolver,
  PairwiseSolverInput,
} from './PairwiseMatrixRouteSolver';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

export class AsyncOptimizationRunner {
  private worker: Worker | null = null;
  private workerDisabled = false;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly fallbackClusterer = new PairwiseFleetClusterer();
  private readonly fallbackSolver = new PairwiseMatrixRouteSolver();

  public async buildOptimalFleetAssignments(
    input: WorkerFleetInput
  ): Promise<FleetRowAssignment[]> {
    const worker = this.getOrCreateWorker();
    if (!worker) {
      return this.fallbackClusterer.buildOptimalAssignments(input);
    }
    return this.dispatch<FleetRowAssignment[]>(worker, {
      id: this.nextRequestId++,
      type: 'fleet:build',
      input,
    });
  }

  public async refineFleetAssignments(
    rawAssignments: ReadonlyArray<FleetRowAssignment>,
    input: WorkerFleetInput
  ): Promise<FleetRowAssignment[]> {
    const worker = this.getOrCreateWorker();
    if (!worker) {
      return this.fallbackClusterer.refineExistingAssignments(
        rawAssignments,
        input
      );
    }
    return this.dispatch<FleetRowAssignment[]>(worker, {
      id: this.nextRequestId++,
      type: 'fleet:refine',
      rawAssignments,
      input,
    });
  }

  public async evaluateFleetCost(
    assignments: ReadonlyArray<FleetRowAssignment>,
    input: WorkerFleetInput
  ): Promise<number> {
    const worker = this.getOrCreateWorker();
    if (!worker) {
      return this.fallbackClusterer.evaluateTotalFleetCost(assignments, input);
    }
    return this.dispatch<number>(worker, {
      id: this.nextRequestId++,
      type: 'fleet:evaluate',
      assignments,
      input,
    });
  }

  public async solveRouteCandidates(
    input: PairwiseSolverInput
  ): Promise<PairwiseCandidateSolution[]> {
    const worker = this.getOrCreateWorker();
    if (!worker) {
      return this.fallbackSolver.solveCandidates(input);
    }
    return this.dispatch<PairwiseCandidateSolution[]>(worker, {
      id: this.nextRequestId++,
      type: 'route:solve-candidates',
      input,
    });
  }

  private getOrCreateWorker(): Worker | null {
    if (this.workerDisabled || typeof Worker === 'undefined') {
      return null;
    }
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(
        new URL('./OptimizationWorker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (event: MessageEvent<OptimizationWorkerResponse>) => {
        const msg = event.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error));
        }
      };
      worker.onerror = () => {
        this.workerDisabled = true;
        this.worker?.terminate();
        this.worker = null;
        this.pending.forEach((entry) =>
          entry.reject(new Error('Optimization worker failed'))
        );
        this.pending.clear();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  private dispatch<T>(
    worker: Worker,
    request: OptimizationWorkerRequest
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(request.id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        worker.postMessage(request);
      } catch (err) {
        this.pending.delete(request.id);
        reject(err);
      }
    });
  }
}
