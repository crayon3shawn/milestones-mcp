/**
 * ui-theme: shared visual tokens for sub-tracker-mcp, milestones-mcp and fitness-training-mcp.
 * Copy this file verbatim between repos; app-specific CSS goes elsewhere.
 *
 * Frosted glass (.glass) over a soft background gradient, light + dark via
 * prefers-color-scheme, system fonts, a 4px spacing scale. Text colours are chosen
 * for WCAG AA against the *solid* fallback surface, and the glass surface stays at
 * least 80% opaque so contrast holds on top of the blur. Solid fallback when
 * backdrop-filter is unsupported or prefers-reduced-transparency is set.
 *
 * Plain CSS, no backticks or dollar-brace sequences, so it can be embedded in String.raw.
 */
export const UI_THEME_CSS = `
:root {
  color-scheme: light dark;
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-5: 24px; --space-6: 32px;
  --radius-sm: 8px; --radius: 14px; --radius-lg: 20px;
  --text-xs: 12px; --text-sm: 13px; --text-md: 14px; --text-lg: 18px; --text-xl: 22px;

  --bg: #eef1f6;
  --bg-grad: radial-gradient(1200px 600px at 10% -10%, #dfe7f5 0%, transparent 60%),
             radial-gradient(900px 500px at 110% 10%, #efe6f3 0%, transparent 55%), #eef1f6;
  --surface: rgba(255, 255, 255, 0.82);
  --surface-solid: #ffffff;
  --surface-2: rgba(15, 23, 42, 0.05);
  --line: rgba(15, 23, 42, 0.12);
  --text: #111827;   /* 16:1 on white */
  --muted: #4b5563;  /* 7.5:1 on white */
  --dim: #6b7280;    /* 4.8:1 on white */
  --accent: #1d4ed8; /* 6.7:1 on white */
  --accent-contrast: #ffffff;
  --positive: #0f766e;
  --warn: #92400e;
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.06);
  --blur: saturate(160%) blur(18px);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1016;
    --bg-grad: radial-gradient(1200px 600px at 10% -10%, #1a2233 0%, transparent 60%),
               radial-gradient(900px 500px at 110% 10%, #241a2e 0%, transparent 55%), #0d1016;
    --surface: rgba(24, 28, 36, 0.80);
    --surface-solid: #181c24;
    --surface-2: rgba(255, 255, 255, 0.06);
    --line: rgba(255, 255, 255, 0.10);
    --text: #f3f4f6;   /* 15:1 on #181c24 */
    --muted: #b4bac4;  /* 8.6:1 */
    --dim: #949aa5;    /* 5.9:1 */
    --accent: #8ab4ff; /* 8.3:1 */
    --accent-contrast: #0d1016;
    --positive: #5eead4;
    --warn: #fbbf24;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 8px 24px rgba(0, 0, 0, 0.3);
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: var(--bg-grad); background-attachment: fixed; color: var(--text);
  font-family: var(--font); font-size: var(--text-md); line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.glass {
  background: var(--surface-solid);
  border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow);
}
@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .glass { background: var(--surface); -webkit-backdrop-filter: var(--blur); backdrop-filter: var(--blur); }
}
@media (prefers-reduced-transparency: reduce) {
  .glass { background: var(--surface-solid); -webkit-backdrop-filter: none; backdrop-filter: none; }
}
@media (prefers-contrast: more) {
  .glass { background: var(--surface-solid); -webkit-backdrop-filter: none; backdrop-filter: none; border-color: var(--muted); }
}
.muted { color: var(--muted); }
.dim { color: var(--dim); }
.num { font-variant-numeric: tabular-nums; }
a { color: var(--accent); }
a:focus-visible, button:focus-visible, select:focus-visible, input:focus-visible {
  outline: 2px solid var(--accent); outline-offset: 2px;
}
.btn-link {
  display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1);
  background: var(--accent); color: var(--accent-contrast); text-decoration: none; font-weight: 700;
  border: 0; border-radius: 999px; padding: var(--space-2) var(--space-4); font: inherit; font-weight: 700; cursor: pointer;
}
.chip {
  background: transparent; color: var(--muted); border: 1px solid var(--line); border-radius: 999px;
  padding: 2px var(--space-3); font: inherit; font-size: var(--text-xs); cursor: pointer;
}
.chip[aria-pressed="true"] { color: var(--accent-contrast); background: var(--accent); border-color: var(--accent); }
.tag { font-size: 11px; font-weight: 700; border-radius: 6px; padding: 1px 6px; background: var(--surface-2); color: var(--muted); white-space: nowrap; }
`;
