// Fils de discussion du chatbot IA (`chat_threads` & `chat_messages`, schéma v4)
// et exécution validée en 1 tap des cartes d'actions proposées par l'IA.
import { newId, nowIso } from "./rows.js";
import { saveRecipe } from "./recipes.js";
import { addShoppingRows } from "./shopping.js";
import { addJournalEntry } from "./batches.js";
import { runStockOperation } from "./stockOperations.js";
import { addMemory } from "./memory.js";

function parseActions(raw) {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// --- Fils de discussion -------------------------------------------------------

export async function listThreads(db) {
  const rows = await db.query(
    `select t.*,
            (select count(*) from chat_messages m where m.thread_id = t.id) as message_count,
            (select m.text from chat_messages m where m.thread_id = t.id order by m.created_at desc, m.rowid desc limit 1) as last_text
       from chat_threads t
      order by t.updated_at desc, t.id`,
  );
  return rows.map((r) => ({ ...r, message_count: Number(r.message_count || 0), last_text: r.last_text || "" }));
}

export async function getThread(db, id) {
  return (await db.query("select * from chat_threads where id = ?", [id]))[0] || null;
}

export async function createThread(db, { title = "Nouvelle discussion", now } = {}) {
  const at = nowIso(now);
  const id = newId();
  const clean = String(title || "").trim().slice(0, 120) || "Nouvelle discussion";
  await db.transaction(async () => {
    await db.run(
      "insert into chat_threads (id, title, model_tier, created_at, updated_at) values (?, ?, null, ?, ?)",
      [id, clean, at, at],
    );
  });
  return id;
}

export async function updateThread(db, id, patch = {}, { now } = {}) {
  const at = nowIso(now);
  await db.transaction(async () => {
    const current = await getThread(db, id);
    if (!current) throw new Error("thread_not_found");
    const title = patch.title !== undefined ? String(patch.title || "").trim().slice(0, 120) || current.title : current.title;
    const modelTier = patch.model_tier !== undefined ? patch.model_tier : current.model_tier;
    await db.run("update chat_threads set title = ?, model_tier = ?, updated_at = ? where id = ?", [title, modelTier ?? null, at, id]);
  });
}

export async function deleteThread(db, id) {
  await db.transaction(async () => {
    await db.run("delete from chat_threads where id = ?", [id]);
  });
}

// --- Messages -----------------------------------------------------------------

export async function listMessages(db, threadId) {
  const rows = await db.query("select * from chat_messages where thread_id = ? order by created_at asc, rowid asc", [threadId]);
  return rows.map((r) => ({ ...r, actions: parseActions(r.actions) }));
}

export async function appendMessage(db, threadId, { role, text = "", attachment_name = null, actions = [], now } = {}) {
  if (!["user", "assistant"].includes(role)) throw new Error("bad_role");
  const at = nowIso(now);
  const id = newId();
  await db.transaction(async () => {
    const th = await getThread(db, threadId);
    if (!th) throw new Error("thread_not_found");
    await db.run(
      "insert into chat_messages (id, thread_id, role, text, attachment_name, actions, created_at) values (?, ?, ?, ?, ?, ?, ?)",
      [id, threadId, role, String(text || ""), attachment_name ? String(attachment_name).slice(0, 180) : null, JSON.stringify(Array.isArray(actions) ? actions : []), at],
    );
    await db.run("update chat_threads set updated_at = ? where id = ?", [at, threadId]);
  });
  return id;
}

export async function setMessageActionState(db, messageId, actionId, status, extra = {}) {
  return db.transaction(async () => {
    const row = (await db.query("select actions from chat_messages where id = ?", [messageId]))[0];
    if (!row) throw new Error("message_not_found");
    const list = parseActions(row.actions);
    const next = list.map((a) => (a.id === actionId ? { ...a, status, ...extra } : a));
    await db.run("update chat_messages set actions = ? where id = ?", [JSON.stringify(next), messageId]);
    return next;
  });
}

// --- Exécution d'une carte d'action validée par l'utilisateur -----------------

export async function applyChatAction(db, action, { now } = {}) {
  if (!action || typeof action !== "object") throw new Error("bad_action");

  switch (action.type) {
    case "save_recipe": {
      const phases = (action.phases || []).map((p, i) => ({
        key: `p${i}`,
        name: p.name,
        duration_value: p.duration_value ?? null,
        duration_unit: p.duration_unit || "jours",
        temperature_target: p.temperature_target ?? null,
        notes: p.notes || null,
      }));
      const ingredients = (action.ingredients || []).map((ing) => ({
        phaseKey: phases[ing.phase_index]?.key || phases[0]?.key || null,
        category: ing.category || "autre",
        name: ing.name,
        amount: ing.amount ?? 0,
        unit: ing.unit || "g",
        timing: ing.timing || null,
        is_starter: ing.is_starter ? 1 : 0,
      }));
      const res = await saveRecipe(db, {
        id: action.recipe_id || null,
        recipe: {
          title: action.title,
          type: action.recipe_type || "hybride",
          source_type: "ai",
          is_ai_generated: 1,
          batch_size_ref: action.batch_size_ref ?? null,
          style: action.style || null,
          instructions: action.instructions || null,
          tags: Array.isArray(action.tags) ? action.tags : [],
        },
        phases,
        ingredients,
      });
      return { recipeId: res.id, version: res.version };
    }
    case "add_shopping": {
      const ids = await addShoppingRows(
        db,
        (action.items || []).map((it) => ({
          name: it.name,
          amount: it.amount ?? null,
          unit: it.unit || "g",
          category: it.category || "autre",
          source: "recipe_ai",
          recipe_title: action.recipe_title || null,
        })),
        { now },
      );
      return { count: ids.length };
    }
    case "add_journal": {
      if (!action.batch_id) throw new Error("batch_required");
      const entry = await addJournalEntry(db, action.batch_id, {
        content: action.text,
        category: action.journal_category || "observation",
        now,
      });
      return { batchId: action.batch_id, entryId: entry?.id || null };
    }
    case "update_stock": {
      if (action.stock_id) {
        const prior = (await db.query("select * from ingredients where id = ?", [action.stock_id]))[0];
        if (!prior) throw new Error("stock_not_found");
        const values = {
          name: action.name || prior.name,
          quantity: Number(action.quantity),
          unit: action.unit || prior.unit,
          category: action.category || prior.category,
          ...(action.expiry_date ? { expiry_date: action.expiry_date } : {}),
        };
        const out = await runStockOperation(db, {
          kind: "stock_update",
          payload: { stockId: prior.id, expectedRevision: Number(prior.stock_revision), values },
        }, { now });
        return { stockId: out.stock?.id || prior.id };
      }
      const row = {
        name: action.name,
        quantity: Number(action.quantity),
        unit: action.unit || "g",
        category: action.category || "autre",
        ...(action.expiry_date ? { expiry_date: action.expiry_date } : {}),
      };
      const out = await runStockOperation(db, { kind: "stock_create", payload: { rows: [row] } }, { now });
      return { stockId: out.stocks?.[0]?.id || null };
    }
    case "remember": {
      const memoryId = await addMemory(db, action.fact, { category: action.category || null, now });
      return { memoryId };
    }
    default:
      throw new Error(`unknown_action:${action.type}`);
  }
}
