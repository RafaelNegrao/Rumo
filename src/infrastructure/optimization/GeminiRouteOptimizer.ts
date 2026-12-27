import { ThinkingEffortLevel } from '../../core/events/AppEvents';
import {
  FleetDeliveryItemInput,
  FleetDriverInput,
  FleetOptimizationOptions,
  FleetOptimizationResult,
  FleetRowAssignment,
  IFleetOptimizer,
} from '../../domain/interfaces/IFleetOptimizer';
import {
  IRouteOptimizer,
  OptimizationContext,
  OptimizationResult,
} from '../../domain/interfaces/IRouteOptimizer';
import { Coordinate } from '../../domain/models/Coordinate';
import { Waypoint } from '../../domain/models/Waypoint';
import { RegionalCorridorClassifier } from '../../domain/services/RegionalCorridorClassifier';
import { AiFallbackChain } from '../ai/AiFallbackChain';
import { GroqJsonClient } from './GroqJsonClient';

interface GeminiContentPart {
  text?: string;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiContentPart[];
    };
  }>;
}

interface SingleRouteAiPayload {
  orderedIds?: string[];
}

interface FleetAiPayload {
  assignments?: Array<{
    rowId?: string;
    itemIds?: string[];
  }>;
}

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const THINKING_BUDGET_BY_LEVEL: Record<ThinkingEffortLevel, number> = {
  1: 0,
  2: 512,
  3: 2048,
  4: 4096,
  5: 8192,
};

const MAX_FLEET_AI_ITEMS = 95;

export class GeminiRouteOptimizer implements IRouteOptimizer, IFleetOptimizer {
  private readonly groqClient = new GroqJsonClient();
  private readonly corridorClassifier = new RegionalCorridorClassifier();
  private thinkingEffort: ThinkingEffortLevel = 3;

  constructor(
    private readonly fallbackChain: AiFallbackChain,
    private readonly fallbackOptimizer: IRouteOptimizer
  ) {}

  public setThinkingEffort(level: ThinkingEffortLevel): void {
    this.thinkingEffort = level;
  }

  public async optimize(
    waypoints: ReadonlyArray<Waypoint>,
    context?: OptimizationContext
  ): Promise<OptimizationResult> {
    if (waypoints.length <= 2) {
      return { orderedWaypoints: [...waypoints], distanceSavedKm: 0 };
    }

    if (!this.fallbackChain.hasAnyProvider() || this.thinkingEffort === 1) {
      return this.fallbackOptimizer.optimize(waypoints, context);
    }

    try {
      const prompt = this.buildSingleRoutePrompt(waypoints, context);
      const parsed = await this.callAiJson<SingleRouteAiPayload>(prompt);
      const orderedWaypoints = this.reconstructOrderedWaypoints(
        waypoints,
        parsed?.orderedIds
      );

      if (orderedWaypoints) {
        const originalDistance = this.calculateTotalDistance(waypoints);
        const optimizedDistance = this.calculateTotalDistance(orderedWaypoints);
        return {
          orderedWaypoints,
          distanceSavedKm: Math.max(0, originalDistance - optimizedDistance),
        };
      }
    } catch {
      // Fall back to local optimizer
    }

    return this.fallbackOptimizer.optimize(waypoints, context);
  }

