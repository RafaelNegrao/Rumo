export type CloudAiProvider = 'gemini' | 'groq';

export interface AiFallbackTarget {
  provider: CloudAiProvider;
  model: string;
  label: string;
}

const DEFAULT_GEMINI_FALLBACK_MODELS: ReadonlyArray<string> = [
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
];

const DEFAULT_GROQ_FALLBACK_MODELS: ReadonlyArray<string> = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
];

const FAILURE_COOLDOWN_MS = 45_000;
const MAX_ATTEMPTS_PER_REQUEST = 3;

export class AiFallbackChain {
  private readonly targets: AiFallbackTarget[];
  private readonly cooldownUntil = new Map<number, number>();
  private preferredIndex = 0;

  constructor(
    private readonly geminiApiKey: string,
    private readonly groqApiKey: string,
    primaryGeminiModel?: string,
    primaryGroqModel?: string
  ) {
    this.targets = this.buildTargets(primaryGeminiModel, primaryGroqModel);
  }

  public hasAnyProvider(): boolean {
    return this.targets.length > 0;
  }

  public getActiveSummaryLabel(): string {
    if (this.targets.length === 0) return 'Offline (sem chave de IA)';
    const current = this.targets[this.preferredIndex] ?? this.targets[0];
    return `Auto · ${current.label}`;
  }

  public getApiKey(provider: CloudAiProvider): string {
    return provider === 'gemini'
      ? this.geminiApiKey.trim()
      : this.groqApiKey.trim();
  }

  public getOrderedTargets(
    maxAttempts = MAX_ATTEMPTS_PER_REQUEST
  ): ReadonlyArray<{
    target: AiFallbackTarget;
    index: number;
  }> {
    if (this.targets.length === 0) return [];
    const now = Date.now();
    const fresh: Array<{ target: AiFallbackTarget; index: number }> = [];
    const cooling: Array<{ target: AiFallbackTarget; index: number }> = [];

    for (let offset = 0; offset < this.targets.length; offset += 1) {
      const index = (this.preferredIndex + offset) % this.targets.length;
      const entry = { target: this.targets[index], index };
      const blockedUntil = this.cooldownUntil.get(index) ?? 0;
      if (blockedUntil > now) {
        cooling.push(entry);
      } else {
        fresh.push(entry);
      }
    }

    const combined = fresh.length > 0 ? fresh : cooling;
    return combined.slice(0, Math.max(1, maxAttempts));
  }

  public markSuccess(index: number): void {
    if (index >= 0 && index < this.targets.length) {
      this.cooldownUntil.delete(index);
      this.preferredIndex = index;
    }
  }

  public markFailure(index: number): void {
    if (index >= 0 && index < this.targets.length) {
      this.cooldownUntil.set(index, Date.now() + FAILURE_COOLDOWN_MS);
      if (this.preferredIndex === index && this.targets.length > 1) {
        this.preferredIndex = (index + 1) % this.targets.length;
      }
    }
  }

  private buildTargets(
    primaryGeminiModel?: string,
    primaryGroqModel?: string
  ): AiFallbackTarget[] {
    const result: AiFallbackTarget[] = [];

    if (this.geminiApiKey.trim()) {
      const geminiModels = this.uniqueModels([
        primaryGeminiModel,
        ...DEFAULT_GEMINI_FALLBACK_MODELS,
      ]);
      for (const model of geminiModels) {
        result.push({
          provider: 'gemini',
          model,
          label: `Gemini · ${model}`,
        });
      }
    }

    if (this.groqApiKey.trim()) {
      const groqModels = this.uniqueModels([
        primaryGroqModel,
        ...DEFAULT_GROQ_FALLBACK_MODELS,
      ]);
      for (const model of groqModels) {
        result.push({
          provider: 'groq',
          model,
          label: `Groq · ${model}`,
        });
      }
    }

    return result;
  }

  private uniqueModels(models: Array<string | undefined>): string[] {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of models) {
      const value = raw?.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      list.push(value);
    }
    return list;
  }
}
