// IA en direct : l'app appelle Gemini avec la clé de l'utilisateur,
// gardée sur le téléphone seulement (jamais dans les exports ni les copies
// kDrive). Découverte automatique des modèles via /v1beta/models (cache local
// 7 j + rafraîchissement auto sur 404) pour rester pérenne lors des changements
// de modèles Google.
import { normalizeLocalContext } from "@/lib/aiContext";
import { buildRecipePrompt, buildSystem, normalizeRecipe, parseRecipeRequest } from "@/lib/recipeAi";

const KEY = "fermpal.gemini.key";
const MODELS_CACHE_KEY = "fermpal.gemini.models";
const CHAT_MODE_KEY = "fermpal.gemini.chatMode";
const MODELS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const GEMINI_HOST = "https://generativelanguage.googleapis.com";
export const KEY_PAGE = "https://aistudio.google.com/apikey";
export const DEFAULT_SMART = "gemini-3.6-flash";
export const DEFAULT_FAST = "gemini-3.5-flash-lite";
// Modèles stables par défaut : le second si le premier est indisponible ou saturé.
export const MODELS = [
  { name: DEFAULT_SMART, timeoutMs: 45_000 },
  { name: DEFAULT_FAST, timeoutMs: 30_000 },
];
export const CHAT_MODES = ["auto", "smart", "fast"];

const timeoutSignal = (ms) => (typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(ms) : undefined);

export function geminiKey() {
  try {
    return globalThis.localStorage?.getItem(KEY) || "";
  } catch {
    return "";
  }
}
export const hasGeminiKey = () => !!geminiKey();
export function setGeminiKey(key) {
  try {
    if (key) globalThis.localStorage?.setItem(KEY, key.trim());
    else {
      globalThis.localStorage?.removeItem(KEY);
      globalThis.localStorage?.removeItem(MODELS_CACHE_KEY);
    }
  } catch {
    /* non mémorisée */
  }
}

export function geminiChatMode() {
  try {
    const v = globalThis.localStorage?.getItem(CHAT_MODE_KEY);
    return CHAT_MODES.includes(v) ? v : "auto";
  } catch {
    return "auto";
  }
}
export function setGeminiChatMode(mode) {
  try {
    if (CHAT_MODES.includes(mode)) globalThis.localStorage?.setItem(CHAT_MODE_KEY, mode);
  } catch {
    /* non mémorisé */
  }
}

export function getCachedModels() {
  try {
    const raw = globalThis.localStorage?.getItem(MODELS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.fast) || !Array.isArray(parsed.smart)) return null;
    return parsed;
  } catch {
    return null;
  }
}
function saveCachedModels(entry) {
  try {
    globalThis.localStorage?.setItem(MODELS_CACHE_KEY, JSON.stringify(entry));
  } catch {
    /* non mémorisé */
  }
}

// --- Découverte & classement automatique des modèles Gemini --------------------
const EXCLUDED_MODEL_RE = /(embedding|imagen|veo|tts|audio|robotics|computer-use|deep-research|aqa|tuning|live|learnlm|gemma|vision|nano|bisociative|image-generation|omni|decision)/i;

function parseGeminiVersion(id) {
  const m = /^gemini-(\d+)(?:\.(\d+))?/i.exec(id);
  if (!m) return [0, 0];
  return [Number(m[1]) || 0, Number(m[2]) || 0];
}

function modelRank(id) {
  const [maj, min] = parseGeminiVersion(id);
  const stable = /-(preview|exp|experimental)/i.test(id) ? 0 : 1;
  const latestAlias = /-latest$/i.test(id) ? 0 : 1;
  const dated = /-\d{2}-\d{2}|-\d{3}$/i.test(id) ? 0 : 1;
  return maj * 10000 + min * 100 + stable * 10 + dated * 2 + latestAlias;
}

// Classe les modèles renvoyés par GET /v1beta/models en deux listes (fast / smart).
export function selectBestModels(apiModels = []) {
  const ids = [];
  for (const m of apiModels) {
    const rawName = String(m?.name || "").replace(/^models\//, "").trim();
    if (!rawName || !/^gemini-/i.test(rawName) || EXCLUDED_MODEL_RE.test(rawName)) continue;
    if (Array.isArray(m?.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) continue;
    ids.push(rawName);
  }
  const unique = [...new Set(ids)].sort((a, b) => modelRank(b) - modelRank(a) || a.localeCompare(b));
  const lites = unique.filter((id) => /lite/i.test(id));
  const flashes = unique.filter((id) => /flash/i.test(id) && !/lite/i.test(id));
  const pros = unique.filter((id) => /pro/i.test(id) && !/flash/i.test(id));

  const dedup = (arr) => [...new Set(arr.filter(Boolean))];
  const fast = dedup([...lites.slice(0, 2), ...flashes.slice(0, 2)]);
  const smart = dedup([...flashes.slice(0, 2), ...pros.slice(0, 1), ...lites.slice(0, 1)]);
  return {
    fast: fast.length ? fast : [DEFAULT_FAST, DEFAULT_SMART],
    smart: smart.length ? smart : [DEFAULT_SMART, DEFAULT_FAST],
  };
}

export async function discoverGeminiModels(key = geminiKey(), { fetchImpl = globalThis.fetch, force = false, timeoutMs = 15_000, now = Date.now() } = {}) {
  if (!key) return { fast: [DEFAULT_FAST, DEFAULT_SMART], smart: [DEFAULT_SMART, DEFAULT_FAST] };
  const cached = !force ? getCachedModels() : null;
  if (cached && cached.fetchedAt && now - cached.fetchedAt < MODELS_TTL_MS) return cached;
  try {
    const res = await fetchImpl(`${GEMINI_HOST}/v1beta/models?pageSize=100`, {
      headers: { "x-goog-api-key": String(key).trim() },
      signal: timeoutSignal(timeoutMs),
    });
    if (!res.ok) return cached || { fast: [DEFAULT_FAST, DEFAULT_SMART], smart: [DEFAULT_SMART, DEFAULT_FAST] };
    const data = await res.json().catch(() => ({}));
    const selected = selectBestModels(data?.models || []);
    const entry = { ...selected, fetchedAt: now };
    saveCachedModels(entry);
    return entry;
  } catch {
    return cached || { fast: [DEFAULT_FAST, DEFAULT_SMART], smart: [DEFAULT_SMART, DEFAULT_FAST] };
  }
}

export function resolvedModels(tier = "smart") {
  const cached = getCachedModels();
  if (cached) return tier === "fast" ? cached.fast : cached.smart;
  return tier === "fast" ? [DEFAULT_FAST, DEFAULT_SMART] : [DEFAULT_SMART, DEFAULT_FAST];
}

const fail = (code, extra) => Object.assign(new Error(code), { code, ...extra });

// Corps de la requête Gemini (pur, testé).
export function geminiBody({ system, prompt, schema }) {
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema, maxOutputTokens: 8192, temperature: 0.7 },
  };
}

