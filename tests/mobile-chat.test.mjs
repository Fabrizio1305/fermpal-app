// Tests du chatbot IA local (schéma v4, mémoire, routage, PDF inlineData,
// découverte auto des modèles Gemini, et exécution des 5 cartes d'actions).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createNodeDriver } from "../mobile/src/db/nodeDriver.js";
import { runMigrations } from "../mobile/src/db/migrations.js";
import { SCHEMA_VERSION } from "../mobile/src/db/schema.js";
import { buildExportBundle, bundleFromData, restoreBundle } from "../mobile/src/data/exportImport.js";
import { addMemory, deleteMemory, listMemory, updateMemory } from "../mobile/src/data/memory.js";
import { appendMessage, applyChatAction, createThread, deleteThread, getThread, listMessages, listThreads, setMessageActionState, updateThread } from "../mobile/src/data/chat.js";
import { buildChatBody, buildChatContext, buildChatSystem, chooseChatRouting, parseChatResponse } from "../mobile/src/ai/fermpalChat.js";
import { askGeminiChat, discoverGeminiModels, selectBestModels } from "../mobile/src/platform/gemini.js";
import { getRecipeFull, saveRecipe } from "../mobile/src/data/recipes.js";
import { createBatchForRecipe, getBatchFull } from "../mobile/src/data/batches.js";
import { listShopping } from "../mobile/src/data/shopping.js";
import { runStockOperation } from "../mobile/src/data/stockOperations.js";

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

async function freshDb() {
  const db = createNodeDriver();
  await runMigrations(db);
  return db;
}

test("schéma v4 : migration propre et restauration d'un export v3 rétrocompatible", async () => {
  const db = await freshDb();
  assert.equal(SCHEMA_VERSION, 4);
  const v3Bundle = await bundleFromData(
    {
      recipes: [
        {
          id: "r-old",
          title: "Kéfir v3",
          type: "kefir_eau",
          source_type: "manual",
          is_ai_generated: 0,
          instructions: null,
          batch_size_ref: 2,
          style: null,
          boil_time: null,
          expected_og: null,
          expected_fg: null,
          expected_abv: null,
          expected_ibu: null,
          expected_ebc: null,
          current_version: 1,
          tags: "[]",
          created_at: "2026-10-01T00:00:00.000Z",
          updated_at: "2026-10-01T00:00:00.000Z",
          external_id: null,
          archived: 0,
          archive_of: null,
        },
      ],
    },
    { schemaVersion: 3 },
  );
  assert.equal(v3Bundle.data.chat_threads, undefined, "un paquet v3 ne contient pas les tables v4");
  await restoreBundle(db, v3Bundle, { openTempDb: async () => createNodeDriver() });
  const rows = await db.query("select title from recipes");
  assert.deepEqual(rows, [{ title: "Kéfir v3" }]);
  const exp4 = await buildExportBundle(db);
  assert.equal(exp4.schemaVersion, 4);
  assert.deepEqual(exp4.data.chat_threads, []);
});

test("mémoire durable & fils de discussion : CRUD complet et suppression en cascade", async () => {
  const db = await freshDb();
  const mid = await addMemory(db, "Objectif bières < 0,5 % ABV", { category: "objectif" });
  await updateMemory(db, mid, "Objectif bières sans alcool (< 0,5 %)", { category: "objectif" });
  assert.equal((await listMemory(db))[0].fact, "Objectif bières sans alcool (< 0,5 %)");
  await deleteMemory(db, mid);
  assert.equal((await listMemory(db)).length, 0);

  const tid = await createThread(db, { title: "Test PDF" });
  await updateThread(db, tid, { title: "IPA sans alcool", model_tier: "smart" });
  assert.equal((await getThread(db, tid)).title, "IPA sans alcool");
  const msgId = await appendMessage(db, tid, { role: "user", text: "Adapte ce PDF", attachment_name: "ipa.pdf" });
  await setMessageActionState(db, msgId, "missing", "applied");
  const msgs = await listMessages(db, tid);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].attachment_name, "ipa.pdf");
  assert.equal((await listThreads(db))[0].message_count, 1);
  await deleteThread(db, tid);
  assert.equal((await listMessages(db, tid)).length, 0);
});

