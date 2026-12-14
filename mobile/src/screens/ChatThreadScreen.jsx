// Fil de discussion individuel (/app/chat/:id) :
// - contexte complet du carnet + mémoire globale
// - pièce jointe PDF (recette Brewfather…) ou photo envoyée nativement à Gemini
// - rendu Markdown sûr (sans dépendance) + cartes d'actions validables en 1 tap
// - routage Auto (complexité + préservation du cache implicite par fil).
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useT } from "@/lib/i18n/useT";
import { useToast } from "@/lib/UiContext";
import { btnP, btnS, card, COLORS, inp } from "@/lib/uiStyles";
import MobileShell from "../components/MobileShell.jsx";
import ChatActionCard from "../components/ChatActionCard.jsx";
import { aiErrorText } from "../components/CloudSection.jsx";
import { useDb } from "../App.jsx";
import { useRoute } from "../router.jsx";
import { appendMessage, applyChatAction, getThread, listMessages, setMessageActionState, updateThread } from "../data/chat.js";
import { isOnline } from "../data/cloudBackups.js";
import { buildChatBody, buildChatContext, buildChatSystem, chooseChatRouting, parseChatResponse } from "../ai/fermpalChat.js";
import { askGeminiChat, geminiChatMode, hasGeminiKey } from "../platform/gemini.js";
import { bytesToBase64 } from "../platform/http.js";
import { recordError } from "../platform/diagnostics.js";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 Mo

// Rendu Markdown léger et sûr (gras, code inline, titres, listes) sans dépendance externe.
function renderInline(line, keyPrefix) {
  const parts = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m;
  let idx = 0;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) parts.push(line.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) parts.push(<strong key={`${keyPrefix}-${idx++}`}>{tok.slice(2, -2)}</strong>);
    else parts.push(<code key={`${keyPrefix}-${idx++}`} style={{ background: COLORS.row, padding: "1px 4px", borderRadius: 4, fontSize: "0.92em" }}>{tok.slice(1, -1)}</code>);
    last = m.index + tok.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

function SimpleMarkdown({ text }) {
  const lines = String(text || "").split("\n");
  const blocks = [];
  let list = [];
  const flushList = (k) => {
    if (!list.length) return;
    blocks.push(
      <ul key={`ul-${k}`} style={{ margin: "6px 0", paddingLeft: 18 }}>
        {list.map((item, j) => (
          <li key={j} style={{ marginBottom: 3 }}>{renderInline(item, `li-${k}-${j}`)}</li>
        ))}
      </ul>,
    );
    list = [];
  };
  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    const bullet = /^[-*•]\s+(.*)$/.exec(line.trim());
    if (bullet) {
      list.push(bullet[1]);
      return;
    }
    flushList(i);
    if (!line.trim()) return;
    const h = /^(#{1,3})\s+(.*)$/.exec(line.trim());
    if (h) {
      blocks.push(
        <div key={`h-${i}`} style={{ fontWeight: 800, fontSize: h[1].length === 1 ? 15.5 : 14, marginTop: blocks.length ? 8 : 0, marginBottom: 4, color: COLORS.text }}>
          {renderInline(h[2], `ht-${i}`)}
        </div>,
      );
    } else {
      blocks.push(
        <p key={`p-${i}`} style={{ margin: blocks.length ? "6px 0 0" : 0 }}>
          {renderInline(line, `pt-${i}`)}
        </p>,
      );
    }
  });
  flushList(lines.length);
  return <>{blocks}</>;
}

