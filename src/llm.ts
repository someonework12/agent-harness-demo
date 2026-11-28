import { GoogleGenAI } from "@google/genai";
import { mockResponse } from "./mock.js";

/**
 * Two providers, chosen by .env:
 *  - Gemini (default): GEMINI_API_KEY, GEMINI_MODEL, GEMINI_FALLBACK_MODEL
 *  - Any OpenAI-compatible API (Groq, Cerebras, OpenRouter, ...): set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
 * If LLM_BASE_URL is set, the OpenAI-compatible provider is used and Gemini is ignored.
 */
const COMPAT_BASE_URL = process.env.LLM_BASE_URL;
const USING_COMPAT = Boolean(COMPAT_BASE_URL);

export const MODEL = USING_COMPAT
  ? (process.env.LLM_MODEL ?? "openai/gpt-oss-120b")
  : (process.env.GEMINI_MODEL ?? "gemini-3.5-flash");

const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.5-flash-lite";
const MIN_INTERVAL_MS = Number(process.env.LLM_MIN_INTERVAL_MS ?? 6500);
const MOCK = process.env.MOCK_LLM === "1";

let client: GoogleGenAI | null = null;
let lastCallAt = 0;
let fallbackDisabled = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.");
  }
  return (client ??= new GoogleGenAI({ apiKey }));
}

export interface GenerateOptions {
  /** Which agent is calling. Used for logging and by the offline mock. */
  tag: "planner" | "builder" | "reviewer" | "judge";
  system: string;
  user: string;
  json?: boolean;
  temperature?: number;
}

export interface GenerateResult {
  text: string;
  tokens: number;
  ms: number;
}

/**
 * The single place a model is called. Everything else goes through here, so rate limiting,
 * retries and token accounting live in one spot.
 */
export async function generate(opts: GenerateOptions): Promise<GenerateResult> {
  if (MOCK) {
    await sleep(5);
    return { text: mockResponse(opts.tag, opts.user), tokens: 0, ms: 5 };
  }

  const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);

  return USING_COMPAT ? generateCompat(opts) : generateGemini(opts);
}

async function generateGemini(opts: GenerateOptions): Promise<GenerateResult> {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // After two failures on the main model, alternate in a fallback model (attempts 3 and 5).
    const useFallback = !fallbackDisabled && attempt > 2 && attempt % 2 === 1;
    const model = useFallback ? FALLBACK_MODEL : MODEL;
    const start = Date.now();
    try {
      lastCallAt = Date.now();
      const res = await getClient().models.generateContent({
        model,
        contents: opts.user,
        config: {
          systemInstruction: opts.system,
          temperature: opts.temperature ?? 0.7,
          ...(opts.json ? { responseMimeType: "application/json" } : {}),
        },
      });
      const text = res.text ?? "";
      if (!text.trim()) throw new Error("Empty response from model");
      if (useFallback) console.warn(`  [llm:${opts.tag}] answered by fallback model ${model}`);
      return { text, tokens: res.usageMetadata?.totalTokenCount ?? 0, ms: Date.now() - start };
    } catch (err) {
      const msg = String((err as Error).message ?? err);
      if (useFallback && /404|NOT_FOUND/i.test(msg)) {
        fallbackDisabled = true; // the fallback name does not exist for this key; stop trying it
        continue;
      }
      const retryable = /429|500|503|UNAVAILABLE|RESOURCE_EXHAUSTED|Empty response|fetch failed/i.test(msg);
      if (!retryable || attempt === maxAttempts) throw err;
      const backoff = 6000 * attempt;
      console.warn(`  [llm:${opts.tag}] ${model} busy, retry ${attempt} in ${backoff / 1000}s (${msg.slice(0, 60)})`);
      await sleep(backoff);
    }
  }
  throw new Error("unreachable");
}

interface ChatCompletion {
  choices?: { message?: { content?: string | null } }[];
  usage?: { total_tokens?: number };
}

async function generateCompat(opts: GenerateOptions): Promise<GenerateResult> {
  const base = (COMPAT_BASE_URL as string).replace(/\/+$/, "");
  const key = process.env.LLM_API_KEY;
  if (!key) throw new Error("LLM_API_KEY is not set. Add it to .env.");
  const effort = process.env.LLM_REASONING_EFFORT;
  const system = opts.json
    ? `${opts.system}\n\nReturn only valid JSON. No markdown fences and no commentary.`
    : opts.system;

  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const start = Date.now();
    lastCallAt = Date.now();
    let retryAfterMs = 0;
    let failure = "";
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: MODEL,
          temperature: opts.temperature ?? 0.7,
          messages: [
            { role: "system", content: system },
            { role: "user", content: opts.user },
          ],
          ...(effort ? { reasoning_effort: effort } : {}),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as ChatCompletion;
        const text = data.choices?.[0]?.message?.content ?? "";
        if (text.trim()) {
          return { text, tokens: data.usage?.total_tokens ?? 0, ms: Date.now() - start };
        }
        failure = "Empty response from model";
      } else {
        const body = await res.text();
        failure = `HTTP ${res.status}: ${body.slice(0, 200)}`;
        if (![429, 500, 502, 503, 504].includes(res.status)) throw new Error(failure);
        const ra = Number(res.headers.get("retry-after"));
        if (ra > 0) retryAfterMs = Math.min(ra, 60) * 1000;
      }
    } catch (err) {
      const msg = String((err as Error).message ?? err);
      if (!/fetch failed/i.test(msg)) throw err;
      failure = msg;
    }
    if (attempt === maxAttempts) throw new Error(failure);
    const backoff = retryAfterMs || 6000 * attempt;
    console.warn(`  [llm:${opts.tag}] ${MODEL} retry ${attempt} in ${backoff / 1000}s (${failure.slice(0, 70)})`);
    await sleep(backoff);
  }
  throw new Error("unreachable");
}
