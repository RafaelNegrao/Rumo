import { AiFallbackChain, AiFallbackTarget } from './AiFallbackChain';

export interface AiChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiChatActionRequest {
  type: string;
  params?: Record<string, unknown>;
}

export interface AiChatCompletion {
  reply: string;
  actions: AiChatActionRequest[];
  providerLabel: string;
}

interface GroqChatApiResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

interface GeminiChatApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: {
    message?: string;
  };
}

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const REQUEST_TIMEOUT_MS = 22000;

export class AiChatClient {
  constructor(private readonly fallbackChain: AiFallbackChain) {}

  public getStatusLabel(): string {
    return this.fallbackChain.getActiveSummaryLabel();
  }

  public async complete(
    systemPrompt: string,
    history: ReadonlyArray<AiChatTurn>
  ): Promise<AiChatCompletion> {
    if (!this.fallbackChain.hasAnyProvider()) {
      throw new Error(
        'Nenhuma chave de IA configurada no .env (Gemini ou Groq).'
      );
    }

    const ordered = this.fallbackChain.getOrderedTargets();
    let lastErrorMessage = 'Falha ao consultar os provedores de IA.';

    for (const { target, index } of ordered) {
      try {
        const rawText = await this.callTarget(target, systemPrompt, history);
        if (!rawText) continue;
        this.fallbackChain.markSuccess(index);
        const parsed = this.parseStructuredReply(rawText);
        return {
          ...parsed,
          providerLabel: target.label,
        };
      } catch (error) {
        this.fallbackChain.markFailure(index);
        lastErrorMessage =
          error instanceof Error ? error.message : String(error);
      }
    }

    throw new Error(
      `Todos os modelos da cadeia de fallback falharam. Último erro: ${lastErrorMessage}`
    );
  }

  private callTarget(
    target: AiFallbackTarget,
    systemPrompt: string,
    history: ReadonlyArray<AiChatTurn>
  ): Promise<string> {
    const apiKey = this.fallbackChain.getApiKey(target.provider);
    if (target.provider === 'groq') {
      return this.callGroq(apiKey, target.model, systemPrompt, history);
    }
    return this.callGemini(apiKey, target.model, systemPrompt, history);
  }

  private async callGroq(
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: ReadonlyArray<AiChatTurn>
  ): Promise<string> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            ...history.map((turn) => ({
              role: turn.role,
              content: turn.content,
            })),
          ],
        }),
        signal: controller.signal,
      });

      const data = (await response.json()) as GroqChatApiResponse;
      if (!response.ok) {
        const detail = data.error?.message ?? `HTTP ${response.status}`;
        throw new Error(`Groq (${model}): ${detail}`);
      }

      return data.choices?.[0]?.message?.content?.trim() ?? '';
    } finally {
      window.clearTimeout(timeout);
    }
  }

  private async callGemini(
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: ReadonlyArray<AiChatTurn>
  ): Promise<string> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: history.map((turn) => ({
            role: turn.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: turn.content }],
          })),
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        }),
        signal: controller.signal,
      });

      const data = (await response.json()) as GeminiChatApiResponse;
      if (!response.ok) {
        const detail = data.error?.message ?? `HTTP ${response.status}`;
        throw new Error(`Gemini (${model}): ${detail}`);
      }

      const parts = data.candidates?.[0]?.content?.parts ?? [];
      return parts
        .map((part) => part.text ?? '')
        .join('')
        .trim();
    } finally {
      window.clearTimeout(timeout);
    }
  }

  private parseStructuredReply(rawText: string): {
    reply: string;
    actions: AiChatActionRequest[];
  } {
    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    try {
      const parsed = JSON.parse(cleaned) as {
        reply?: unknown;
        actions?: unknown;
      };
      const reply =
        typeof parsed.reply === 'string' && parsed.reply.trim()
          ? parsed.reply.trim()
          : cleaned;
      const actions = Array.isArray(parsed.actions)
        ? parsed.actions.filter(
            (item): item is AiChatActionRequest =>
              typeof item === 'object' &&
              item !== null &&
              typeof (item as { type?: unknown }).type === 'string'
          )
        : [];
      return { reply, actions };
    } catch {
      return { reply: cleaned, actions: [] };
    }
  }
}
