import { profile, socials } from "../data/content";
import { section } from "./section";

const fieldClass =
  "w-full border border-wire bg-panel px-4 py-3 text-paper placeholder:text-muted/70 transition-colors focus:border-signal focus:outline-none";
const labelClass = "mb-2 block font-mono text-sm text-muted";


const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
const turnstileSiteKey: string =
  import.meta.env.VITE_TURNSTILE_SITE_KEY || (import.meta.env.DEV ? TURNSTILE_TEST_SITE_KEY : "");

type Turnstile = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  getResponse(widgetId: string): string | undefined;
  reset(widgetId: string): void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
    onTurnstileLoad?: () => void;
  }
}

function loadTurnstile(): Promise<Turnstile> {
  return new Promise((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    window.onTurnstileLoad = () => (window.turnstile ? resolve(window.turnstile) : reject());
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad";
    script.async = true;
    script.onerror = () => reject(new Error("Turnstile indisponible"));
    document.head.appendChild(script);
  });
}

export function renderContact() {
  const links = socials
    .map((s) => `<a href="${s.url}" target="_blank" rel="noreferrer" class="border border-wire px-4 py-3 text-sm text-paper transition-colors hover:border-signal hover:text-signal">${s.label}</a>`)
    .join("");

  return section("contact", "contact", `
    <div class="mt-6 grid gap-12 md:grid-cols-[1fr_1.2fr] md:gap-16">
      <div>
        <h2 class="relative z-10 max-w-lg text-3xl leading-snug text-paper">Un projet, une question ? Écris-moi.</h2>
        <img src="/icon.svg" alt="" aria-hidden="true" class="mx-auto -mt-8 w-full max-w-sm object-contain md:-mt-12 md:max-w-md" />
      </div>

      <form id="contact-form" class="space-y-5" novalidate>
        <div class="grid gap-5 sm:grid-cols-2">
          <div>
            <label for="contact-name" class="${labelClass}">name<span class="text-signal">*</span></label>
            <input id="contact-name" name="name" type="text" required autocomplete="name" placeholder="Ton nom" class="${fieldClass}" />
          </div>
          <div>
            <label for="contact-email" class="${labelClass}">email<span class="text-signal">*</span></label>
            <input id="contact-email" name="email" type="email" required autocomplete="email" placeholder="toi@exemple.com" class="${fieldClass}" />
          </div>
        </div>
        <div>
          <label for="contact-subject" class="${labelClass}">sujet</label>
          <input id="contact-subject" name="subject" type="text" placeholder="Alternance, projet, question…" class="${fieldClass}" />
        </div>
        <div>
          <label for="contact-message" class="${labelClass}">message<span class="text-signal">*</span></label>
          <textarea id="contact-message" name="message" rows="6" required placeholder="Ton message…" class="${fieldClass} resize-y"></textarea>
        </div>
        <input type="text" name="_gotcha" tabindex="-1" autocomplete="off" class="hidden" aria-hidden="true" />
        <div id="contact-turnstile" class="empty:hidden"></div>
        <div class="flex flex-wrap items-center gap-3">
          <button type="submit" class="cursor-pointer border border-signal px-5 py-3 text-sm text-signal transition-colors hover:bg-signal hover:text-ink disabled:cursor-wait disabled:opacity-60">
            Envoyer le message
          </button>
          <div class="ml-auto flex flex-wrap gap-3">${links}</div>
          <p id="contact-status" role="status" aria-live="polite" class="basis-full font-mono text-sm empty:hidden"></p>
        </div>
      </form>
    </div>
  `);
}

export function initContactForm(): void {
  const form = document.querySelector<HTMLFormElement>("#contact-form");
  const status = document.querySelector<HTMLParagraphElement>("#contact-status");
  if (!form || !status) return;

  let startedAt = Date.now();

  const setStatus = (text: string, ok: boolean) => {
    status.textContent = text;
    status.classList.toggle("text-mint", ok);
    status.classList.toggle("text-signal", !ok);
  };

  let turnstile: Turnstile | undefined;
  let widgetId: string | undefined;
  const turnstileBox = document.querySelector<HTMLDivElement>("#contact-turnstile");
  if (turnstileSiteKey && turnstileBox) {
    loadTurnstile()
      .then((ts) => {
        turnstile = ts;
        widgetId = ts.render(turnstileBox, {
          sitekey: turnstileSiteKey,
          theme: "dark",
          appearance: "interaction-only",
          size: "flexible",
        });
      })
      .catch(() => setStatus("// La vérification anti-robot n'a pas pu se charger. Recharge la page.", false));
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    if (!form.checkValidity()) {
      form.reportValidity();
      setStatus("// Merci de remplir les champs requis.", false);
      return;
    }

    const token = turnstile && widgetId !== undefined ? turnstile.getResponse(widgetId) : "";
    if (!token) {
      setStatus("// Vérification anti-robot en cours… réessaie dans un instant.", false);
      return;
    }

    const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
    if (button) button.disabled = true;
    setStatus("// Envoi en cours…", true);

    try {
      const res = await fetch("/api/contact.php", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          "cf-turnstile-response": token,
          _elapsed: Date.now() - startedAt,
        }),
      });
      if (res.status === 429) {
        setStatus("// Trop de messages envoyés. Réessaie un peu plus tard.", false);
        return;
      }
      if (res.status === 403) {
        setStatus("// La vérification anti-robot a échoué. Réessaie.", false);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      form.reset();
      startedAt = Date.now();
      setStatus("// Message envoyé, merci ! Je te réponds vite.", true);
    } catch {
      setStatus(`// Échec de l'envoi. Écris-moi directement à ${profile.email}.`, false);
    } finally {
      if (button) button.disabled = false;
      if (turnstile && widgetId !== undefined) turnstile.reset(widgetId);
    }
  });
}
