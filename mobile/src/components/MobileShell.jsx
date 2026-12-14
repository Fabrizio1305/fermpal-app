// Coquille d'écran de l'app embarquée : en-tête épuré (accès directs Courses
// 🛒 et Paramètres ⚙️ en haut à droite, sans menu à ouvrir) + barre d'icônes
// rapides fixe en bas (modèle HortusPal / MyFrigo).
import Link from "next/link";
import { COLORS } from "@/lib/uiStyles";
import { useT } from "@/lib/i18n/useT";
import { useRoute } from "../router.jsx";

const TABS = [
  { key: "home", href: "/app", icon: "🏠", labelKey: "common.dashboard", match: (p) => p === "/app" },
  { key: "recipes", href: "/app/recipes", icon: "📖", labelKey: "common.recipes", match: (p) => p.startsWith("/app/recipes") },
  { key: "chat", href: "/app/chat", icon: "💬", labelKey: "chat.nav", match: (p) => p.startsWith("/app/chat") },
  { key: "batches", href: "/app/batches", icon: "🧪", labelKey: "common.batches", match: (p) => p.startsWith("/app/batches") },
  { key: "stock", href: "/app/stock", icon: "📦", labelKey: "common.stock", match: (p) => p.startsWith("/app/stock") },
];

const topIconBtn = (active) => ({
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 40,
  height: 40,
  borderRadius: 10,
  background: active ? COLORS.greenSoft : COLORS.soft,
  border: `1.5px solid ${active ? COLORS.green : COLORS.line}`,
  color: COLORS.text,
  textDecoration: "none",
  fontSize: 17,
  flexShrink: 0,
});

export function TopQuickActions() {
  const { t } = useT();
  const { pathname } = useRoute();
  const onShopping = pathname.startsWith("/app/shopping");
  const onSettings = pathname.startsWith("/app/settings") || pathname.startsWith("/app/backup");
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <Link href="/app/shopping" aria-label={t("nav.shopping")} title={t("nav.shopping")} data-testid="nav-shopping" style={topIconBtn(onShopping)}>
        🛒
      </Link>
      {!onSettings && (
        <Link href="/app/settings" aria-label={t("common.settings")} title={t("common.settings")} data-testid="nav-settings" style={topIconBtn(false)}>
          ⚙️
        </Link>
      )}
    </div>
  );
}

// Alias conservé pour RecipeEdit et BatchDetail qui montent l'en-tête eux-mêmes.
export const MobileMenu = TopQuickActions;

function BottomNav() {
  const { t } = useT();
  const { pathname } = useRoute();
  const labels = {
    home: t("common.dashboard"),
    recipes: t("common.recipes"),
    chat: t("chat.nav"),
    batches: t("common.batches"),
    stock: t("common.stock"),
  };
  return (
    <nav
      data-testid="bottom-nav"
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 60,
        display: "flex",
        background: COLORS.surface,
        borderTop: `1.5px solid ${COLORS.border}`,
        boxShadow: "0 -2px 12px rgba(0,0,0,0.08)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }}
    >
      {TABS.map((tab) => {
        const active = tab.match(pathname);
        const label = labels[tab.key];
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            data-testid={`nav-${tab.key}`}
            style={{
              flex: 1,
              minHeight: 56,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 2,
              textDecoration: "none",
              color: active ? COLORS.green : COLORS.muted,
              padding: "4px 2px",
            }}
          >
            <span style={{ fontSize: 21, lineHeight: 1, opacity: active ? 1 : 0.7 }}>{tab.icon}</span>
            <span style={{ fontSize: 11, fontWeight: active ? 800 : 500, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: 1.15 }}>
              {label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

export default function MobileShell({ title, back, backLabel, actions, children, bottomPadding = 88 }) {
  return (
    <div style={{ minHeight: "100vh", background: COLORS.bg, fontFamily: "'Inter', system-ui, sans-serif", paddingTop: "env(safe-area-inset-top)" }}>
      <div style={{ maxWidth: 640, margin: "0 auto", padding: `20px 20px calc(${bottomPadding}px + env(safe-area-inset-bottom, 0px))` }}>
        {back && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <Link href={back} style={{ fontSize: 13, color: COLORS.muted, textDecoration: "none" }}>
              ← {backLabel}
            </Link>
            <TopQuickActions />
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, gap: 8 }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: COLORS.green, letterSpacing: -0.3 }}>{title}</div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            {actions}
            {!back && <TopQuickActions />}
          </div>
        </div>
        {children}
      </div>
      <BottomNav />
    </div>
  );
}
