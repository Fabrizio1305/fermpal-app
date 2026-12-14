// Logique pure du chatbot fermentation IA (modèle HortusPal) :
// - contexte complet du carnet (recettes R#, brassins B#, stock S#, courses) + mémoire durable
// - pièces jointes PDF (ex. fiche recette Brewfather) ou photo envoyées nativement à Gemini
// - routage Auto (complexité + sticky `smart` par fil pour préserver le cache implicite)
// - sortie JSON structurée avec cartes d'actions validables en 1 tap.
import { RECIPE_TYPES } from "../../../lib/recipeTypes.js";
import { CATEGORIES } from "../../../lib/ingredientCategories.js";
import { LANG_NAMES } from "../../../lib/i18n/index.js";
import { listMemory } from "../data/memory.js";
import { rowToBatch, rowToRecipe, rowToShopping } from "../data/rows.js";

const HISTORY_LIMIT = 16;
const MAX_RECIPES_CTX = 60;
const MAX_STOCK_CTX = 150;
const MAX_ARCHIVED_BATCHES = 10;

// --- Routage Auto (complexité + Hot Cache par fil) ----------------------------
const HARD_PROMPT_RE = /(recette|adapter|convertir|calcul|alcool|abv|sans\s+alcool|faible\s+alcool|k[ée]fir|kombucha|hybride|brassin|densit[ée]|ibu|ebc|ph|levure|houblon|malt|emp[âa]tage|fermentation|moisiss|kahm|go[ûu]t|odeur|pression|bouteille|pdf|importer|plan|stock|remplac)/i;

export function chooseChatRouting({ userText = "", hasAttachment = false, threadTier = null, mode = "auto" } = {}) {
  const text = String(userText || "").trim();
  const isComplex = hasAttachment || text.length >= 160 || HARD_PROMPT_RE.test(text);

  if (mode === "fast") return { tier: "fast", thinkingLevel: hasAttachment ? null : "LOW" };
  if (mode === "smart") return { tier: "smart", thinkingLevel: hasAttachment ? null : isComplex ? "MEDIUM" : "LOW" };
  // Mode auto : sticky `smart` dès que le fil a monté en complexité ou a reçu une pièce jointe.
  const tier = threadTier === "smart" || isComplex ? "smart" : "fast";
  const thinkingLevel = hasAttachment ? null : isComplex ? "MEDIUM" : "LOW";
  return { tier, thinkingLevel };
}

// --- Schéma JSON strict -------------------------------------------------------
const VALID_RECIPE_TYPES = Object.keys(RECIPE_TYPES);
const VALID_CATEGORIES = Object.keys(CATEGORIES);
const VALID_DURATION_UNITS = ["minutes", "heures", "jours"];
const VALID_JOURNAL_CATS = ["observation", "degustation", "mesure"];

export const CHAT_SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    thread_title: { type: ["string", "null"] },
    actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["save_recipe", "add_shopping", "add_journal", "update_stock", "remember"] },
          // save_recipe
          recipe_ref: { type: ["string", "null"] },
          title: { type: ["string", "null"] },
          recipe_type: { type: ["string", "null"], enum: [...VALID_RECIPE_TYPES, null] },
          style: { type: ["string", "null"] },
          batch_size_ref: { type: ["number", "null"] },
          instructions: { type: ["string", "null"] },
          tags: { type: ["array", "null"], items: { type: "string" } },
          phases: {
            type: ["array", "null"],
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                duration_value: { type: ["number", "null"] },
                duration_unit: { type: ["string", "null"], enum: [...VALID_DURATION_UNITS, null] },
                temperature_target: { type: ["number", "null"] },
                notes: { type: ["string", "null"] },
              },
              required: ["name"],
            },
          },
          ingredients: {
            type: ["array", "null"],
            items: {
              type: "object",
              properties: {
                phase_index: { type: ["integer", "null"] },
                category: { type: ["string", "null"], enum: [...VALID_CATEGORIES, null] },
                name: { type: "string" },
                amount: { type: "number" },
                unit: { type: "string" },
                timing: { type: ["string", "null"] },
                is_starter: { type: ["boolean", "null"] },
              },
              required: ["name", "amount", "unit"],
            },
          },
          // add_shopping
          recipe_title: { type: ["string", "null"] },
          items: {
            type: ["array", "null"],
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                amount: { type: ["number", "null"] },
                unit: { type: ["string", "null"] },
                category: { type: ["string", "null"], enum: [...VALID_CATEGORIES, null] },
              },
              required: ["name"],
            },
          },
          // add_journal
          batch_ref: { type: ["string", "null"] },
          text: { type: ["string", "null"] },
          journal_category: { type: ["string", "null"], enum: [...VALID_JOURNAL_CATS, null] },
          // update_stock
          stock_ref: { type: ["string", "null"] },
          name: { type: ["string", "null"] },
          quantity: { type: ["number", "null"] },
          unit: { type: ["string", "null"] },
          category: { type: ["string", "null"] },
          expiry_date: { type: ["string", "null"] },
          // remember
          fact: { type: ["string", "null"] },
        },
        required: ["type"],
      },
    },
  },
  required: ["reply"],
};

