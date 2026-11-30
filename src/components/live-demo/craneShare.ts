// Sharing a challenge result: a link that dares someone to beat the time, the
// browser's share sheet or the clipboard, LinkedIn, and a downloadable card.

export interface Rival { name: string; time: number }

const NAME_MAX = 16;
const cleanName = (s: string) =>
  Array.from(s).filter((ch) => ch.charCodeAt(0) >= 32 && ch !== "<" && ch !== ">").join("").trim().slice(0, NAME_MAX);

/** The challenge in this page's address (?beat=41.2&from=Lars), if there is a sensible one. */
export const readRival = (): Rival | null => {
  try {
    const q = new URLSearchParams(window.location.search);
    const time = Number(q.get("beat"));
    if (!Number.isFinite(time) || time < 5 || time > 999) return null;
    return { name: cleanName(q.get("from") ?? "") || "?", time: Math.round(time * 10) / 10 };
  } catch {
    return null;
  }
};

export const challengeUrl = (total: number, name: string) => {
  const q = new URLSearchParams({ beat: total.toFixed(1) });
  const n = cleanName(name);
  if (n) q.set("from", n);
  return `${window.location.origin}/live-demo?${q.toString()}`;
};

export const linkedInShareUrl = (url: string) =>
  `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`;

/** Opens the share sheet where there is one (phones), otherwise copies text and link. */
export const shareOrCopy = async (title: string, text: string, url: string): Promise<"shared" | "copied" | "failed"> => {
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      return "shared";
    }
  } catch (e) {
    if ((e as DOMException)?.name === "AbortError") return "failed";
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    return "copied";
  } catch {
    return "failed";
  }
};

export interface CardData {
  heading: string;
  time: string;
  lines: string[];
  badge: string | null;
  footer: string;
  /** Company logo drawn on the right */
  logoUrl?: string;
}

/** Draws a 1200 × 630 result card (the size LinkedIn and others show best) and downloads it. */
export const downloadResultCard = async (card: CardData, filename: string) => {
  const W = 1200, H = 630;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  try { await document.fonts?.ready; } catch { /* draw with fallbacks */ }

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#071226");
  bg.addColorStop(1, "#0c2a45");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  // faint grid, like the site
  ctx.strokeStyle = "rgba(56, 189, 248, 0.07)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y <= H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  ctx.fillStyle = "#f2a516";
  ctx.fillRect(0, 0, 12, H);

  const sans = '"Barlow", "Segoe UI", Arial, sans-serif';
  const display = '"Syne", "Barlow", Arial, sans-serif';
  ctx.fillStyle = "#7dd3fc";
  ctx.font = `600 28px ${sans}`;
  ctx.fillText("MARITIME AUTOMATION", 72, 92);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = `700 46px ${display}`;
  ctx.fillText(card.heading, 72, 160);

  ctx.fillStyle = "#fbbf24";
  ctx.font = `800 150px ${display}`;
  ctx.fillText(card.time, 66, 330);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = `400 32px ${sans}`;
  card.lines.forEach((l, i) => ctx.fillText(l, 72, 400 + i * 46));

  if (card.badge) {
    ctx.font = `700 30px ${sans}`;
    const w = ctx.measureText(card.badge).width + 48;
    ctx.fillStyle = "rgba(34, 197, 94, 0.18)";
    ctx.strokeStyle = "#22c55e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(W - w - 72, 340, w, 64, 32);
    else ctx.rect(W - w - 72, 340, w, 64);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#86efac";
    ctx.fillText(card.badge, W - w - 48, 383);
  }

  ctx.fillStyle = "#94a3b8";
  ctx.font = `500 28px ${sans}`;
  ctx.fillText(card.footer, 72, H - 56);

  if (card.logoUrl) {
    try {
      const img = new Image();
      img.src = card.logoUrl;
      await img.decode();
      const r = 100, cx = W - 60 - r, cy = 175;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      const size = r * 1.6;
      ctx.drawImage(img, cx - size / 2, cy - size / 2, size, size);
    } catch { /* card without logo */ }
  }

  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
