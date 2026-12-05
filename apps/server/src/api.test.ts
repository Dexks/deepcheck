import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { migrate, db } from "./db.js";
import { saveEvidence, saveScreenshot, cleanReport } from "./records.js";
import { reports } from "./reports.js";
test("API real com PostgreSQL: sessão, projetos, chats, caixas, evidências, achados e relatório", async () => {
  process.env.NODE_ENV = "test";
  const { createApp } = await import("./index.js");
  await migrate();
  const app = await createApp();
  const session = await app.inject({
    method: "GET",
    url: "/api/session",
    headers: { host: "localhost" },
  });
  const token = session.json().token;
  const headers = {
    host: "localhost",
    cookie: "deepcheck_session=" + token,
    "x-session-token": token,
  };
  const request = async (method: any, url: string, payload?: any) => {
    const response = await app.inject({ method, url, payload, headers });
    assert.ok(response.statusCode < 400, response.body);
    return response.json();
  };
  let id: string | undefined;
  try {
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/projects",
          headers: { host: "localhost", origin: "https://evil.example" },
          payload: { name: "bad" },
        })
      ).statusCode,
      403,
    );
    const p = await request("POST", "/api/projects", {
      name: "Teste integração",
      urls: ["example.com/login"],
      apiKey: "chave-teste",
    });
    id = p.id;
    assert.equal(
      p.prompt,
      (await readFile(new URL("../../../prompts/system.txt", import.meta.url), "utf8")).trim(),
    );
    assert.equal(p.reasoningEffort, "auto");
    await request("PATCH", `/api/projects/${id}`, { reasoningEffort: "xhigh" });
    assert.equal(
      (await request("GET", "/api/projects")).find(
        (item: any) => item.id === id,
      ).reasoningEffort,
      "xhigh",
    );
    assert.equal(p.urls[0], "https://example.com/login");
    assert.equal(p.apiKey, undefined);
    assert.equal(p.hasApiKey, true);
    assert.equal(p.authMode, "api_key");
    const router = await request("PATCH", `/api/projects/${id}`, {
      authMode: "openrouter",
      openrouterProvider: " relace/fp4 ",
      openrouterApiKey: "router-secret",
      model: "provider/model",
    });
    assert.equal(router.authMode, "openrouter");
    assert.equal(router.openrouterProvider, "relace/fp4");
    assert.equal(router.hasOpenrouterApiKey, true);
    assert.equal(router.openrouterApiKey, undefined);
    assert.equal(router.apiKey, undefined);
    const listed = (await request("GET", "/api/projects")).find(
      (item: any) => item.id === id,
    );
    assert.equal(listed.openrouterApiKey, undefined);
    assert.equal(listed.hasOpenrouterApiKey, true);
    assert.equal(listed.openrouterProvider, "relace/fp4");
    assert.equal(
      (
        await request("PATCH", `/api/projects/${id}`, {
          openrouterProvider: "",
        })
      ).openrouterProvider,
      "",
    );
    const changed = await request("PATCH", `/api/projects/${id}`, {
      authMode: "chatgpt",
    });
    assert.equal(changed.authMode, "chatgpt");
    assert.equal(changed.reasoningEffort, "xhigh");
    assert.equal(changed.hasApiKey, true);
    assert.equal(changed.apiKey, undefined);
    assert.equal(
      (await request("PATCH", `/api/projects/${id}`, { authMode: "api_key" }))
        .authMode,
      "api_key",
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/chatgpt/login",
          headers: { host: "localhost" },
        })
      ).statusCode,
      403,
    );
    // Never load or change the real user's credential directory in API tests.
    // The auth factory tests use their own temporary directories instead.
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: "/api/chatgpt/status",
          headers: { host: "localhost" },
        })
      ).statusCode,
      403,
    );
    const c = await request("POST", `/api/projects/${id}/chats`, {
      title: "Teste",
    });
    const damaged = await request("POST", `/api/projects/${id}/chats`, {
      title: "Investiga??o 1",
    });
    await db.query(
      await readFile(
        new URL(
          "../../../migrations/002_repair_chat_titles.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    assert.equal(
      (await db.query("SELECT title FROM chats WHERE id=$1", [damaged.id]))
        .rows[0].title,
      "Investigação 1",
    );
    assert.equal(
      (await db.query("SELECT title FROM chats WHERE id=$1", [c.id])).rows[0]
        .title,
      "Teste",
    );
    await request("DELETE", `/api/chats/${damaged.id}`);
    // Deleting messages: a tool call takes its result along; other chats are untouched.
    const insert = async (role: string, content: string) =>
      String(
        (
          await db.query(
            "INSERT INTO messages(chat_id,role,content) VALUES($1,$2,$3) RETURNING id",
            [c.id, role, content],
          )
        ).rows[0].id,
      );
    const userMsg = await insert("user", "pedido");
    const toolCall = await insert(
      "tool_call",
      JSON.stringify({ name: "http_request", arguments: "{}", callId: "call-x" }),
    );
    const toolResult = await insert(
      "tool_result",
      JSON.stringify({ name: "http_request", callId: "call-x", result: {} }),
    );
    const kept = await insert("assistant", "resposta");
    assert.deepEqual(
      (await request("DELETE", `/api/chats/${c.id}/messages/${toolCall}`))
        .deleted.sort(),
      [toolCall, toolResult].sort(),
    );
    await request("DELETE", `/api/chats/${c.id}/messages/${userMsg}`);
    const remaining = (await request("GET", `/api/chats/${c.id}`)).messages.map(
      (m: any) => String(m.id),
    );
    assert.ok(remaining.includes(kept));
    assert.ok(![userMsg, toolCall, toolResult].some((m) => remaining.includes(m)));
    assert.equal(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/chats/${c.id}/messages/${userMsg}`,
          headers,
        })
      ).statusCode,
      404,
    );
    assert.equal((await request("GET", `/api/chats/${c.id}`)).contextWindow, null);
    const prompts = await request("GET", "/api/prompts");
    assert.ok(prompts.recon && prompts.analysis && prompts.exploration);
    await request("POST", `/api/projects/${id}/databoxes`, {
      nome: "Global",
      global: true,
      texto: "compartilhada",
    });
    await request("POST", `/api/projects/${id}/databoxes`, {
      nome: "Local",
      global: false,
      texto: "restrita",
      chatId: c.id,
    });
    assert.equal(
      (await request("GET", `/api/projects/${id}/databoxes?chatId=${c.id}`))
        .length,
      2,
    );
    assert.equal(
      (await request("GET", `/api/projects/${id}/databoxes`)).length,
      1,
    );
    const localBox = (
      await request("GET", `/api/projects/${id}/databoxes?chatId=${c.id}`)
    ).find((b: any) => !b.global);
    await request(
      "PATCH",
      `/api/projects/${id}/databoxes/${localBox.id}?chatId=${c.id}`,
      { global: true, chatId: null },
    );
    assert.equal(
      (await request("GET", `/api/projects/${id}/databoxes`)).length,
      2,
    );
    await request(
      "PATCH",
      `/api/projects/${id}/databoxes/${localBox.id}?chatId=${c.id}`,
      { global: false, chatId: c.id },
    );
    assert.equal(
      (await request("GET", `/api/projects/${id}/databoxes`)).length,
      1,
    );
    const evidenceId = await saveEvidence(id!, c.id, {
      request: { url: "http://lab/test" },
      response: { status: 200, body: "resultado real armazenado" },
    });
    const reportFinding = await request(
      "POST",
      `/api/projects/${id}/findings`,
      {
        title: "Evidência",
        description: "Resultado de teste",
        tag: "Vulnerável",
        evidenceIds: [evidenceId],
      },
    );
    const { reportId } = await reports.create(id!, {
      title: "Teste",
      findingIds: [reportFinding.id],
    });
    await reports.update(id!, {
      reportId,
      target: "finding",
      findingId: reportFinding.id,
      details: {
        steps: "GET no laboratório",
        observed: "resultado real armazenado",
        impact: "Limitado à evidência do teste",
        recommendation: "Revisar autorização e repetir teste",
        evidence: [{ evidenceId, excerpt: "resultado real armazenado" }],
      },
    });
    for (const section of [
      "summary",
      "scope",
      "methodology",
      "limitations",
      "conclusion",
      "remediationPlan",
    ])
      await reports.update(id!, {
        reportId,
        target: "section",
        section,
        content: "Teste limitado ao laboratório.",
      });
    const r = await reports.generate(id!, { reportId, name: "teste.html" });
    assert.ok(r.path);
    await reports.update(id!, {
      reportId,
      target: "section",
      section: "summary",
      content: "Editado",
    });
    await reports.generate(id!, { reportId, name: "teste.html" });
    assert.ok((await readdir(dirname(r.path))).some((n) => n.endsWith(".bak")));
    assert.ok((await readFile(r.path, "utf8")).includes("Editado"));
    assert.ok(!cleanReport("<script>bad()</script>").includes("<script"));
    const screenshot = await saveScreenshot(
      id!,
      c.id,
      Buffer.from([137, 80, 78, 71]),
    );
    await request("DELETE", `/api/chats/${c.id}`);
    const metadata = await request(
      "GET",
      `/api/projects/${id}/evidence/${screenshot.evidenceId}`,
    );
    assert.equal(metadata.imageUrl, screenshot.url);
    const png = await app.inject({
      method: "GET",
      url: screenshot.url,
      headers,
    });
    assert.equal(png.statusCode, 200);
    assert.equal(png.headers["content-type"], "image/png");
    assert.equal(png.rawPayload[0], 137);

    assert.equal(
      (await request("GET", `/api/projects/${id}/findings`)).length,
      1,
    );
    assert.equal(
      (await request("GET", `/api/projects/${id}/evidence/${evidenceId}`))
        .response.status,
      200,
    );
    assert.equal(
      (await request("GET", `/api/projects/${id}/databoxes`)).length,
      1,
    );
  } finally {
    if (id) await request("DELETE", `/api/projects/${id}`);
    await app.close();
  }
});
