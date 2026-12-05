import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceExcerpt, prepareToolOutput } from "./tool-output.js";

test("HTTP mantém status e evidência sem duplicar HTML ou expor headers de autenticação", () => {
  const raw = {
    status: 403,
    url: "https://example.test",
    evidenceId: "evidence",
    headers: {
      "content-type": "text/html",
      authorization: "secret",
      "content-security-policy": "default-src 'self'",
    },
    body: '<title>Login</title><body><script>secretScript()</script><form action="/login"><input name="csrf" type="hidden"></form>Acesso negado</body>',
    chain: [
      {
        request: { url: "https://example.test", method: "GET" },
        response: { status: 403, body: "duplicate" },
      },
    ],
  };
  const output = prepareToolOutput("http_request", raw);
  const serialized = JSON.stringify(output);
  assert.ok(serialized.length <= 6000);
  assert.ok(!serialized.includes("secretScript"));
  assert.ok(!serialized.includes("duplicate"));
  assert.ok(!serialized.includes('"authorization"'));
  assert.ok(serialized.includes("csrf"));
  assert.ok(serialized.includes("content-security-policy"));
  assert.equal(output.result.status, 403);
  assert.equal(raw.chain[0].response.body, "duplicate");
});

test("saídas grandes ficam limitadas e preservam erro final do Bash", () => {
  const output = prepareToolOutput("bash", {
    stdout: "x".repeat(100000),
    stderr: "y".repeat(10000) + "FATAL",
    exitCode: 1,
    evidenceId: "id",
  });
  assert.ok(JSON.stringify(output).length <= 6000);
  assert.ok(JSON.stringify(output).includes("FATAL"));
  assert.equal(output.result.exitCode, 1);
  assert.equal(output.truncated, true);
  const crawler = prepareToolOutput("crawl", {
    pages: Array.from({ length: 5000 }, (_, i) => ({
      url: String(i),
      status: 200,
    })),
  });
  assert.ok(JSON.stringify(crawler).length <= 6000);
});

test("leitura por campo, busca e paginação recuperam original e limitam caracteres escapados", () => {
  const value = { body: "a".repeat(8000) + "preço: 10" };
  const found = evidenceExcerpt(value, {
    field: "body",
    offset: 0,
    limit: 400,
    query: "preço",
  });
  assert.ok(found.content.includes("preço: 10"));
  let offset = 0,
    content = "";
  do {
    const page = evidenceExcerpt(value, { field: "body", offset, limit: 1000 });
    content += page.content;
    if (page.nextOffset === null) break;
    offset = page.nextOffset;
  } while (true);
  assert.equal(content, value.body);
  assert.throws(() =>
    evidenceExcerpt(value, { field: "__proto__", offset: 0, limit: 100 }),
  );
  assert.ok(
    JSON.stringify(
      evidenceExcerpt("\u0000".repeat(10000), { offset: 0, limit: 4000 }),
    ).length <= 6000,
  );
});
