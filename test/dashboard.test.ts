/**
 * /dashboard page: inline script parses and every inline block carries the nonce.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { dashboardCsp, dashboardHtml } from "../src/dashboard.ts";

describe("dashboard page", () => {
  const html = dashboardHtml("abc123");

  test("inline scripts parse", () => {
    const scripts = [...html.matchAll(/<script nonce="abc123">([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    assert.equal(scripts.length, 2);
    for (const script of scripts) assert.doesNotThrow(() => new Function(script));
  });

  test("light by default, dark only via the toggle", () => {
    assert.ok(!html.includes("prefers-color-scheme"));
    assert.ok(html.includes(':root[data-theme="dark"]'));
    assert.ok(html.includes('id="theme"'));
  });

  test("all inline style/script blocks are nonced, matching the CSP", () => {
    assert.equal((html.match(/<(script|style)>/g) ?? []).length, 0);
    assert.match(dashboardCsp("abc123"), /script-src 'nonce-abc123'/);
  });

  test("is just the card grid and the detail drawer (no stats, chart or filters)", () => {
    for (const id of ['id="drawer"', 'role="dialog"', 'id="list"']) assert.ok(html.includes(id), id);
    for (const id of ['id="hero"', 'id="stats"', 'id="chart"', 'id="f-unit"']) assert.ok(!html.includes(id), id);
  });
});
