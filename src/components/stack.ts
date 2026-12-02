import { stack, type Tech } from "../data/content";
import { section } from "./section";

function icon(tech: Tech) {
  return `<svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="${tech.icon.path}" />
  </svg>`;
}

export function renderStack() {
  const chips = stack
    .map(
      (tech) => `
        <span class="inline-flex items-center gap-2 border border-wire px-3 py-1.5 font-mono text-sm text-paper transition-colors duration-200 hover:border-signal hover:text-signal">
          ${icon(tech)}
          ${tech.name}
        </span>`
    )
    .join("");

  return section("stack", "stack", `<div class="mt-6 flex flex-wrap gap-3">${chips}</div>`);
}