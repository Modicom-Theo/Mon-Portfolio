

type Secrets = {
  RESEND_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CONTACT_TO_EMAIL?: string;
  CONTACT_FROM_EMAIL?: string;
  ALLOWED_ORIGINS?: string;
};
type AppEnv = Env & Secrets;

const MIN_FILL_MS = 3000;

function json(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function clean(value: unknown, max: number, multiline = false): string {
  if (typeof value !== "string") return "";
  const text = multiline
    ? value.replace(/\r\n/g, "\n").replace(/[^\P{C}\n\t]/gu, "")
    : value.replace(/\p{C}+/gu, " ");
  return Array.from(text.trim()).slice(0, max).join("");
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function handleContact(request: Request, env: AppEnv): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "Méthode non autorisée." }, { Allow: "POST" });
  }

  if (!env.RESEND_API_KEY || !env.CONTACT_TO_EMAIL || !env.TURNSTILE_SECRET_KEY) {
    console.error("contact : RESEND_API_KEY, CONTACT_TO_EMAIL ou TURNSTILE_SECRET_KEY manquant");
    return json(500, { error: "Serveur mal configuré." });
  }

  const origin = request.headers.get("Origin") ?? "";
  const allowed = new Set([
    new URL(request.url).origin,
    ...(env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
  ]);
  if (!allowed.has(origin)) {
    return json(403, { error: "Origine non autorisée." });
  }

  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return json(415, { error: "Format non supporté." });
  }
  const raw = await request.text();
  if (raw.length > 20000) {
    return json(413, { error: "Requête trop volumineuse." });
  }
  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    payload = parsed as Record<string, unknown>;
  } catch {
    return json(400, { error: "Requête invalide." });
  }

  if (payload._gotcha) return json(200, { ok: true });
  if (typeof payload._elapsed !== "number") return json(400, { error: "Requête invalide." });
  if (payload._elapsed < MIN_FILL_MS) return json(200, { ok: true });

  // --- Champs. ---
  const name = clean(payload.name, 100);
  const email = clean(payload.email, 200);
  const subject = clean(payload.subject, 150);
  const message = clean(payload.message, 5000, true);
  if (!name || !message || !EMAIL_RE.test(email)) {
    return json(400, { error: "Champs manquants ou invalides." });
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";

  const token = payload["cf-turnstile-response"];
  if (typeof token !== "string" || !token || token.length > 2048) {
    return json(403, { error: "Vérification anti-robot manquante." });
  }
  const verifyRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
  });
  const verify = (await verifyRes.json().catch(() => null)) as { success?: boolean } | null;
  if (verify?.success !== true) {
    console.error("contact : Turnstile refusé", JSON.stringify(verify));
    return json(403, { error: "Vérification anti-robot échouée." });
  }

  const { success } = await env.CONTACT_LIMITER.limit({ key: ip });
  if (!success) {
    return json(429, { error: "Trop de messages. Réessaie plus tard." }, { "Retry-After": "60" });
  }

  const html =
    '<div style="font-family:system-ui,sans-serif;line-height:1.6;color:#14171f">' +
    `<p style="margin:0 0 4px"><strong>${escapeHtml(name)}</strong> &lt;${escapeHtml(email)}&gt;</p>` +
    (subject ? `<p style="margin:0 0 16px;color:#8a8f9c">${escapeHtml(subject)}</p>` : "") +
    `<p style="white-space:pre-wrap;border-left:3px solid #e8a33d;padding-left:12px">${escapeHtml(message)}</p>` +
    "</div>";

  const resendRes = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.CONTACT_FROM_EMAIL || "Portfolio <onboarding@resend.dev>",
      to: [env.CONTACT_TO_EMAIL],
      reply_to: email,
      subject: `[Portfolio] ${subject || `Message de ${name}`}`,
      html,
      text: `${message}\n\n— ${name} <${email}>`,
    }),
  });
  if (!resendRes.ok) {
    console.error(`contact : échec Resend (${resendRes.status})`, await resendRes.text());
    return json(502, { error: "L'envoi a échoué." });
  }

  return json(200, { ok: true });
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/contact") {
      return handleContact(request, env as AppEnv);
    }
    if (pathname.startsWith("/api/")) {
      return json(404, { error: "Introuvable." });
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