  public async optimizeFleet(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    options?: FleetOptimizationOptions
  ): Promise<FleetOptimizationResult> {
    if (drivers.length === 0 || items.length === 0) {
      return {
        assignments: drivers.map((d) => ({
          rowId: d.rowId,
          itemIds: [...d.currentItemIds],
        })),
      };
    }

    const effort = options?.thinkingEffort ?? this.thinkingEffort;
    this.thinkingEffort = effort;

    let candidateAssignments: FleetRowAssignment[] | null = null;
    let usedGeminiOrder = false;

    if (
      effort >= 2 &&
      this.fallbackChain.hasAnyProvider() &&
      items.length <= MAX_FLEET_AI_ITEMS
    ) {
      try {
        const prompt = this.buildFleetPrompt(drivers, items, options);
        const parsed = await this.callAiJson<FleetAiPayload>(prompt);
        candidateAssignments = this.validateFleetAssignments(
          drivers,
          items,
          parsed?.assignments
        );
        usedGeminiOrder = candidateAssignments !== null;
      } catch {
        candidateAssignments = null;
      }
    }

    if (!candidateAssignments) {
      candidateAssignments = this.buildCapacityBalancedAssignments(
        drivers,
        items,
        options
      );
    }

    const balanced = this.enforceCapacityLimits(
      drivers,
      items,
      candidateAssignments
    );

    if (usedGeminiOrder && this.sameItemSets(candidateAssignments, balanced)) {
      return { assignments: balanced };
    }

    const ordered = await this.optimizeOrderWithinEachDriver(
      drivers,
      items,
      balanced,
      options
    );

    return { assignments: ordered };
  }

  private sameItemSets(
    before: ReadonlyArray<FleetRowAssignment>,
    after: ReadonlyArray<FleetRowAssignment>
  ): boolean {
    if (before.length !== after.length) return false;
    return before.every((b, idx) => {
      const a = after[idx];
      return (
        a &&
        b.rowId === a.rowId &&
        b.itemIds.length === a.itemIds.length &&
        b.itemIds.every((id, i) => id === a.itemIds[i])
      );
    });
  }

  private async callAiJson<T>(prompt: string): Promise<T | null> {
    const ordered = this.fallbackChain.getOrderedTargets(2);
    for (const { target, index } of ordered) {
      const apiKey = this.fallbackChain.getApiKey(target.provider);
      if (!apiKey) continue;
      try {
        const result =
          target.provider === 'groq'
            ? await this.groqClient.completeJson<T>(apiKey, target.model, prompt)
            : await this.callGeminiJson<T>(apiKey, target.model, prompt);
        if (result) {
          this.fallbackChain.markSuccess(index);
          return result;
        }
        this.fallbackChain.markFailure(index);
      } catch {
        this.fallbackChain.markFailure(index);
      }
    }
    return null;
  }

