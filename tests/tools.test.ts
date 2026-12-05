import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { normalizeUrl, isAllowedUrl } from "../apps/server/src/scope.js";
import { httpRequest, crawl } from "../apps/server/src/tools.js";

test("escopo considera esquema, origem, porta e fronteiras normalizadas", () => {
  assert.equal(normalizeUrl("site.com/login/"), "https://site.com/login");
  const allowed = ["https://site.com/login"];
  for (const url of [
    "https://site.com/login",
    "https://site.com/login/a",
    "https://site.com:443/login",
  ])
    assert.ok(isAllowedUrl(url, allowed), url);
  for (const url of [
    "https://site.com/logins",
    "https://site.com/login-extra",
    "http://site.com/login",
    "https://site.com:444/login",
    "https://evil.test/login",
    "https://site.com/login/%2e%2e/admin",
    "https://site.com/login%2f..%2fadmin",
    "https://u:p@site.com/login",
  ])
    assert.equal(isAllowedUrl(url, allowed), false, url);
  assert.ok(isAllowedUrl("https://site.com/anything", ["site.com"]));
});

test("HTTP real GET/POST, evidência, crawler e redirecionamento bloqueado", async () => {
  let outside = 0;
  const server = createServer(async (req, res) => {
    if (req.url === "/outside") {
      outside++;
      return res.end("fora");
    }
    if (req.url === "/app/redirect") {
      res.writeHead(302, { location: "/outside" });
      return res.end();
    }
    if (req.url === "/app") {
      res.setHeader("Content-Type", "text/html");
      return res.end(
        '<a href="/app/child">Dentro</a><a href="/outside">Fora</a><form action="/app/post" method="POST"><input name="text"></form>',
      );
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    res.end(req.method === "POST" ? body : "filho");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const saved: unknown[] = [];
  const ctx = {
    allowedUrls: [`${base}/app`],
    chatId: "test",
    dataDir: "data",
    signal: new AbortController().signal,
    saveEvidence: async (data: unknown) => {
      saved.push(data);
      return "evidence-test";
    },
  };
  try {
    assert.equal(
      (
        await httpRequest(
          { url: `${base}/app/post`, method: "POST", body: "hello" },
          ctx,
        )
      ).body,
      "hello",
    );
    const result = await crawl({ url: `${base}/app` }, ctx);
    assert.equal(result.pages.length, 2);
    assert.equal(result.forms.length, 1);
    await assert.rejects(
      httpRequest({ url: `${base}/app/redirect` }, ctx),
      /fora do escopo/,
    );
    assert.equal(outside, 0);
    assert.ok(saved.length >= 4);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("interrupção aborta HTTP em andamento sem repetição", async () => {
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    setTimeout(() => res.end("atrasado"), 1000).unref();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const controller = new AbortController();
  try {
    const pending = httpRequest(
      { url, method: "POST", body: "efeito" },
      {
        allowedUrls: [url],
        chatId: "test",
        dataDir: "data",
        signal: controller.signal,
      },
    );
    setTimeout(() => controller.abort(), 60);
    await assert.rejects(pending);
    assert.equal(calls, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
