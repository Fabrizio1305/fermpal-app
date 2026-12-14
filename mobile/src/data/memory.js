// Mémoire globale du brasseur (table `fermentation_memory`, schéma v4) :
// faits durables, préférences, matériel, objectifs (ex. sans alcool) et
// cultures habituelles injectés dans tous les fils du chat IA.
import { newId, nowIso } from "./rows.js";

const cleanText = (v) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
};

export async function listMemory(db) {
  return db.query("select * from fermentation_memory order by updated_at desc, id");
}

export async function addMemory(db, fact, { category = null, now } = {}) {
  const clean = cleanText(fact);
  if (!clean) throw new Error("memory_fact_required");
  const at = nowIso(now);
  const id = newId();
  await db.transaction(async () => {
    await db.run(
      "insert into fermentation_memory (id, fact, category, created_at, updated_at) values (?, ?, ?, ?, ?)",
      [id, clean.slice(0, 500), cleanText(category)?.slice(0, 60) || null, at, at],
    );
  });
  return id;
}

export async function updateMemory(db, id, fact, { category, now } = {}) {
  const clean = cleanText(fact);
  if (!clean) throw new Error("memory_fact_required");
  const at = nowIso(now);
  await db.transaction(async () => {
    const res =
      category !== undefined
        ? await db.run("update fermentation_memory set fact = ?, category = ?, updated_at = ? where id = ?", [clean.slice(0, 500), cleanText(category)?.slice(0, 60) || null, at, id])
        : await db.run("update fermentation_memory set fact = ?, updated_at = ? where id = ?", [clean.slice(0, 500), at, id]);
    if (res.changes !== 1) throw new Error("memory_not_found");
  });
}

export async function deleteMemory(db, id) {
  return db.transaction(async () => {
    const res = await db.run("delete from fermentation_memory where id = ?", [id]);
    return res.changes;
  });
}
