/**
 * AI provider switch (server env only — never expose keys to the browser).
 *
 *   AI_PROVIDER=qwen | gemini | openai      (default: gemini, existing behaviour)
 *   QWEN_API_KEY / QWEN_MODEL / QWEN_BASE_URL   Alibaba DashScope, OpenAI-compatible.
 *       Default base is the Singapore (intl) endpoint; model default `qwen-flash`.
 *   GEMINI_API_KEY / GEMINI_MODEL               existing Google integration.
 *   OPENAI_API_KEY / OPENAI_MODEL / OPENAI_BASE_URL
 *       Model default `gpt-5-luna` — VERIFY the exact Luna model id in your
 *       OpenAI account and set OPENAI_MODEL; ids change and this default is a
 *       placeholder name from Bo's plan, not a verified catalogue entry.
 *
 * Every function returns null (never throws) when the selected provider is
 * unconfigured or the call fails, so callers fall back to the rule engine /
 * manual entry. Cost is estimated only from env rates (USD per 1M tokens):
 *   AI_COST_INPUT_USD_PER_1M, AI_COST_OUTPUT_USD_PER_1M, USD_MMK_RATE
 * Unset rates => cost_mmk 0 (tokens are still logged; we do not invent prices).
 */
export type AiProviderName = 'qwen' | 'gemini' | 'openai';

export interface AiTextResult {
  text: string;
  provider: AiProviderName;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMmk: number;
}

export interface AiProviderConfig {
  provider: AiProviderName;
  model: string;
  configured: boolean;
}

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

export function getAiProviderConfig(shopGeminiKey?: string): AiProviderConfig {
  const raw = (env('AI_PROVIDER') ?? 'gemini').toLowerCase();
  const provider: AiProviderName = raw === 'qwen' || raw === 'openai' ? raw : 'gemini';
  if (provider === 'qwen') {
    return { provider, model: env('QWEN_MODEL') ?? 'qwen-flash', configured: Boolean(env('QWEN_API_KEY') ?? env('DASHSCOPE_API_KEY')) };
  }
  if (provider === 'openai') {
    return { provider, model: env('OPENAI_MODEL') ?? 'gpt-5-luna', configured: Boolean(env('OPENAI_API_KEY')) };
  }
  return {
    provider,
    model: env('GEMINI_MODEL') ?? 'gemini-2.5-flash',
    configured: Boolean(shopGeminiKey ?? env('GEMINI_API_KEY')),
  };
}

export function estimateCostMmk(inputTokens: number, outputTokens: number): number {
  const inRate = Number(env('AI_COST_INPUT_USD_PER_1M') ?? 0);
  const outRate = Number(env('AI_COST_OUTPUT_USD_PER_1M') ?? 0);
  const mmkRate = Number(env('USD_MMK_RATE') ?? 0);
  if (!inRate && !outRate) return 0;
  const usd = (inputTokens / 1e6) * inRate + (outputTokens / 1e6) * outRate;
  return Math.round(usd * (mmkRate || 0) * 100) / 100;
}

type ChatMessage = { role: 'user' | 'assistant'; content: string };

