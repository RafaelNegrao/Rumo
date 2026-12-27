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
  1: { label: 'Rápido', hint: 'Resposta imediata com 1 ciclo de refinamento' },
  2: { label: 'Leve', hint: 'Equilíbrio ágil com 2 ciclos de otimização' },
  3: { label: 'Balanceado', hint: 'Padrão · 3 ciclos + raciocínio médio da IA' },
  4: { label: 'Profundo', hint: '5 ciclos + análise estendida de rotas' },
  5: { label: 'Máximo', hint: '8 ciclos + raciocínio máximo da IA (8.192 tokens)' },
};