  private async callGeminiJson<T>(
    apiKey: string,
    model: string,
    prompt: string
  ): Promise<T | null> {
    const url = `${GEMINI_API_BASE}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const thinkingBudget = THINKING_BUDGET_BY_LEVEL[this.thinkingEffort] ?? 2048;
    const enrichedPrompt =
      this.thinkingEffort >= 4
        ? `${prompt}\n\nMODO DE OTIMIZAÇÃO PROFUNDA (nível ${this.thinkingEffort}/5): avalie cuidadosamente múltiplas permutações, corredores viários, retorno e janelas de recebimento para minimizar ao máximo distância, tempo e custo.`
        : prompt;

    const controller = new AbortController();
    const timeoutByLevel: Record<ThinkingEffortLevel, number> = {
      1: 5000,
      2: 8000,
      3: 10500,
      4: 13500,
      5: 16500,
    };
    const timeoutMs = timeoutByLevel[this.thinkingEffort] ?? 10500;
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: enrichedPrompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget },
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Gemini API status ${response.status}`);
      }

      const data = (await response.json()) as GeminiResponse;
      const rawText = this.extractResponseText(data);
      return rawText ? (JSON.parse(rawText) as T) : null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private buildFleetPrompt(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    options?: FleetOptimizationOptions
  ): string {
    const now = new Date();
    const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const priority = options?.priority ?? 'balanced';
    const keepSameRegion = options?.keepSameRegion !== false;
    const balanceStores = options?.balanceStoresAcrossDrivers !== false;
    const preferHabitualDriver = options?.preferHabitualDriver !== false;
    const respectReceivingHours = options?.respectReceivingHours !== false;
    const learnFromHistory = options?.learnFromHistory !== false;

    const priorityDescriptions: Record<string, string> = {
      balanced:
        'MELHOR ROTA EQUILIBRADA (equilíbrio entre diesel, tempo, semáforos e janela)',
      shortest:
        'MENOR DISTÂNCIA FÍSICA EM KM (priorize o caminho geograficamente mais curto, mesmo em vias urbanas)',
      cheapest:
        'MENOR CUSTO DE DIESEL EM R$ (evite desvios longos e evite para-e-anda pesado que gasta diesel)',
      'fewest-lights':
        'MENOS SEMÁFOROS / FARÓIS (priorize fortemente rodovias, marginais expressas e anéis viários evitando cruzar avenidas urbanas com muitos semáforos)',
      fastest:
        'MENOR TEMPO TOTAL DE OPERAÇÃO (priorize vias de alta velocidade e zero tempo parado esperando abertura)',
    };

    const vehicleSpecs = drivers.map((d) => ({
      rowId: d.rowId,
      driverId: d.driverId ?? null,
      motorista: d.driverName ?? 'Sem motorista definido',
      capacidadeMaximaKg: this.normalizeCapacityKg(d.truckWeightTons),
      saida: d.origin
        ? {
            local: d.origin.label,
            lat: Number(d.origin.lat.toFixed(5)),
            lng: Number(d.origin.lng.toFixed(5)),
          }
        : null,
    }));

    const firstOrigin = drivers.find((d) => d.origin)?.origin;
    const depot = firstOrigin
      ? { lat: firstOrigin.lat, lng: firstOrigin.lng }
      : {
          lat: items.reduce((s, i) => s + i.lat, 0) / Math.max(1, items.length),
          lng: items.reduce((s, i) => s + i.lng, 0) / Math.max(1, items.length),
        };

    const itemSpecs = items.map((s) => {
      const corridor = this.corridorClassifier.classify(s, depot);
      return {
        itemId: s.itemId,
        nome: s.name,
        regiaoCorredor: corridor.regionLabel,
        lat: Number(s.lat.toFixed(5)),
        lng: Number(s.lng.toFixed(5)),
        pesoKg: s.weightKg,
        ...(respectReceivingHours
          ? { recebeAPartirDas: s.receivingStartTime }
          : {}),
        ...(preferHabitualDriver
          ? {
              motoristaHabitualId: s.habitualDriverId ?? null,
              motoristaHabitual: s.habitualDriverName ?? null,
            }
          : {}),
        ...(learnFromHistory
          ? {
              paresFrequentesNoHistorico: s.historicalPartners ?? [],
            }
          : {}),
      };
    });

    const avgNum = items.length / Math.max(1, drivers.length);
    const minTarget = Math.max(1, Math.floor(avgNum) - 1);
    const maxTarget = Math.ceil(avgNum) + 1;
    const rules: string[] = [
      '1. CAPACIDADE DE CARGA (OBRIGATÓRIA): a soma de "pesoKg" em cada veículo NÃO pode ultrapassar "capacidadeMaximaKg".',
      `2. PRIORIDADE PRINCIPAL SELECIONADA NO MENU: ${priorityDescriptions[priority] ?? priorityDescriptions.balanced}.`,
      keepSameRegion
        ? '3. MANTER NA MESMA REGIÃO (ATIVO — CRÍTICO): mantenha cada veículo ESTRITAMENTE na mesma "regiaoCorredor". NUNCA misture Litoral (Ubatuba, Caraguá, Santos) com Interior/Vale do Paraíba (Campinas, Taubaté, Guaratinguetá, Bragança), e NUNCA misture corredores rodoviários opostos.'
        : '3. MANTER NA MESMA REGIÃO (DESATIVADO): ignore barreiras regionais e agrupe livremente pelo melhor ganho de distância/tempo/custo global.',
      balanceStores
        ? `4. BALANCEAR LOJAS POR MOTORISTA (ATIVO — OBRIGATÓRIO): média de ${avgNum.toFixed(1)} lojas/motorista (faixa alvo: ${minTarget} a ${maxTarget} lojas por carro). PROIBIDO concentrar muitas lojas leves em um motorista (ex.: 12–15 lojas) deixando outro com apenas 1 ou 2 lojas; divida corredores grandes equilibradamente entre os motoristas.`
        : '4. BALANCEAR LOJAS POR MOTORISTA (DESATIVADO): permitido concentrar várias lojas leves no mesmo caminhão se isso reduzir a quilometragem/custo total dentro do limite de peso.',
      respectReceivingHours
        ? '5. RESPEITAR HORÁRIO DAS LOJAS (ATIVO — OBRIGATÓRIO): dentro de cada veículo, ordene estritamente para atender PRIMEIRO quem abre mais cedo (ex.: 05:30 → 06:30 → 08:00) evitando espera e inversões de horário.'
        : '5. RESPEITAR HORÁRIO DAS LOJAS (DESATIVADO): ignore completamente o horário de abertura das lojas; ordene apenas pela melhor progressão geográfica/viária.',
      preferHabitualDriver
        ? '6. PRIORIZAR MOTORISTA HABITUAL (ATIVO): direcione cada entrega ao seu "motoristaHabitualId" sempre que esse motorista estiver na lista e a capacidade/região permitir.'
        : '6. MOTORISTA HABITUAL (DESATIVADO): distribua livremente sem prender lojas ao motorista habitual.',
      learnFromHistory
        ? '7. APRENDER COM O HISTÓRICO (ATIVO): priorize manter juntas no mesmo veículo as lojas listadas em "paresFrequentesNoHistorico".'
        : '7. APRENDER COM O HISTÓRICO (DESATIVADO): ignore pares frequentes de itinerários anteriores.',
      '8. SEQUÊNCIA CONTÍNUA: dentro de cada veículo, ordene as paradas sem zigue-zague. Cada "itemId" deve aparecer EXATAMENTE UMA VEZ.',
    ];

    return [
      'Você é um especialista sênior em roteirização e montagem de itinerários de distribuição logística no Brasil.',
      `Horário atual de referência (trânsito): ${currentTime}.`,
      'Monte o melhor itinerário possível obedecendo estritamente aos critérios configurados no menu:',
      ...rules,
      `Veículos: ${JSON.stringify(vehicleSpecs)}`,
      `Entregas: ${JSON.stringify(itemSpecs)}`,
      'Retorne APENAS JSON puro no formato: {"assignments":[{"rowId":"...","itemIds":["item-0","item-1"]}]}',
    ].join('\n');
  }

  private buildSingleRoutePrompt(
    waypoints: ReadonlyArray<Waypoint>,
    context?: OptimizationContext
  ): string {
    const origin = waypoints[0];
    const stops = waypoints.slice(1);
    const now = new Date();
    const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const priority = context?.priority ?? 'balanced';
    const respectHours = context?.respectReceivingHours !== false;

    const priorityInstruction: Record<string, string> = {
      balanced:
        'PRIORIDADE: Melhor equilíbrio geral entre custo de diesel, tempo total e fluidez viária.',
      shortest:
        'PRIORIDADE ESTRITA: Menor distância total em KM (minimize ao máximo a quilometragem física percorrida).',
      cheapest:
        'PRIORIDADE ESTRITA: Menor gasto de diesel em R$ (evite quilometragem extra e evite para-e-anda pesado).',
      'fewest-lights':
        'PRIORIDADE ESTRITA: Menos semáforos/faróis (prefira conexões por rodovias, marginais e vias expressas evitando cruzar centros urbanos semaforizados).',
      fastest:
        'PRIORIDADE ESTRITA: Menor tempo total de percurso e operação (prefira vias rápidas e evite espera).',
    };

    const hoursInstruction = respectHours
      ? 'REGRA DE HORÁRIO (ATIVA): respeite rigorosamente "recebeAPartirDas", visitando PRIMEIRO as lojas que abrem mais cedo (ex.: 05:30 antes de 07:00 antes de 08:30) para evitar espera e inversões.'
      : 'REGRA DE HORÁRIO (DESATIVADA): IGNORE horários de abertura das lojas; ordene puramente pela prioridade geográfica/viária.';

    const stopDescriptions = stops.map((wp) => ({
      id: wp.id,
      nome: wp.label,
      lat: Number(wp.coordinate.lat.toFixed(5)),
      lng: Number(wp.coordinate.lng.toFixed(5)),
      ...(respectHours
        ? { recebeAPartirDas: this.formatMinutes(wp.receivingStartMinutes) }
        : {}),
      distanciaDaOrigemKm: Number(
        origin.coordinate.distanceKmTo(wp.coordinate).toFixed(2)
      ),
    }));

    return [
      'Você é um motor especialista de roteirização de caminhões no Brasil.',
      `Horário de referência (trânsito): ${currentTime} | Capacidade: ${this.normalizeCapacityKg(context?.truckWeightTons ?? 23)} kg.`,
      `Origem fixa: ${origin.label} (${origin.coordinate.lat.toFixed(5)}, ${origin.coordinate.lng.toFixed(5)}).`,
      priorityInstruction[priority] ?? priorityInstruction.balanced,
      hoursInstruction,
      `Paradas: ${JSON.stringify(stopDescriptions)}`,
      'Retorne APENAS JSON puro no formato: {"orderedIds":["id1","id2"]}',
    ].join('\n');
  }

  private validateFleetAssignments(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    rawAssignments?: Array<{ rowId?: string; itemIds?: string[] }>
  ): FleetRowAssignment[] | null {
    if (!Array.isArray(rawAssignments)) return null;

    const validRowIds = new Set(drivers.map((d) => d.rowId));
    const validItemIds = new Set(items.map((item) => item.itemId));
    const assigned = new Set<string>();
    const mapByRow = new Map<string, string[]>();

    for (const entry of rawAssignments) {
      if (!entry.rowId || !validRowIds.has(entry.rowId)) continue;
      const cleanIds: string[] = [];
      for (const itemId of entry.itemIds ?? []) {
        if (validItemIds.has(itemId) && !assigned.has(itemId)) {
          assigned.add(itemId);
          cleanIds.push(itemId);
        }
      }
      mapByRow.set(entry.rowId, cleanIds);
    }

    // Re-attach any missing items to the vehicle with most remaining capacity
    if (assigned.size < validItemIds.size) {
      const missing = items.filter((i) => !assigned.has(i.itemId));
      if (missing.length > Math.ceil(items.length * 0.35)) {
        return null;
      }
      const itemMap = new Map(items.map((i) => [i.itemId, i]));
      for (const item of missing) {
        let bestRowId = drivers[0].rowId;
        let bestSpare = Number.NEGATIVE_INFINITY;
        for (const driver of drivers) {
          const cap = this.normalizeCapacityKg(driver.truckWeightTons);
          const used = (mapByRow.get(driver.rowId) ?? []).reduce(
            (sum, id) => sum + (itemMap.get(id)?.weightKg ?? 0),
            0
          );
          if (cap - used > bestSpare) {
            bestSpare = cap - used;
            bestRowId = driver.rowId;
          }
        }
        mapByRow.set(bestRowId, [...(mapByRow.get(bestRowId) ?? []), item.itemId]);
      }
    }

    return drivers.map((driver) => ({
      rowId: driver.rowId,
      itemIds: mapByRow.get(driver.rowId) ?? [],
    }));
  }

  private buildCapacityBalancedAssignments(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    options?: FleetOptimizationOptions
  ): FleetRowAssignment[] {
    const useHabitual = options?.preferHabitualDriver !== false;
    const balanceStores = options?.balanceStoresAcrossDrivers !== false;
    const avgStops = items.length / Math.max(1, drivers.length);
    const bins = drivers.map((driver) => ({
      rowId: driver.rowId,
      driverId: driver.driverId ?? null,
      capacityKg: this.normalizeCapacityKg(driver.truckWeightTons),
      usedKg: 0,
      origin: driver.origin
        ? new Coordinate(driver.origin.lat, driver.origin.lng)
        : null,
      items: [] as FleetDeliveryItemInput[],
    }));

    const sortedItems = [...items].sort((a, b) => b.weightKg - a.weightKg);

    for (const item of sortedItems) {
      const itemCoord = new Coordinate(item.lat, item.lng);
      const fittingBins = bins.filter(
        (bin) => bin.usedKg + item.weightKg <= bin.capacityKg
      );
      const pool = fittingBins.length > 0 ? fittingBins : bins;

      let chosen = pool[0];
      let bestScore = Number.POSITIVE_INFINITY;

      for (const bin of pool) {
        const refCoord = this.getBinCentroid(bin) ?? bin.origin;
        const distKm = refCoord ? refCoord.distanceKmTo(itemCoord) : 0;
        const habitualBonus =
          useHabitual &&
          item.habitualDriverId &&
          bin.driverId === item.habitualDriverId
            ? -36
            : 0;
        const stopCountPenalty = balanceStores
          ? Math.max(0, bin.items.length - Math.floor(avgStops)) * 28
          : 0;
        const overloadPenalty =
          bin.usedKg + item.weightKg > bin.capacityKg
            ? (bin.usedKg + item.weightKg - bin.capacityKg) * 0.5
            : 0;
        const score =
          distKm + overloadPenalty + habitualBonus + stopCountPenalty;
        if (score < bestScore) {
          bestScore = score;
          chosen = bin;
        }
      }

      chosen.items.push(item);
      chosen.usedKg += item.weightKg;
    }

    return bins.map((bin) => ({
      rowId: bin.rowId,
      itemIds: bin.items.map((i) => i.itemId),
    }));
  }

  private enforceCapacityLimits(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    assignments: FleetRowAssignment[]
  ): FleetRowAssignment[] {
    const itemMap = new Map(items.map((i) => [i.itemId, i]));
    const bins = drivers.map((driver) => {
      const found = assignments.find((a) => a.rowId === driver.rowId);
      const binItems = (found?.itemIds ?? [])
        .map((id) => itemMap.get(id))
        .filter((i): i is FleetDeliveryItemInput => Boolean(i));
      return {
        rowId: driver.rowId,
        capacityKg: this.normalizeCapacityKg(driver.truckWeightTons),
        origin: driver.origin
          ? new Coordinate(driver.origin.lat, driver.origin.lng)
          : null,
        items: binItems,
      };
    });

    const getUsedKg = (bin: (typeof bins)[number]): number =>
      bin.items.reduce((sum, item) => sum + item.weightKg, 0);

    let movedAny = true;
    let guard = 0;

    while (movedAny && guard < 40) {
      movedAny = false;
      guard++;

      for (const overloaded of bins) {
        while (getUsedKg(overloaded) > overloaded.capacityKg) {
          const excess = getUsedKg(overloaded) - overloaded.capacityKg;

          let bestMove: {
            itemIndex: number;
            targetBin: (typeof bins)[number];
            score: number;
          } | null = null;

          overloaded.items.forEach((item, itemIndex) => {
            if (item.weightKg <= 0) return;
            const itemCoord = new Coordinate(item.lat, item.lng);

            for (const target of bins) {
              if (target.rowId === overloaded.rowId) continue;
              const spare = target.capacityKg - getUsedKg(target);
              if (spare < item.weightKg) continue;

              const targetRef = this.getBinCentroid(target) ?? target.origin;
              const distKm = targetRef ? targetRef.distanceKmTo(itemCoord) : 0;
              const fitBonus = Math.abs(item.weightKg - excess) * 0.01;
              const score = distKm + fitBonus;

              if (!bestMove || score < bestMove.score) {
                bestMove = { itemIndex, targetBin: target, score };
              }
            }
          });

          if (!bestMove) break;

          const { itemIndex, targetBin } = bestMove as {
            itemIndex: number;
            targetBin: (typeof bins)[number];
            score: number;
          };
          const [movedItem] = overloaded.items.splice(itemIndex, 1);
          targetBin.items.push(movedItem);
          movedAny = true;
        }
      }
    }

    return bins.map((bin) => ({
      rowId: bin.rowId,
      itemIds: bin.items.map((i) => i.itemId),
    }));
  }

  private async optimizeOrderWithinEachDriver(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    assignments: FleetRowAssignment[],
    options?: FleetOptimizationOptions
  ): Promise<FleetRowAssignment[]> {
    const respectHours = options?.respectReceivingHours !== false;
    const itemMap = new Map(items.map((i) => [i.itemId, i]));
    const result: FleetRowAssignment[] = [];

    for (const assignment of assignments) {
      const driver = drivers.find((d) => d.rowId === assignment.rowId);
      const rowItems = assignment.itemIds
        .map((id) => itemMap.get(id))
        .filter((i): i is FleetDeliveryItemInput => Boolean(i));

      if (rowItems.length <= 1) {
        result.push(assignment);
        continue;
      }

      const stopWaypoints = rowItems.map(
        (item) =>
          new Waypoint(
            item.itemId,
            item.name,
            new Coordinate(item.lat, item.lng),
            respectHours ? this.parseReceivingMinutes(item.receivingStartTime) : null
          )
      );

      const input = driver?.origin
        ? [
            new Waypoint(
              'origin',
              driver.origin.label,
              new Coordinate(driver.origin.lat, driver.origin.lng)
            ),
            ...stopWaypoints,
          ]
        : stopWaypoints;

      const optimized = await this.fallbackOptimizer.optimize(input, {
        priority: options?.priority,
        respectReceivingHours: respectHours,
      });
      const ordered = driver?.origin
        ? optimized.orderedWaypoints.slice(1)
        : optimized.orderedWaypoints;

      result.push({
        rowId: assignment.rowId,
        itemIds: ordered.map((wp) => wp.id),
      });
    }

    return result;
  }

  private getBinCentroid(bin: {
    items: ReadonlyArray<FleetDeliveryItemInput>;
  }): Coordinate | null {
    if (bin.items.length === 0) return null;
    const sumLat = bin.items.reduce((s, i) => s + i.lat, 0);
    const sumLng = bin.items.reduce((s, i) => s + i.lng, 0);
    return new Coordinate(sumLat / bin.items.length, sumLng / bin.items.length);
  }

  private normalizeCapacityKg(rawValue: number): number {
    if (!Number.isFinite(rawValue) || rawValue <= 0) return 23000;
    return rawValue <= 100 ? Math.round(rawValue * 1000) : Math.round(rawValue);
  }

  private extractResponseText(data: GeminiResponse): string | null {
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    for (let i = parts.length - 1; i >= 0; i--) {
      if (parts[i].text?.trim()) {
        return parts[i].text!.trim();
      }
    }
    return null;
  }

  private reconstructOrderedWaypoints(
    waypoints: ReadonlyArray<Waypoint>,
    orderedIds?: string[]
  ): Waypoint[] | null {
    if (!Array.isArray(orderedIds)) return null;

    const origin = waypoints[0];
    const stopMap = new Map(waypoints.slice(1).map((wp) => [wp.id, wp]));
    const uniqueIds = Array.from(
      new Set(orderedIds.filter((id) => stopMap.has(id)))
    );

    if (uniqueIds.length !== stopMap.size) return null;
    return [origin, ...uniqueIds.map((id) => stopMap.get(id)!)];
  }

  private parseReceivingMinutes(time: string | null): number | null {
    if (!time) return null;
    const [h, m] = time.split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  }

  private formatMinutes(minutes: number | null): string | null {
    if (minutes === null) return null;
    const h = String(Math.floor(minutes / 60)).padStart(2, '0');
    const m = String(minutes % 60).padStart(2, '0');
    return `${h}:${m}`;
  }

  private calculateTotalDistance(waypoints: ReadonlyArray<Waypoint>): number {
    let total = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      total += waypoints[i].coordinate.distanceKmTo(waypoints[i + 1].coordinate);
    }
    return total;
  }
}
