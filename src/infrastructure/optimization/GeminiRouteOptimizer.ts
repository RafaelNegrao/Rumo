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
  1: 256,
  2: 1024,
  3: 2048,
  4: 4096,
  5: 8192,
};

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

    if (!this.fallbackChain.hasAnyProvider()) {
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

    let candidateAssignments: FleetRowAssignment[] | null = null;

    let usedGeminiOrder = false;

    // For large 55+ item fleets, PairwiseFleetClusterer handles exact regional clustering directly
    // without risking large-JSON LLM timeouts or token rate limits
    if (this.fallbackChain.hasAnyProvider() && items.length <= 55) {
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
      candidateAssignments = this.buildCapacityBalancedAssignments(drivers, items);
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
      balanced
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
    const timeoutMs = this.thinkingEffort >= 4 ? 12000 : 8000;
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
    const respectReceivingHours = options?.respectReceivingHours !== false;
    const learnFromHistory = options?.learnFromHistory !== false;

    const priorityDescriptions: Record<string, string> = {
      balanced: 'Melhor rota geral (equilíbrio entre diesel, tempo e semáforos)',
      shortest: 'Menor distância total (km)',
      cheapest: 'Menor custo de diesel (R$)',
      'fewest-lights': 'Menos semáforos e menos para-e-anda',
      fastest: 'Menor tempo total de operação',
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
        ...(learnFromHistory
          ? {
              motoristaHabitualId: s.habitualDriverId ?? null,
              motoristaHabitual: s.habitualDriverName ?? null,
              paresFrequentesNoHistorico: s.historicalPartners ?? [],
            }
          : {}),
      };
    });

    const avgStops = (items.length / Math.max(1, drivers.length)).toFixed(1);
    const rules: string[] = [
      '1. CAPACIDADE DE CARGA (OBRIGATÓRIA): a soma de "pesoKg" em cada veículo NÃO pode ultrapassar "capacidadeMaximaKg".',
      `2. PRIORIDADE PRINCIPAL DO MENU: ${priorityDescriptions[priority] ?? priorityDescriptions.balanced}.`,
      keepSameRegion
        ? '3. COESÃO REGIONAL E CORREDOR RODOVIÁRIO (CRÍTICA): mantenha cada veículo ESTRITAMENTE na mesma "regiaoCorredor". NUNCA misture Litoral (Ubatuba, Caraguá, Santos) com Interior/Vale do Paraíba (Campinas, Taubaté, Guaratinguetá, Bragança), e NUNCA misture corredores rodoviários opostos (ex.: Fernão Dias com Dutra). Só una corredores vizinhos compatíveis se houver menos veículos do que regiões.'
        : '3. FLEXIBILIDADE REGIONAL: otimize livremente pela menor distância/custo mesmo cruzando fronteiras regionais se compensar.',
      `4. BALANCEAMENTO DE CARGA E ENTREGAS: média esperada de ~${avgStops} paradas/veículo. Evite ao máximo extremos (ex.: um carro com 8 entregas e outro da mesma região com apenas 1 entrega); equilibre a quantidade de paradas e o peso entre os veículos compatíveis SEM violar a regra regional.`,
      respectReceivingHours
        ? '5. HORÁRIO DE ABERTURA DAS LOJAS (ATIVO): dentro de cada veículo, atenda PRIMEIRO as lojas com "recebeAPartirDas" mais cedo (ex.: 06:00 → 06:30 → 08:00) e evite chegada antes da abertura.'
        : '5. HORÁRIO DE ABERTURA: ignorar janelas de recebimento nesta otimização.',
      learnFromHistory
        ? '6. APRENDIZADO COM O HISTÓRICO (ATIVO): considere fortemente "paresFrequentesNoHistorico" (lojas que costumam ir juntas no mesmo caminhão) e "motoristaHabitualId" como candidatas naturais a permanecerem no mesmo veículo.'
        : '6. HISTÓRICO: não utilizar histórico anterior nesta montagem.',
      '7. SEQUÊNCIA CONTÍNUA: dentro de cada veículo, ordene as paradas sem zigue-zague. Cada "itemId" deve aparecer EXATAMENTE UMA VEZ.',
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

    const stopDescriptions = stops.map((wp) => ({
      id: wp.id,
      nome: wp.label,
      lat: Number(wp.coordinate.lat.toFixed(5)),
      lng: Number(wp.coordinate.lng.toFixed(5)),
      recebeAPartirDas: this.formatMinutes(wp.receivingStartMinutes),
      distanciaDaOrigemKm: Number(
        origin.coordinate.distanceKmTo(wp.coordinate).toFixed(2)
      ),
    }));

    return [
      'Você é um motor de roteirização de caminhões no Brasil.',
      `Horário de referência (trânsito): ${currentTime} | Capacidade: ${this.normalizeCapacityKg(context?.truckWeightTons ?? 23)} kg.`,
      `Origem fixa: ${origin.label} (${origin.coordinate.lat.toFixed(5)}, ${origin.coordinate.lng.toFixed(5)}).`,
      'Ordene as paradas priorizando: horário de recebimento, fluxo por vias expressas com MENOS SEMÁFOROS (faróis) e menos conversões críticas para caminhão, menor consumo de diesel no para-e-anda e menor tempo total.',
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
    items: ReadonlyArray<FleetDeliveryItemInput>
  ): FleetRowAssignment[] {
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

    // Place heavier deliveries first (First-Fit Decreasing with geographic & habitual driver affinity)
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
          item.habitualDriverId && bin.driverId === item.habitualDriverId ? -12 : 0;
        const overloadPenalty =
          bin.usedKg + item.weightKg > bin.capacityKg
            ? (bin.usedKg + item.weightKg - bin.capacityKg) * 0.5
            : 0;
        const score = distKm + overloadPenalty + habitualBonus;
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
    assignments: FleetRowAssignment[]
  ): Promise<FleetRowAssignment[]> {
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
            this.parseReceivingMinutes(item.receivingStartTime)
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

      const optimized = await this.fallbackOptimizer.optimize(input);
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
