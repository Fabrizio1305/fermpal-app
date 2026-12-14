// Liste des fils de discussion du chatbot IA (/app/chat) + accès à la mémoire globale.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { localeFor } from "@/lib/i18n";
import { useT } from "@/lib/i18n/useT";
import { useConfirm, useToast } from "@/lib/UiContext";
import { btnP, btnS, card, COLORS, inp } from "@/lib/uiStyles";
import MobileShell from "../components/MobileShell.jsx";
import { useDb } from "../App.jsx";
import { createThread, deleteThread, listThreads, updateThread } from "../data/chat.js";
import { addMemory, deleteMemory, listMemory } from "../data/memory.js";
import { hasGeminiKey } from "../platform/gemini.js";

function fmtDate(iso, lang) {
  if (!iso) return "";
  return new Date(iso).toLocaleString(localeFor(lang), { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function ChatListScreen() {
  const { db } = useDb();
  const { t, lang } = useT();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [threads, setThreads] = useState(null);
  const [memory, setMemory] = useState([]);
  const [showMemory, setShowMemory] = useState(false);
  const [newFact, setNewFact] = useState("");
  const [busy, setBusy] = useState(false);
  const keyReady = hasGeminiKey();

  const load = async () => {
    const [th, mem] = await Promise.all([listThreads(db), listMemory(db)]);
    setThreads(th);
    setMemory(mem);
  };

  useEffect(() => {
    load().catch((e) => toast(t("common.error") + (e?.message || String(e)), "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  const newThread = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const id = await createThread(db, { title: t("chat.new") });
      router.push(`/app/chat/${id}`);
    } catch (e) {
      toast(t("common.error") + (e?.message || String(e)), "error");
    } finally {
      setBusy(false);
    }
  };

  const rename = async (th) => {
    const next = window.prompt(t("chat.renamePrompt"), th.title);
    if (!next || !next.trim()) return;
    try {
      await updateThread(db, th.id, { title: next.trim() });
      await load();
    } catch (e) {
      toast(t("common.error") + (e?.message || String(e)), "error");
    }
  };

  const remove = async (th) => {
    if (!(await confirm(t("chat.deleteConfirm", { title: th.title })))) return;
    try {
      await deleteThread(db, th.id);
      await load();
    } catch (e) {
      toast(t("common.error") + (e?.message || String(e)), "error");
    }
  };

  const saveFact = async (e) => {
    e.preventDefault();
    if (!newFact.trim()) return;
    try {
      await addMemory(db, newFact.trim());
      setNewFact("");
      await load();
    } catch (err) {
      toast(t("common.error") + (err?.message || String(err)), "error");
    }
  };

  const removeFact = async (id) => {
    try {
      await deleteMemory(db, id);
      await load();
    } catch (err) {
      toast(t("common.error") + (err?.message || String(err)), "error");
    }
  };

  return (
    <MobileShell title={`💬 ${t("chat.title")}`}>
      {!keyReady && (
        <div style={{ ...card, marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }} data-testid="chat-no-key">
          <div style={{ fontSize: 14, fontWeight: 700, color: COLORS.text }}>{t("ai.gateTitle")}</div>
          <div style={{ fontSize: 13, color: COLORS.muted, lineHeight: 1.5 }}>{t("chat.noKey")}</div>
          <Link href="/app/settings" style={{ ...btnP, textDecoration: "none", textAlign: "center" }}>
            {t("ai.gateCta")}
          </Link>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <button type="button" onClick={newThread} disabled={busy} data-testid="chat-new-btn" style={{ ...btnP, flex: 1 }}>
          + {t("chat.new")}
        </button>
        <button type="button" onClick={() => setShowMemory((v) => !v)} data-testid="chat-memory-toggle" style={btnS}>
          🧠 {t("chat.memoryBtn", { count: memory.length })}
        </button>
      </div>

      {showMemory && (
        <div style={{ ...card, marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }} data-testid="chat-memory-panel">
          <div style={{ fontSize: 14, fontWeight: 700, color: COLORS.text }}>{t("chat.memoryTitle")}</div>
          <div style={{ fontSize: 12.5, color: COLORS.muted, lineHeight: 1.5 }}>{t("chat.memoryHint")}</div>
          <form onSubmit={saveFact} style={{ display: "flex", gap: 6 }}>
            <input value={newFact} onChange={(e) => setNewFact(e.target.value)} placeholder={t("chat.memoryPlaceholder")} style={{ ...inp, flex: 1 }} data-testid="chat-memory-input" />
            <button type="submit" disabled={!newFact.trim()} style={btnP} data-testid="chat-memory-add">
              +
            </button>
          </form>
          {memory.length === 0 ? (
            <div style={{ fontSize: 12.5, color: COLORS.faint }}>{t("chat.memoryEmpty")}</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {memory.map((m) => (
                <div key={m.id} data-testid="chat-memory-item" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "6px 8px", background: COLORS.row, borderRadius: 8, fontSize: 12.5, color: COLORS.text }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {m.category && <strong style={{ color: COLORS.green }}>[{m.category}] </strong>}
                    {m.fact}
                  </span>
                  <button type="button" className="action-btn danger" onClick={() => removeFact(m.id)} aria-label={t("common.delete")} title={t("common.delete")}>
                    🗑️
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {threads === null ? null : threads.length === 0 ? (
        <div style={{ ...card, textAlign: "center", padding: 28 }}>
          <div style={{ fontSize: 28, marginBottom: 8 }}>💬</div>
          <div style={{ fontSize: 13, color: COLORS.muted, lineHeight: 1.6 }}>{t("chat.emptyList")}</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="chat-thread-list">
          {threads.map((th) => (
            <div key={th.id} data-testid="chat-thread-item" style={{ ...card, padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Link href={`/app/chat/${th.id}`} style={{ flex: 1, minWidth: 0, textDecoration: "none" }}>
                <div style={{ fontSize: 14.5, fontWeight: 700, color: COLORS.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {th.title}
                </div>
                {th.last_text && (
                  <div style={{ fontSize: 12.5, color: COLORS.muted, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {th.last_text}
                  </div>
                )}
                <div style={{ fontSize: 11.5, color: COLORS.faint, marginTop: 4 }}>
                  {t("chat.messagesCount", { count: th.message_count })} · {fmtDate(th.updated_at, lang)}
                </div>
              </Link>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button type="button" className="action-btn" onClick={() => rename(th)} title={t("chat.rename")} aria-label={t("chat.rename")}>
                  ✏️
                </button>
                <button type="button" className="action-btn danger" onClick={() => remove(th)} title={t("common.delete")} aria-label={t("common.delete")}>
                  🗑️
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </MobileShell>
  );
}