async function callRaw(modelName, timeoutMs, key, body, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(`${GEMINI_HOST}/v1beta/models/${modelName}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: timeoutSignal(timeoutMs),
    });
  } catch (e) {
    throw e?.name === "TimeoutError" || e?.name === "AbortError" ? fail("ai_failed", { status: 504 }) : fail("network");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 400 && /api key/i.test(data?.error?.message || "")) throw fail("bad_key");
  if (res.status === 401 || res.status === 403) throw fail("bad_key");
  if (res.status === 429) throw fail("quota_exceeded");
  if (!res.ok) throw fail("ai_failed", { status: res.status });
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
  return { text, finishReason: candidate?.finishReason || null };
}

async function call({ name, timeoutMs }, key, body, fetchImpl) {
  const { text, finishReason } = await callRaw(name, timeoutMs, key, body, fetchImpl);
  try {
    return JSON.parse(text);
  } catch {
    throw fail("ai_failed", { status: 502, ...(finishReason ? { finishReason } : {}) });
  }
}

// Vérifie une clé sans rien consommer (liste des modèles) ; lève bad_key, network ou ai_failed.
export async function checkGeminiKey(key, { fetchImpl = globalThis.fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(`${GEMINI_HOST}/v1beta/models?pageSize=1`, {
      headers: { "x-goog-api-key": String(key || "").trim() },
      signal: timeoutSignal(10_000),
    });
  } catch (e) {
    throw e?.name === "TimeoutError" || e?.name === "AbortError" ? fail("ai_failed", { status: 504 }) : fail("network");
  }
  if (res.ok) return true;
  const data = await res.json().catch(() => ({}));
  if ([400, 401, 403].includes(res.status) && (res.status !== 400 || /api key/i.test(data?.error?.message || ""))) throw fail("bad_key");
  throw fail("ai_failed", { status: res.status });
}

// Appel multi-tours pour le chatbot : essaie les modèles du tier choisi,
// rafraîchit la liste une fois si 404, replie sur le modèle suivant si 429 ou 5xx.
export async function askGeminiChat(body, { tier = "smart", key = geminiKey(), fetchImpl = globalThis.fetch, timeoutMs = 60_000 } = {}) {
  if (!key) throw fail("no_key");
  let models = resolvedModels(tier);
  let refreshed = false;
  let lastError;
  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    try {
      const { text } = await callRaw(modelName, timeoutMs, key, body, fetchImpl);
      if (!text.trim()) throw fail("ai_failed", { status: 502 });
      return { text, model: modelName };
    } catch (e) {
      if (e.code && e.code !== "ai_failed" && e.code !== "quota_exceeded") throw e;
      if (e.status === 404 && !refreshed) {
        refreshed = true;
        const fresh = await discoverGeminiModels(key, { fetchImpl, force: true });
        const nextList = tier === "fast" ? fresh.fast : fresh.smart;
        if (nextList.length && nextList.join(",") !== models.join(",")) {
          models = nextList;
          i = -1;
          continue;
        }
      }
      lastError = e.code ? e : fail("ai_failed");
    }
  }
  throw lastError || fail("ai_failed");
}

// Générateur de recette (conservé pour compatibilité tests/API).
export async function generateRecipe(payload, { key = geminiKey(), fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  if (!key) throw fail("no_key");
  const req = parseRecipeRequest(payload);
  if (req.error) throw fail(req.error);
  const local = normalizeLocalContext(payload.context) || { stock: [], knownTypes: [] };
  const built = buildRecipePrompt(req, {
    stockRows: req.mode === "stock" ? local.stock.filter((s) => s.quantity > 0) : null,
    knownTypes: req.surprise ? local.knownTypes : [],
    now,
  });
  if (built.error) throw fail(built.error);
  const body = geminiBody({ system: buildSystem(req.lang), prompt: built.prompt, schema: built.schema });
  let lastError;
  for (const model of MODELS) {
    try {
      const raw = await call(model, key, body, fetchImpl);
      return { recipe: normalizeRecipe(raw, req), model: model.name };
    } catch (e) {
      // Clé refusée ou pas de réseau : inutile d'essayer l'autre modèle.
      // En revanche, un quota 429 est par modèle sur Gemini → on tente le repli.
      if (e.code && e.code !== "ai_failed" && e.code !== "quota_exceeded") throw e;
      lastError = e.code ? e : fail("ai_failed");
    }
  }
  throw lastError;
}
