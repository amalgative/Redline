import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BootErrorBoundary, renderBootError } from "./BootErrorBoundary.tsx";

test("BootErrorBoundary renders children unchanged when boot succeeds", () => {
  const html = renderToStaticMarkup(h(BootErrorBoundary, null, h("span", null, "ready")));
  assert.equal(html, "<span>ready</span>");
});

test("BootErrorBoundary renders fallback alert screen when an error is captured", () => {
  const boundary = new BootErrorBoundary({ children: h("span", null, "ok") });
  boundary.state = BootErrorBoundary.getDerivedStateFromError(new Error("boom during render"));
  const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes("Amalgative Redline could not start"));
  assert.ok(html.includes("boom during render"));
  assert.ok(html.includes("<pre"));
  assert.ok(html.includes(">Reload</button>"));
});

test("BootErrorBoundary omits detail block for null/undefined errors and stringifies non-Error values", () => {
  const emptyBoundary = new BootErrorBoundary({ children: h("span", null, "ok") });
  emptyBoundary.state = BootErrorBoundary.getDerivedStateFromError(null);
  const emptyHtml = renderToStaticMarkup(emptyBoundary.render() as React.ReactElement);
  assert.ok(emptyHtml.includes("Amalgative Redline could not start"));
  assert.ok(!emptyHtml.includes("<pre"), "no empty <pre> when error is null");

  const numBoundary = new BootErrorBoundary({ children: h("span", null, "ok") });
  numBoundary.state = BootErrorBoundary.getDerivedStateFromError(503);
  const numHtml = renderToStaticMarkup(numBoundary.render() as React.ReactElement);
  assert.ok(numHtml.includes("503"));
});

test("renderBootError ignores null host and falls back to textContent when mount target is not a DOM node", () => {
  assert.doesNotThrow(() => renderBootError(null, new Error("ignored")));

  const origError = console.error;
  console.error = () => {};
  try {
    const stubEl = { nodeType: 1, textContent: "" } as unknown as HTMLElement;
    renderBootError(stubEl, new Error("startup ipc failed"));
    assert.equal(stubEl.textContent, "Amalgative Redline could not start: startup ipc failed");
  } finally {
    console.error = origError;
  }
});
