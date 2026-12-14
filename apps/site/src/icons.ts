// Marks drawn inline so they take the text colour (currentColor) in both themes.
import type { Os } from "./platform";

const svg = (body: string, viewBox = "0 0 24 24") =>
  `<svg viewBox="${viewBox}" width="18" height="18" fill="currentColor" aria-hidden="true">${body}</svg>`;

export const GITHUB = svg(
  `<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>`,
  "0 0 16 16",
);

const APPLE = svg(
  `<path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/>`,
);

const WINDOWS = svg(
  `<path d="M2 3.5 10.5 2.3v8.9H2zM11.7 2.1 22 .7v10.5H11.7zM2 12.8h8.5v8.9L2 20.5zM11.7 12.8H22v10.5l-10.3-1.4z"/>`,
);

// A plain penguin: head, body, belly and eyes cut out, two feet.
const LINUX = svg(
  `<defs><mask id="tux-cut"><rect width="24" height="24" fill="#fff"/><ellipse cx="12" cy="15.6" rx="3.4" ry="4.6" fill="#000"/><circle cx="10.6" cy="5.6" r=".95" fill="#000"/><circle cx="13.4" cy="5.6" r=".95" fill="#000"/></mask></defs>` +
    `<g mask="url(#tux-cut)"><circle cx="12" cy="6.2" r="4.4"/><ellipse cx="12" cy="14.2" rx="6.2" ry="7.2"/></g>` +
    `<path d="M11 7.6h2l-1 1.3z"/><ellipse cx="8.2" cy="21.6" rx="2.8" ry="1.3"/><ellipse cx="15.8" cy="21.6" rx="2.8" ry="1.3"/>`,
);

export const OS_ICON: Record<Os, string> = { mac: APPLE, windows: WINDOWS, linux: LINUX };

export const SUN = svg(
  `<circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
);
export const MOON = svg(
  `<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>`,
);