// --- Contexte indexé (R1..Rn, B1..Bn, S1..Sn) ---------------------------------
export async function buildChatContext(db) {
  const [recipesRaw, batchesRaw, stockRaw, shoppingRaw, memory] = await Promise.all([
    db.query("select * from recipes where archived = 0 and source_type <> 'synthetic' order by updated_at desc, title asc limit ?", [MAX_RECIPES_CTX]),
    db.query(
      `select b.*, p.name as phase_name
         from batches b
         left join recipe_phases p on p.id = b.current_phase_id
        order by case when b.status = 'archive' then 1 else 0 end asc, b.created_at desc`,
    ),
    db.query("select * from ingredients order by name collate nocase limit ?", [MAX_STOCK_CTX]),
    db.query("select * from shopping_list where checked = 0 order by created_at desc limit 50"),
    listMemory(db),
  ]);

  const recipeByRef = new Map();
  const recipeLines = recipesRaw.map((raw, idx) => {
    const r = rowToRecipe(raw);
    const ref = `R${idx + 1}`;
    recipeByRef.set(ref, { ref, id: r.id, title: r.title, type: r.type, batch_size_ref: r.batch_size_ref });
    const meta = [
      r.type,
      r.batch_size_ref ? `${r.batch_size_ref}L` : null,
      r.style || null,
      r.expected_abv != null ? `${r.expected_abv}% ABV` : null,
      r.expected_ibu != null ? `${r.expected_ibu} IBU` : null,
    ].filter(Boolean);
    return `${ref} = ${r.title} (${meta.join(", ")})`;
  });

  const activeBatches = [];
  const archivedBatches = [];
  for (const b of batchesRaw) {
    if (b.status === "archive") {
      if (archivedBatches.length < MAX_ARCHIVED_BATCHES) archivedBatches.push(b);
    } else {
      activeBatches.push(b);
    }
  }
  const selectedBatches = [...activeBatches, ...archivedBatches];
  const batchByRef = new Map();
  const batchLines = selectedBatches.map((raw, idx) => {
    const b = rowToBatch(raw);
    const ref = `B${idx + 1}`;
    batchByRef.set(ref, { ref, id: b.id, title: b.title, status: b.status });
    const meta = [
      b.status,
      raw.phase_name ? `phase: ${raw.phase_name}` : null,
      b.volume ? `${b.volume}L` : null,
      b.rating ? `${b.rating}/5` : null,
    ].filter(Boolean);
    return `${ref} = ${b.title} (${meta.join(", ")})`;
  });

  const stockByRef = new Map();
  const stockLines = stockRaw.map((s, idx) => {
    const ref = `S${idx + 1}`;
    stockByRef.set(ref, { ref, id: s.id, name: s.name, quantity: Number(s.quantity), unit: s.unit, category: s.category });
    const exp = s.expiry_date ? `, exp ${s.expiry_date}` : "";
    return `${ref} = ${s.name} : ${s.quantity} ${s.unit} [${s.category}${exp}]`;
  });

  const shoppingLines = shoppingRaw.map((raw) => {
    const s = rowToShopping(raw);
    return `- ${s.name}${s.amount != null ? ` (${s.amount} ${s.unit})` : ""}`;
  });

  const summary = [
    `CARNET FERMPAL : ${recipeLines.length} recette(s), ${activeBatches.length} brassin(s) en cours/planifiés, ${stockLines.length} ingrédient(s) en stock, ${shoppingLines.length} article(s) aux courses.`,
    shoppingLines.length ? `LISTE DE COURSES OUVERTE :\n${shoppingLines.join("\n")}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    summary,
    memory,
    recipeLines,
    batchLines,
    stockLines,
    recipeByRef,
    batchByRef,
    stockByRef,
  };
}

// Préfixe stable placé en tête pour maximiser le prompt caching implicite Gemini.
export function buildChatSystem({ summary = "", memory = [], recipeLines = [], batchLines = [], stockLines = [], language = "fr", today = "" }) {
  const lang = LANG_NAMES[language] || "français";
  const memoryBlock = memory.length
    ? memory.map((m) => `- ${m.category ? `[${m.category}] ` : ""}${m.fact}`).join("\n")
    : "(aucun fait mémorisé pour l'instant)";

  return [
    `Tu es l'assistant fermentation personnel de FermPal (boissons fermentées maison : kéfir, kombucha, jun, ginger beer, kvas, sodas de plantes, bières sans alcool ou faible alcool, hybrides, cidre, hydromel…). Tu réponds en ${lang} de façon claire, concrète, concise et structurée (Markdown).`,
    `RÈGLES DE CONSEIL :\n` +
      `- Tiens compte du stock réel, des brassins en cours et de la mémoire du brasseur.\n` +
      `- Si l'utilisateur joint un PDF de recette (ex. Brewfather) ou une photo : analyse-le fidèlement et propose les adaptations demandées (réduction d'alcool < 0,5 %, conversion en kéfir-bière, mise à l'échelle, substitutions selon le stock…).\n` +
      `- Rappelle toujours les points d'hygiène et de sécurité utiles (pression en bouteille en F2, pH, risque de moisissure vs levure kahm).\n` +
      `- Lorsque tu proposes d'enregistrer une recette via "save_recipe", fournis des quantités précises, des phases cohérentes et des instructions pas à pas complètes.`,
    summary,
    `RÉPERTOIRE DES RÉFÉRENCES POUR LES ACTIONS (utilise EXACTEMENT ces codes R#, B#, S#) :\n` +
      `Recettes :\n${recipeLines.length ? recipeLines.join("\n") : "(aucune)"}\n` +
      `Brassins :\n${batchLines.length ? batchLines.join("\n") : "(aucun)"}\n` +
      `Stock :\n${stockLines.length ? stockLines.join("\n") : "(vide)"}`,
    `MÉMOIRE GLOBALE DU BRASSEUR (faits et préférences durables) :\n${memoryBlock}`,
    `DATE DU JOUR : ${today}`,
    `FORMAT DE RÉPONSE (JSON strict, sans bloc markdown autour) :\n` +
      `- "reply" : ta réponse en Markdown en ${lang}.\n` +
      `- "thread_title" : au tout premier échange seulement (si le fil n'a pas encore de titre), un titre court de 3 à 6 mots ; sinon null.\n` +
      `- "actions" : tableau d'actions optionnelles proposées en cartes validables en 1 tap (laisse [] en simple discussion ouverte ; propose des actions dès qu'une recette, une liste d'achats, une note de brassin ou une mise à jour de stock est prête) :\n` +
      `  1. {"type":"save_recipe","recipe_ref":null ou "R1" (si nouvelle version),"title":"...","recipe_type":"${VALID_RECIPE_TYPES.join("|")}","style":"...","batch_size_ref":5,"instructions":"...","tags":["sans-alcool"],"phases":[{"name":"...","duration_value":2,"duration_unit":"minutes|heures|jours","temperature_target":20,"notes":"..."}],"ingredients":[{"phase_index":0,"category":"${VALID_CATEGORIES.join("|")}","name":"...","amount":100,"unit":"g","timing":null,"is_starter":false}]}\n` +
      `  2. {"type":"add_shopping","recipe_title":"...","items":[{"name":"...","amount":100,"unit":"g","category":"${VALID_CATEGORIES.join("|")}"}]}\n` +
      `  3. {"type":"add_journal","batch_ref":"B1","text":"Observation ou mesure","journal_category":"observation|degustation|mesure"}\n` +
      `  4. {"type":"update_stock","stock_ref":null ou "S1","name":"...","quantity":500,"unit":"g","category":"${VALID_CATEGORIES.join("|")}","expiry_date":"AAAA-MM-JJ"}\n` +
      `  5. {"type":"remember","fact":"Fait durable à retenir","category":"preference|materiel|culture|objectif"}\n` +
      `Ne remplis "remember" que pour un fait vraiment durable et utile aux prochaines discussions.`,
  ].join("\n\n");
}

