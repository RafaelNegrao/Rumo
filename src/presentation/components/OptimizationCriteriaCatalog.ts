import {
  OptimizationPriority,
  ThinkingEffortLevel,
} from '../../core/events/AppEvents';

export const PRIORITY_OPTIONS: ReadonlyArray<{
  value: OptimizationPriority;
  label: string;
}> = [
  { value: 'balanced', label: 'Melhor rota' },
  { value: 'shortest', label: 'Menor rota (km)' },
  { value: 'cheapest', label: 'Menor valor (R$)' },
  { value: 'fewest-lights', label: 'Menos semáforos' },
  { value: 'fastest', label: 'Mais rápida (tempo)' },
];

export const THINKING_LEVEL_META: Record<
  ThinkingEffortLevel,
  { label: string; hint: string }
> = {
  1: { label: 'Rápido', hint: 'Heurística rápida local (1 passe, sem espera de IA)' },
  2: { label: 'Leve', hint: '2 passes + IA ágil e trocas diretas' },
  3: { label: 'Balanceado', hint: 'Padrão · múltiplas sementes + IA (2.048 tokens)' },
  4: { label: 'Profundo', hint: '4 estratégias + busca LNS + IA profunda (4.096 tokens)' },
  5: { label: 'Máximo', hint: '7 estratégias + LNS intensivo + IA máxima (8.192 tokens)' },
};