async function readAttachment(file) {
  if (file.size > MAX_ATTACHMENT_BYTES) throw Object.assign(new Error("file_too_large"), { code: "file_too_large" });
  const mimeType = file.type || (file.name?.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { name: file.name || "fichier", mimeType, data: bytesToBase64(bytes), size: bytes.length };
}

export default function ChatThreadScreen() {
  const { db } = useDb();
  const { params } = useRoute();
  const threadId = params.id;
  const { t, lang } = useT();
  const toast = useToast();

  const [thread, setThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(null); // { name, mimeType, data, size }
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const fileRef = useRef(null);
  const endRef = useRef(null);
  const keyReady = hasGeminiKey();
  const online = isOnline();

  const load = async () => {
    const [th, msgs] = await Promise.all([getThread(db, threadId), listMessages(db, threadId)]);
    setThread(th);
    setMessages(msgs);
  };

  useEffect(() => {
    load().catch((e) => setError(e?.message || String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, threadId]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [messages.length, sending]);

  const onFilePick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setError("");
      setPending(await readAttachment(file));
    } catch (err) {
      setError(err?.code === "file_too_large" ? t("chat.fileTooLarge") : err?.message || String(err));
    }
  };

  const send = async (overrideText = null) => {
    const text = String(overrideText ?? input).trim();
    const attachment = overrideText ? null : pending;
    if (sending || (!text && !attachment)) return;
    if (!keyReady) {
      setError(t("chat.noKey"));
      return;
    }

    setSending(true);
    setError("");
    if (!overrideText) setInput("");
    if (attachment) setPending(null);

    try {
      const historyBefore = messages;
      await appendMessage(db, threadId, { role: "user", text, attachment_name: attachment?.name || null });
      setMessages(await listMessages(db, threadId));

      const ctx = await buildChatContext(db);
      const today = new Date().toISOString().slice(0, 10);
      const system = buildChatSystem({
        summary: ctx.summary,
        memory: ctx.memory,
        recipeLines: ctx.recipeLines,
        batchLines: ctx.batchLines,
        stockLines: ctx.stockLines,
        language: lang,
        today,
      });

      const routing = chooseChatRouting({
        userText: text,
        hasAttachment: !!attachment,
        threadTier: thread?.model_tier || null,
        mode: geminiChatMode(),
      });

      const body = buildChatBody({
        system,
        messages: historyBefore,
        userText: text,
        attachment,
        thinkingLevel: routing.thinkingLevel,
      });

      const { text: rawReply } = await askGeminiChat(body, { tier: routing.tier });
      const parsed = parseChatResponse(rawReply, ctx);

      await appendMessage(db, threadId, { role: "assistant", text: parsed.reply, actions: parsed.actions });

      const patch = {};
      if (routing.tier === "smart" && thread?.model_tier !== "smart") patch.model_tier = "smart";
      if (parsed.threadTitle && historyBefore.length === 0) patch.title = parsed.threadTitle;
      if (Object.keys(patch).length) await updateThread(db, threadId, patch);

      await load();
    } catch (err) {
      recordError("chat", err);
      setError(aiErrorText(t, err?.code) || t("ai.error"));
      await load().catch(() => {});
    } finally {
      setSending(false);
    }
  };

  const onApplyAction = async (messageId, action) => {
    try {
      const res = await applyChatAction(db, action);
      await setMessageActionState(db, messageId, action.id, "applied", res);
      await load();
      toast(t("chat.actionApplied"));
    } catch (err) {
      recordError("chat_action", err);
      toast(t("common.error") + (err?.message || String(err)), "error");
    }
  };

  const onDismissAction = async (messageId, action) => {
    await setMessageActionState(db, messageId, action.id, "dismissed");
    await load();
  };

  const suggestions = [t("chat.suggestStock"), t("chat.suggestLowAbv"), t("chat.suggestPdf")];

  return (
    <MobileShell title={thread?.title || t("chat.title")} back="/app/chat" backLabel={t("chat.title")} bottomPadding={165}>
      {!keyReady && (
        <div style={{ ...card, marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }} data-testid="chat-no-key">
          <div style={{ fontSize: 13, color: COLORS.muted }}>{t("chat.noKey")}</div>
          <Link href="/app/settings" style={{ ...btnP, textDecoration: "none", textAlign: "center" }}>
            {t("ai.gateCta")}
          </Link>
        </div>
      )}

      {!online && <div style={{ ...card, marginBottom: 12, fontSize: 12.5, color: COLORS.amberText }}>{t("ai.offline")}</div>}

      {messages.length === 0 && !sending && (
        <div style={{ ...card, marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 13, color: COLORS.muted, lineHeight: 1.5 }}>{t("chat.welcome")}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {suggestions.map((s) => (
              <button key={s} type="button" onClick={() => send(s)} disabled={!keyReady || sending} style={{ ...btnS, textAlign: "left", fontSize: 12.5, padding: "8px 12px" }}>
                ✨ {s}
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="chat-messages">
        {messages.map((m) => {
          const isUser = m.role === "user";
          return (
            <div
              key={m.id}
              data-testid={isUser ? "chat-msg-user" : "chat-msg-assistant"}
              style={{
                alignSelf: isUser ? "flex-end" : "stretch",
                maxWidth: isUser ? "88%" : "100%",
                padding: "10px 13px",
                borderRadius: 14,
                background: isUser ? COLORS.green : COLORS.surface,
                color: isUser ? COLORS.onGreen : COLORS.text,
                border: isUser ? "none" : `1px solid ${COLORS.border}`,
                fontSize: 13.5,
                lineHeight: 1.55,
              }}
            >
              {m.attachment_name && (
                <div style={{ fontSize: 11.5, opacity: 0.9, marginBottom: m.text ? 4 : 0, fontWeight: 600 }}>
                  📎 {m.attachment_name}
                </div>
              )}
              {m.text && (isUser ? <div style={{ whiteSpace: "pre-wrap" }}>{m.text}</div> : <SimpleMarkdown text={m.text} />)}
              {!isUser &&
                (m.actions || []).map((act) => (
                  <ChatActionCard
                    key={act.id}
                    action={act}
                    onApply={(a) => onApplyAction(m.id, a)}
                    onDismiss={(a) => onDismissAction(m.id, a)}
                  />
                ))}
            </div>
          );
        })}
        {sending && (
          <div style={{ ...card, fontSize: 13, color: COLORS.muted }} data-testid="chat-thinking">
            ⏳ {t("chat.thinking")}
          </div>
        )}
        <div ref={endRef} />
      </div>

      {error && (
        <div style={{ marginTop: 10, fontSize: 12.5, color: COLORS.danger, fontWeight: 600 }} data-testid="chat-error">
          {error}
        </div>
      )}

      <div
        style={{
          position: "fixed",
          left: 0,
          right: 0,
          bottom: "calc(58px + env(safe-area-inset-bottom, 0px))",
          background: COLORS.bg,
          borderTop: `1px solid ${COLORS.border}`,
          padding: "8px 12px",
          zIndex: 50,
        }}
      >
        <div style={{ maxWidth: 640, margin: "0 auto", display: "flex", flexDirection: "column", gap: 6 }}>
          {pending && (
            <div data-testid="chat-pending-file" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "5px 10px", background: COLORS.greenSoft, borderRadius: 8, fontSize: 12, color: COLORS.green, fontWeight: 600 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>📎 {pending.name}</span>
              <button type="button" onClick={() => setPending(null)} style={{ background: "none", border: "none", color: COLORS.green, cursor: "pointer", fontWeight: 800 }} aria-label={t("common.delete")}>
                ✕
              </button>
            </div>
          )}
          <div style={{ display: "flex", gap: 6, alignItems: "flex-end" }}>
            <button type="button" onClick={() => fileRef.current?.click()} disabled={sending} style={{ ...btnS, padding: "10px 12px", minWidth: 44 }} title={t("chat.attach")} aria-label={t("chat.attach")}>
              📎
            </button>
            <input ref={fileRef} type="file" accept="application/pdf,image/*" onChange={onFilePick} style={{ display: "none" }} data-testid="chat-file-input" />
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={t("chat.inputPlaceholder")}
              rows={1}
              style={{ ...inp, flex: 1, resize: "none", fontFamily: "inherit", maxHeight: 110 }}
              data-testid="chat-input"
            />
            <button type="button" onClick={() => send()} disabled={sending || !keyReady || (!input.trim() && !pending)} style={{ ...btnP, padding: "10px 14px", opacity: sending || !keyReady || (!input.trim() && !pending) ? 0.55 : 1 }} data-testid="chat-send">
              ➤
            </button>
          </div>
        </div>
      </div>
    </MobileShell>
  );
}