// Construit le corps Gemini multi-tours, avec pièce jointe PDF ou image en inlineData.
export function buildChatBody({
  system,
  messages = [],
  userText = "",
  attachment = null,
  thinkingLevel = "MEDIUM",
  maxOutputTokens = 8192,
}) {
  const text = String(userText || "").trim();
  if (!text && !attachment?.data) return null;

  const contents = [];
  for (const m of (messages || []).slice(-HISTORY_LIMIT)) {
    const label = m.attachment_name ? `[Pièce jointe : ${m.attachment_name}]\n` : "";
    contents.push({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: `${label}${m.text || "…"}` }],
    });
  }

  const currentParts = [
    ...(attachment?.data ? [{ inlineData: { mimeType: attachment.mimeType || "application/pdf", data: attachment.data } }] : []),
    {
      text:
        text ||
        (attachment?.mimeType === "application/pdf"
          ? `Analyse ce document PDF (${attachment.name || "recette.pdf"}) et propose-moi comment l'importer ou l'adapter dans FermPal.`
          : "Analyse cette photo et conseille-moi."),
    },
  ];
  contents.push({ role: "user", parts: currentParts });

  return {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: {
      maxOutputTokens,
      responseMimeType: "application/json",
      responseJsonSchema: CHAT_SCHEMA,
      ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
    },
  };
}

