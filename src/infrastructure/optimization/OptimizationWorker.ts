import { FleetRowAssignment } from '../../domain/interfaces/IFleetOptimizer';
import {
  FleetClusteringInput,
  PairwiseFleetClusterer,
} from './PairwiseFleetClusterer';
import {
  PairwiseCandidateSolution,
  PairwiseMatrixRouteSolver,
  PairwiseSolverInput,
} from './PairwiseMatrixRouteSolver';

export type WorkerFleetInput = Omit<
  FleetClusteringInput,
  'historicalCoOccurrence'
>;

export type OptimizationWorkerRequest =
  | { id: number; type: 'fleet:build'; input: WorkerFleetInput }
  | {
      id: number;
      type: 'fleet:refine';
      rawAssignments: ReadonlyArray<FleetRowAssignment>;
      input: WorkerFleetInput;
    }
  | {
      id: number;
      type: 'fleet:evaluate';
      assignments: ReadonlyArray<FleetRowAssignment>;
      input: WorkerFleetInput;
    }
  | {
      id: number;
      type: 'route:solve-candidates';
      input: PairwiseSolverInput;
    };

export type OptimizationWorkerResponse =
  | {
      id: number;
      ok: true;
      result: FleetRowAssignment[] | number | PairwiseCandidateSolution[];
    }
  | { id: number; ok: false; error: string };

const clusterer = new PairwiseFleetClusterer();
const solver = new PairwiseMatrixRouteSolver();

self.onmessage = (event: MessageEvent<OptimizationWorkerRequest>): void => {
  const msg = event.data;
  try {
    let result: FleetRowAssignment[] | number | PairwiseCandidateSolution[];
    switch (msg.type) {
      case 'fleet:build':
        result = clusterer.buildOptimalAssignments(msg.input);
        break;
      case 'fleet:refine':
        result = clusterer.refineExistingAssignments(
          msg.rawAssignments,
          msg.input
        );
        break;
      case 'fleet:evaluate':
        result = clusterer.evaluateTotalFleetCost(msg.assignments, msg.input);
        break;
      case 'route:solve-candidates':
        result = solver.solveCandidates(msg.input);
        break;
    }
    const response: OptimizationWorkerResponse = {
      id: msg.id,
      ok: true,
      result,
    };
    self.postMessage(response);
  } catch (err) {
    const response: OptimizationWorkerResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker optimization error',
    };
    self.postMessage(response);
  }
};
