import { OptimizationPriority, RouteTrialEntry } from '../core/events/AppEvents';

const BALANCED_TIME_WEIGHT_PER_MINUTE = 0.32;
const BALANCED_LIGHTS_WEIGHT = 0.22;
const SCORE_TIE_EPSILON = 0.05;

export class RouteTrialEvaluator {
  public evaluate(
    trials: ReadonlyArray<RouteTrialEntry>,
    priority: OptimizationPriority = 'balanced'
  ): RouteTrialEntry[] {
    if (trials.length === 0) return [];

    const ranked = [...trials].sort((a, b) => this.compareTrials(a, b, priority));
    const best = ranked[0];
    const others = ranked.slice(1);
    const reason = this.buildBestReason(best, others, priority);

    return ranked.map((trial, index) => ({
      ...trial,
      isBest: index === 0,
      bestReason: index === 0 ? reason : undefined,
    }));
  }

  public scoreOf(
    trial: RouteTrialEntry,
    priority: OptimizationPriority = 'balanced'
  ): number {
    const waitMinutes = trial.totalWaitMinutes ?? 0;
    const inversionMinutes = trial.openingInversionMinutes ?? 0;

    switch (priority) {
      case 'shortest':
        return (
          trial.totalDistanceKm +
          waitMinutes * 0.75 +
          inversionMinutes * 0.95
        );
      case 'cheapest':
        return (
          trial.estimatedDieselCost +
          waitMinutes * 0.85 +
          inversionMinutes * 1.05
        );
      case 'fewest-lights':
        return (
          trial.estimatedTrafficLights * 2.5 +
          trial.totalDistanceKm * 0.015 +
          waitMinutes * 0.95 +
          inversionMinutes * 1.15
        );
      case 'fastest':
        return (
          trial.estimatedDurationMinutes +
          waitMinutes * 0.35 +
          inversionMinutes * 1.25
        );
      case 'balanced':
      default:
        return (
          trial.estimatedDieselCost +
          trial.estimatedDurationMinutes * BALANCED_TIME_WEIGHT_PER_MINUTE +
          trial.estimatedTrafficLights * BALANCED_LIGHTS_WEIGHT +
          waitMinutes * 0.85 +
          inversionMinutes * 1.15
        );
    }
  }

  private compareTrials(
    a: RouteTrialEntry,
    b: RouteTrialEntry,
    priority: OptimizationPriority
  ): number {
    const scoreDiff = this.scoreOf(a, priority) - this.scoreOf(b, priority);
    if (Math.abs(scoreDiff) > SCORE_TIE_EPSILON) {
      return scoreDiff;
    }

    const kmDiff = a.totalDistanceKm - b.totalDistanceKm;
    if (Math.abs(kmDiff) > 0.05) {
      return kmDiff;
    }

    return a.estimatedDurationMinutes - b.estimatedDurationMinutes;
  }

  private buildBestReason(
    best: RouteTrialEntry,
    others: ReadonlyArray<RouteTrialEntry>,
    priority: OptimizationPriority
  ): string {
    if (others.length === 0) {
      return 'Todas as estratégias convergiram para esta ordem';
    }

    const runnerUp = others[0];
    const savedKm = runnerUp.totalDistanceKm - best.totalDistanceKm;
    const savedDiesel = runnerUp.estimatedDieselCost - best.estimatedDieselCost;
    const savedMin = Math.round(
      runnerUp.estimatedDurationMinutes - best.estimatedDurationMinutes
    );
    const savedLights =
      runnerUp.estimatedTrafficLights - best.estimatedTrafficLights;
    const savedWait = Math.round(
      (runnerUp.totalWaitMinutes ?? 0) - (best.totalWaitMinutes ?? 0)
    );

    const parts: string[] = [];
    if (savedWait >= 5) parts.push(`-${savedWait} min espera`);
    if (savedKm >= 0.2) parts.push(`-${savedKm.toFixed(1)} km`);
    if (savedDiesel >= 0.5) {
      parts.push(`-R$ ${savedDiesel.toFixed(2).replace('.', ',')}`);
    }
    if (savedMin >= 2 && savedWait < 5) parts.push(`-${savedMin} min`);
    if (savedLights >= 1) parts.push(`-${savedLights} faróis`);

    const headline = this.resolveHeadline(best, others, priority);
    return parts.length > 0 ? `${headline} (${parts.join(' · ')})` : headline;
  }

  private resolveHeadline(
    best: RouteTrialEntry,
    others: ReadonlyArray<RouteTrialEntry>,
    priority: OptimizationPriority
  ): string {
    if (priority === 'shortest') return 'Menor distância (km)';
    if (priority === 'cheapest') return 'Menor custo de diesel';
    if (priority === 'fewest-lights') return 'Menos semáforos';
    if (priority === 'fastest') return 'Menor tempo total';

    const minKm = Math.min(best.totalDistanceKm, ...others.map((o) => o.totalDistanceKm));
    const minDiesel = Math.min(
      best.estimatedDieselCost,
      ...others.map((o) => o.estimatedDieselCost)
    );
    const minTime = Math.min(
      best.estimatedDurationMinutes,
      ...others.map((o) => o.estimatedDurationMinutes)
    );

    if (
      best.totalDistanceKm <= minKm + 0.05 &&
      best.estimatedDieselCost <= minDiesel + 0.05
    ) {
      return best.estimatedDurationMinutes <= minTime + 1
        ? 'Menor km, diesel e tempo'
        : 'Menor km e diesel';
    }
    if (best.estimatedDieselCost <= minDiesel + 0.05) {
      return 'Menor custo de diesel';
    }
    if (best.estimatedDurationMinutes <= minTime + 1) {
      return 'Mais rápida e menos trânsito';
    }
    return 'Melhor equilíbrio geral';
  }
}