test("routage Auto, contexte indexé R#/B#/S#, corps PDF inlineData et parsing d'actions", async () => {
  assert.equal(chooseChatRouting({ userText: "salut", mode: "auto" }).tier, "fast");
  assert.equal(chooseChatRouting({ userText: "salut", hasAttachment: true, mode: "auto" }).tier, "smart");
  assert.equal(chooseChatRouting({ userText: "ok", threadTier: "smart", mode: "auto" }).tier, "smart");
  assert.equal(chooseChatRouting({ userText: "adapte cette recette en sans alcool", mode: "auto" }).tier, "smart");

  const db = await freshDb();
  const { id: recipeId } = await saveRecipe(db, {
    recipe: { title: "Pale Ale", type: "biere", batch_size_ref: 20, style: "APA" },
    phases: [{ key: "p0", name: "Empâtage", duration_value: 60, duration_unit: "minutes", temperature_target: 66 }],
    ingredients: [{ phaseKey: "p0", category: "grain", name: "Malt Pale", amount: 4, unit: "kg" }],
  });
  const batch = await createBatchForRecipe(db, { recipe: { id: recipeId }, title: "Pale Ale #1", volume: 20 });
  await runStockOperation(db, { kind: "stock_create", payload: { rows: [{ name: "Malt Pale", quantity: 2, unit: "kg", category: "grain" }] } });
  await addMemory(db, "Cuve 20 L", { category: "materiel" });

  const ctx = await buildChatContext(db);
  assert.equal(ctx.recipeByRef.get("R1").id, recipeId);
  assert.equal(ctx.batchByRef.get("B1").id, batch.id);
  assert.equal(ctx.stockByRef.get("S1").name, "Malt Pale");

  const system = buildChatSystem({ ...ctx, language: "fr", today: "2026-12-14" });
  assert.match(system, /R1 = Pale Ale/);
  assert.match(system, /B1 = Pale Ale #1/);
  assert.match(system, /S1 = Malt Pale/);
  assert.match(system, /Cuve 20 L/);

  const body = buildChatBody({
    system,
    messages: [],
    userText: "Passe cette recette sous 0,5 % ABV",
    attachment: { name: "pale-ale.pdf", mimeType: "application/pdf", data: "JVBERi0xLjQ=" },
    thinkingLevel: null,
  });
  assert.equal(body.contents[0].parts[0].inlineData.mimeType, "application/pdf");
  assert.equal(body.contents[0].parts[0].inlineData.data, "JVBERi0xLjQ=");

  const parsed = parseChatResponse(
    JSON.stringify({
      reply: "Voici la version **0,4 % ABV**.",
      thread_title: "Pale Ale sans alcool",
      actions: [
        {
          type: "save_recipe",
          recipe_ref: "R1",
          title: "Pale Ale 0.4%",
          recipe_type: "biere",
          batch_size_ref: 10,
          instructions: "Empâtage haut à 72 °C.",
          tags: ["sans-alcool"],
          phases: [{ name: "Empâtage", duration_value: 45, duration_unit: "minutes", temperature_target: 72 }],
          ingredients: [{ phase_index: 0, category: "grain", name: "Malt Pale", amount: 800, unit: "g", is_starter: false }],
        },
        { type: "add_shopping", recipe_title: "Pale Ale 0.4%", items: [{ name: "Levure LA-01", amount: 1, unit: "sachet", category: "levure" }] },
        { type: "add_journal", batch_ref: "B1", text: "Densité stable à 1.010", journal_category: "mesure" },
        { type: "update_stock", stock_ref: "S1", quantity: 1.2, unit: "kg" },
        { type: "remember", fact: "Préfère la levure LA-01 pour les sans alcool", category: "culture" },
      ],
    }),
    ctx,
  );
  assert.equal(parsed.threadTitle, "Pale Ale sans alcool");
  assert.equal(parsed.actions.length, 5);

  // Exécution des 5 cartes d'actions
  const rRes = await applyChatAction(db, parsed.actions[0]);
  assert.equal(rRes.recipeId, recipeId);
  assert.equal(rRes.version, 2, "nouvelle version de la recette R1");
  assert.equal((await getRecipeFull(db, recipeId)).recipe.title, "Pale Ale 0.4%");

  const sRes = await applyChatAction(db, parsed.actions[1]);
  assert.equal(sRes.count, 1);
  assert.equal((await listShopping(db))[0].name, "Levure LA-01");

  const jRes = await applyChatAction(db, parsed.actions[2]);
  assert.equal(jRes.batchId, batch.id);
  assert.equal((await getBatchFull(db, batch.id)).journal[0].content, "Densité stable à 1.010");

  await applyChatAction(db, parsed.actions[3]);
  const stockAfter = await db.query("select quantity, unit from ingredients where name = 'Malt Pale'");
  assert.equal(Number(stockAfter[0].quantity), 1.2);

  await applyChatAction(db, parsed.actions[4]);
  const mem = await listMemory(db);
  assert.equal(mem.length, 2);
});

test("découverte auto des modèles Gemini & askGeminiChat (filtre thought, repli 429, refresh 404)", async () => {
  store.clear();
  const sel = selectBestModels([
    { name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
  ]);
  assert.equal(sel.smart[0], "gemini-3.6-flash");
  assert.equal(sel.fast[0], "gemini-3.5-flash-lite");

  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("/v1beta/models?pageSize=100")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
      };
    }
    if (calls.length === 1) return { ok: false, status: 404, json: async () => ({ error: { message: "not found" } }) };
    if (calls.length === 3) return { ok: false, status: 429, json: async () => ({ error: { message: "quota" } }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "réflexion", thought: true }, { text: '{"reply":"ok"}' }] } }],
      }),
    };
  };

  const discovered = await discoverGeminiModels("cle-test", { fetchImpl, force: true });
  assert.equal(discovered.smart[0], "gemini-3.8-flash");

  store.clear();
  calls.length = 0;
  const out = await askGeminiChat({ contents: [] }, { tier: "smart", key: "cle-test", fetchImpl });
  assert.equal(out.text, '{"reply":"ok"}');
  assert.equal(out.model, "gemini-3.5-flash-lite");
});