// --- Parsing & résolution sécurisée des actions -------------------------------
const newActionId = () => globalThis.crypto?.randomUUID?.() || `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const numOrNull = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function normalizeSaveRecipeAction(a, recipeByRef, id) {
  const title = String(a.title || "").trim().slice(0, 140);
  if (!title) return null;
  const existing = a.recipe_ref ? recipeByRef.get(String(a.recipe_ref).trim().toUpperCase()) : null;
  const type = VALID_RECIPE_TYPES.includes(a.recipe_type) ? a.recipe_type : existing?.type || "hybride";
  const rawPhases = Array.isArray(a.phases) ? a.phases.filter((p) => p && String(p.name || "").trim()) : [];
  const phases = (rawPhases.length ? rawPhases : [{ name: "Fermentation", duration_value: null, duration_unit: "jours" }]).map((p) => ({
    name: String(p.name).trim().slice(0, 80),
    duration_value: numOrNull(p.duration_value),
    duration_unit: VALID_DURATION_UNITS.includes(p.duration_unit) ? p.duration_unit : "jours",
    temperature_target: numOrNull(p.temperature_target),
    notes: p.notes ? String(p.notes).trim().slice(0, 600) : null,
  }));
  const maxIdx = phases.length - 1;
  const ingredients = (Array.isArray(a.ingredients) ? a.ingredients : [])
    .filter((ing) => ing && String(ing.name || "").trim())
    .map((ing) => {
      const idx = Number.isInteger(ing.phase_index) ? Math.min(Math.max(0, ing.phase_index), maxIdx) : 0;
      const amt = Number(ing.amount);
      return {
        phase_index: idx,
        category: VALID_CATEGORIES.includes(ing.category) ? ing.category : "autre",
        name: String(ing.name).trim().slice(0, 120),
        amount: Number.isFinite(amt) && amt >= 0 ? Math.round(amt * 100) / 100 : 0,
        unit: String(ing.unit || "g").trim().slice(0, 20) || "g",
        timing: ing.timing ? String(ing.timing).trim().slice(0, 80) : null,
        is_starter: !!ing.is_starter,
      };
    });
  const tags = Array.isArray(a.tags) ? [...new Set(a.tags.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))].slice(0, 8) : [];
  return {
    id,
    type: "save_recipe",
    status: "pending",
    recipe_id: existing?.id || null,
    existing_title: existing?.title || null,
    title,
    recipe_type: type,
    style: a.style ? String(a.style).trim().slice(0, 80) : null,
    batch_size_ref: numOrNull(a.batch_size_ref),
    instructions: a.instructions ? String(a.instructions).trim().slice(0, 8000) : null,
    tags,
    phases,
    ingredients,
  };
}

export function parseChatResponse(raw, index = {}) {
  let parsed;
  try {
    const cleaned = String(raw || "").trim().replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    parsed = JSON.parse(cleaned);
  } catch {
    const text = String(raw || "").trim();
    if (!text) throw Object.assign(new Error("ai_failed"), { code: "ai_failed" });
    return { reply: text, threadTitle: null, actions: [] };
  }

  const reply = String(parsed?.reply || "").trim();
  if (!reply) throw Object.assign(new Error("ai_failed"), { code: "ai_failed" });

  const threadTitle = parsed?.thread_title ? String(parsed.thread_title).trim().slice(0, 120) || null : null;
  const recipeByRef = index.recipeByRef || new Map();
  const batchByRef = index.batchByRef || new Map();
  const stockByRef = index.stockByRef || new Map();
  const actions = [];

  for (const a of Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 8) : []) {
    if (!a || typeof a !== "object") continue;
    const id = newActionId();

    switch (a.type) {
      case "save_recipe": {
        const norm = normalizeSaveRecipeAction(a, recipeByRef, id);
        if (norm) actions.push(norm);
        break;
      }
      case "add_shopping": {
        const items = (Array.isArray(a.items) ? a.items : [])
          .filter((it) => it && String(it.name || "").trim())
          .slice(0, 30)
          .map((it) => ({
            name: String(it.name).trim().slice(0, 120),
            amount: numOrNull(it.amount),
            unit: String(it.unit || "g").trim().slice(0, 20) || "g",
            category: VALID_CATEGORIES.includes(it.category) ? it.category : "autre",
          }));
        if (!items.length) break;
        actions.push({
          id,
          type: "add_shopping",
          status: "pending",
          recipe_title: a.recipe_title ? String(a.recipe_title).trim().slice(0, 120) : null,
          items,
        });
        break;
      }
      case "add_journal": {
        const b = a.batch_ref ? batchByRef.get(String(a.batch_ref).trim().toUpperCase()) : null;
        const text = String(a.text || "").trim().slice(0, 2000);
        if (!b || !text) break;
        actions.push({
          id,
          type: "add_journal",
          status: "pending",
          batch_id: b.id,
          batch_title: b.title,
          text,
          journal_category: VALID_JOURNAL_CATS.includes(a.journal_category) ? a.journal_category : "observation",
        });
        break;
      }
      case "update_stock": {
        const s = a.stock_ref ? stockByRef.get(String(a.stock_ref).trim().toUpperCase()) : null;
        const name = String(a.name || s?.name || "").trim().slice(0, 120);
        const qty = numOrNull(a.quantity);
        if (!name || qty == null) break;
        const exp = a.expiry_date && /^\d{4}-\d{2}-\d{2}$/.test(String(a.expiry_date).trim()) ? String(a.expiry_date).trim() : null;
        actions.push({
          id,
          type: "update_stock",
          status: "pending",
          stock_id: s?.id || null,
          name,
          quantity: qty,
          unit: String(a.unit || s?.unit || "g").trim().slice(0, 20) || "g",
          category: VALID_CATEGORIES.includes(a.category) ? a.category : s?.category || "autre",
          expiry_date: exp,
        });
        break;
      }
      case "remember": {
        const fact = String(a.fact || "").trim().slice(0, 500);
        if (!fact) break;
        actions.push({
          id,
          type: "remember",
          status: "pending",
          fact,
          category: a.category ? String(a.category).trim().slice(0, 60) : null,
        });
        break;
      }
      default:
        break;
    }
  }

  return { reply, threadTitle, actions };
}