/** Provider call timeout (AI_PROVIDER_TIMEOUT_MS, default 20s, NaN-safe). */
export function providerTimeoutMs(): number {
  const n = Number(process.env.AI_PROVIDER_TIMEOUT_MS ?? 20_000);
  return Number.isFinite(n) && n >= 1_000 ? Math.min(120_000, Math.floor(n)) : 20_000;
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${providerTimeoutMs()}ms`)),
          providerTimeoutMs());
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function openAiCompatible(
  baseUrl: string, apiKey: string, model: string,
  system: string, messages: ChatMessage[], maxTokens: number,
  imageDataUri?: string,
): Promise<AiTextResult | null> {
  const last = messages[messages.length - 1];
  const payloadMessages: unknown[] = [
    { role: 'system', content: system },
    ...messages.slice(0, -1),
    imageDataUri && last
      ? { role: last.role, content: [
          { type: 'text', text: last.content },
          { type: 'image_url', image_url: { url: imageDataUri } },
        ] }
      : last,
  ].filter(Boolean);
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: payloadMessages, temperature: 0.3, max_tokens: maxTokens }),
    signal: AbortSignal.timeout(providerTimeoutMs()),
  });
  if (!res.ok) throw new Error(`provider HTTP ${res.status}`);
  const data: any = await res.json();
  const text = data?.choices?.[0]?.message?.content ?? '';
  if (!text) return null;
  const inputTokens = Number(data?.usage?.prompt_tokens ?? 0);
  const outputTokens = Number(data?.usage?.completion_tokens ?? 0);
  return { text, provider: 'openai', model, inputTokens, outputTokens, costMmk: estimateCostMmk(inputTokens, outputTokens) };
}

async function geminiText(
  apiKey: string, model: string, system: string,
  messages: ChatMessage[], maxTokens: number,
  image?: { base64: string; mimeType: string },
): Promise<AiTextResult | null> {
  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey });
  const contents = messages.map((m, i) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [
      { text: m.content },
      ...(image && i === messages.length - 1
        ? [{ inlineData: { data: image.base64, mimeType: image.mimeType } }]
        : []),
    ],
  }));
  // SDK has no per-call abort here; race a timeout so a hung provider
  // cannot hang the reply path (the upstream request may still finish).
  const response: any = await withTimeout(ai.models.generateContent({
    model, contents: contents as any,
    config: { systemInstruction: system, temperature: 0.3, maxOutputTokens: maxTokens },
  }), 'gemini');
  const text = response?.text ?? '';
  if (!text) return null;
  const inputTokens = Number(response?.usageMetadata?.promptTokenCount ?? 0);
  const outputTokens = Number(response?.usageMetadata?.candidatesTokenCount ?? 0);
  return { text, provider: 'gemini', model, inputTokens, outputTokens, costMmk: estimateCostMmk(inputTokens, outputTokens) };
}

export async function generateAiText(opts: {
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  shopGeminiKey?: string;
  image?: { base64: string; mimeType: string };
}): Promise<AiTextResult | null> {
  const cfg = getAiProviderConfig(opts.shopGeminiKey);
  if (!cfg.configured) return null;
  const maxTokens = opts.maxTokens ?? 300;
  try {
    if (cfg.provider === 'qwen') {
      const r = await openAiCompatible(
        env('QWEN_BASE_URL') ?? 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        (env('QWEN_API_KEY') ?? env('DASHSCOPE_API_KEY')) as string, cfg.model,
        opts.system, opts.messages, maxTokens,
        opts.image ? `data:${opts.image.mimeType};base64,${opts.image.base64}` : undefined,
      );
      return r ? { ...r, provider: 'qwen' } : null;
    }
    if (cfg.provider === 'openai') {
      return await openAiCompatible(
        env('OPENAI_BASE_URL') ?? 'https://api.openai.com/v1',
        env('OPENAI_API_KEY') as string, cfg.model,
        opts.system, opts.messages, maxTokens,
        opts.image ? `data:${opts.image.mimeType};base64,${opts.image.base64}` : undefined,
      );
    }
    return await geminiText(
      (opts.shopGeminiKey ?? env('GEMINI_API_KEY')) as string, cfg.model,
      opts.system, opts.messages, maxTokens, opts.image,
    );
  } catch (err) {
    console.warn(`[ai] ${cfg.provider} call failed, falling back:`, err instanceof Error ? err.message : err);
    return null;
  }
}

export interface SlipExtraction {
  amountMmk: number | null;
  senderName: string | null;
  senderPhone: string | null;
  transactionId: string | null;
  method: 'kpay' | 'wavepay' | 'other' | null;
  raw: string;
}

/** Vision extraction for a KPay/WavePay slip. Null when unconfigured/failed. */
export async function extractSlipWithVision(
  imageBase64: string, mimeType: string,
): Promise<{ extraction: SlipExtraction; meta: AiTextResult } | null> {
  const meta = await generateAiText({
    system: 'You extract fields from Myanmar mobile-money payment slips (KBZPay/KPay, WavePay). Reply with ONLY a JSON object, no markdown.',
    messages: [{ role: 'user', content:
      'Extract from this slip image: {"amount_mmk": number|null, "sender_name": string|null, ' +
      '"sender_phone": string|null, "transaction_id": string|null, "method": "kpay"|"wavepay"|"other"|null}. ' +
      'amount_mmk is the transferred amount in MMK (digits only). Use null for anything not clearly visible. Never guess.' }],
    maxTokens: 300,
    image: { base64: imageBase64, mimeType },
  });
  if (!meta) return null;
  try {
    const jsonText = meta.text.slice(meta.text.indexOf('{'), meta.text.lastIndexOf('}') + 1);
    const p = JSON.parse(jsonText);
    const amount = Number(String(p.amount_mmk ?? '').replace(/[^0-9.]/g, ''));
    return {
      meta,
      extraction: {
        amountMmk: Number.isFinite(amount) && amount > 0 ? amount : null,
        senderName: p.sender_name ? String(p.sender_name) : null,
        senderPhone: p.sender_phone ? String(p.sender_phone) : null,
        transactionId: p.transaction_id ? String(p.transaction_id) : null,
        method: ['kpay', 'wavepay', 'other'].includes(p.method) ? p.method : null,
        raw: meta.text,
      },
    };
  } catch {
    return null;
  }
}
