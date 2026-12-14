// Carte d'action proposée par le chatbot IA, validable en 1 tap (modèle HortusPal).
// Aucune donnée n'est écrite dans le carnet sans accord explicite de l'utilisateur.
import { useState } from "react";
import Link from "next/link";
import { RECIPE_TYPES, typeLabel } from "@/lib/recipeTypes";
import { btnP, btnS, COLORS } from "@/lib/uiStyles";
import { useT } from "@/lib/i18n/useT";

const EMOJI = {
  save_recipe: "📖",
  add_shopping: "🛒",
  add_journal: "📓",
  update_stock: "📦",
  remember: "🧠",
};

export default function ChatActionCard({ action, onApply, onDismiss }) {
  const { t, lang } = useT();
  const [busy, setBusy] = useState(false);

  if (action.status === "dismissed") {
    return (
      <div data-testid="chat-action-dismissed" style={{ marginTop: 8, fontSize: 12, color: COLORS.muted, fontStyle: "italic" }}>
        {EMOJI[action.type] || "•"} {t(`chat.act.${action.type}`)} — {t("chat.actionDismissed")}
      </div>
    );
  }

  if (action.status === "applied") {
    const label = action.title || action.batch_title || action.name || action.fact?.slice(0, 40) || "";
    const href =
      action.type === "save_recipe" && action.recipeId
        ? `/app/recipes/${action.recipeId}`
        : action.type === "add_journal" && action.batchId
          ? `/app/batches/${action.batchId}`
          : action.type === "add_shopping"
            ? "/app/shopping"
            : action.type === "update_stock"
              ? "/app/stock"
              : null;
    return (
      <div
        data-testid="chat-action-applied"
        style={{
          marginTop: 8,
          padding: "8px 11px",
          borderRadius: 10,
          background: COLORS.greenSoft,
          border: `1px solid ${COLORS.greenSoftBorder}`,
          color: COLORS.green,
          fontSize: 12.5,
          fontWeight: 700,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span>
          ✓ {t("chat.actionApplied")} · {t(`chat.act.${action.type}`)}
          {label ? ` (${label})` : ""}
        </span>
        {href && (
          <Link href={href} style={{ color: COLORS.green, fontSize: 12, textDecoration: "underline" }}>
            {t("chat.openResult")} →
          </Link>
        )}
      </div>
    );
  }

  const summary = () => {
    switch (action.type) {
      case "save_recipe": {
        const icon = RECIPE_TYPES[action.recipe_type]?.icon || "🧪";
        const meta = [
          typeLabel(action.recipe_type, lang),
          action.batch_size_ref ? `${action.batch_size_ref} L` : null,
          action.style || null,
          t("chat.recipeSummaryCounts", { phases: (action.phases || []).length, ingredients: (action.ingredients || []).length }),
        ].filter(Boolean);
        return (
          <>
            <div style={{ fontWeight: 700, color: COLORS.text }}>
              {icon} {action.title}
            </div>
            <div style={{ color: COLORS.muted, fontSize: 12, marginTop: 2 }}>{meta.join(" · ")}</div>
            {action.existing_title && (
              <div style={{ color: COLORS.amberText, fontSize: 11.5, marginTop: 3 }}>
                {t("chat.newVersionOf", { title: action.existing_title })}
              </div>
            )}
          </>
        );
      }
      case "add_shopping":
        return (
          <>
            {action.recipe_title && <div style={{ fontWeight: 700, color: COLORS.text, marginBottom: 3 }}>{action.recipe_title}</div>}
            <div style={{ color: COLORS.muted, fontSize: 12 }}>
              {(action.items || []).map((it) => `${it.name}${it.amount != null ? ` (${it.amount} ${it.unit})` : ""}`).join(" · ")}
            </div>
          </>
        );
      case "add_journal":
        return (
          <>
            <div style={{ fontWeight: 700, color: COLORS.text }}>{action.batch_title}</div>
            <div style={{ color: COLORS.muted, marginTop: 2, whiteSpace: "pre-wrap" }}>{action.text}</div>
          </>
        );
      case "update_stock":
        return (
          <div style={{ color: COLORS.text }}>
            <strong>{action.name}</strong> · {action.quantity} {action.unit}
            {action.expiry_date ? ` · ${action.expiry_date}` : ""}
          </div>
        );
      case "remember":
        return (
          <div style={{ color: COLORS.text }}>
            {action.category && <span style={{ fontWeight: 700, color: COLORS.green }}>[{action.category}] </span>}
            {action.fact}
          </div>
        );
      default:
        return null;
    }
  };

  const apply = async () => {
    setBusy(true);
    try {
      await onApply(action);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="chat-action-card"
      data-action-type={action.type}
      style={{
        marginTop: 8,
        padding: 11,
        borderRadius: 12,
        background: COLORS.bg,
        border: `1.5px solid ${COLORS.border}`,
        fontSize: 13,
        lineHeight: 1.45,
      }}
    >
      <div style={{ fontSize: 11.5, fontWeight: 800, color: COLORS.green, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 6 }}>
        {EMOJI[action.type] || "✨"} {t(`chat.act.${action.type}`)}
      </div>
      <div style={{ marginBottom: 10 }}>{summary()}</div>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" disabled={busy} onClick={apply} data-testid="chat-action-apply" style={{ ...btnP, flex: 1, padding: "8px 12px", fontSize: 13 }}>
          {busy ? "…" : t("chat.actionApply")}
        </button>
        <button type="button" disabled={busy} onClick={() => onDismiss(action)} data-testid="chat-action-dismiss" style={{ ...btnS, padding: "8px 12px", fontSize: 13 }}>
          {t("chat.actionDismiss")}
        </button>
      </div>
    </div>
  );
}
