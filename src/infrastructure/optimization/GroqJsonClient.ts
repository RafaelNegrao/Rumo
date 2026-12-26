interface GroqChatResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

export class GroqJsonClient {
  public async completeJson<T>(
    apiKey: string,
    model: string,
    prompt: string
  ): Promise<T | null> {
    if (!apiKey.trim()) return null;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8500);

    try {
      const response = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: model.trim() || DEFAULT_GROQ_MODEL,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'Você é um motor de otimização logística. Responda estritamente com um objeto JSON válido conforme solicitado.',
            },
            { role: 'user', content: prompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Groq API status ${response.status}`);
      }

      const data = (await response.json()) as GroqChatResponse;
      const rawText = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (!rawText) return null;

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      return JSON.parse(cleaned) as T;
    } finally {
      window.clearTimeout(timeout);
    }
  }
}
