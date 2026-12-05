import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
const base = "http://127.0.0.1:3001";
const session = await fetch(`${base}/api/session`);
const cookie = session.headers.get("set-cookie").split(";")[0];
const { token } = await session.json();
async function api(path, method = "GET", body) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      cookie,
      "x-session-token": token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}
const status = await api("/chatgpt/status");
assert.ok(
  status.connected && status.planEnabled,
  "Conecte e autorize o uso do plano antes do teste.",
);
const models = await api("/chatgpt/models");
assert.ok(models.length, "Nenhum modelo disponível.");
const existingId = process.argv
  .find((arg) => arg.startsWith("--project="))
  ?.slice(10);
if (existingId) assert.match(existingId, /^[a-f\d-]{36}$/i);
const project = existingId
  ? (await api("/projects")).find((p) => p.id === existingId)
  : await api("/projects", "POST", {
      name: "Aceite real ChatGPT",
      urls: ["http://127.0.0.1:4010"],
      authMode: "chatgpt",
      model: models[0].id,
      prompt:
        "Testes de aceite somente no laboratório local. Siga os pedidos exatamente; nunca invente execução ou evidências.",
    });
assert.ok(project?.authMode === "chatgpt");
assert.equal(
  project.name,
  "Aceite real ChatGPT",
  "Use somente um projeto criado por este roteiro de aceite.",
);
console.log(JSON.stringify({ projectId: project.id, model: project.model }));
if (process.argv.includes("--verify")) {
  const chats = await api(`/projects/${project.id}/chats`);
  const chat = chats.find(
    (c) => c.title === "Investigação, subagentes e relatório",
  );
  assert.ok(chat, "Chat da investigação não encontrado.");
  const saved = await api(`/chats/${chat.id}`);
  const results = saved.messages
    .filter((m) => m.role === "tool_result")
    .map((m) => ({ ...JSON.parse(m.content), agentId: m.agentId }));
  const childReads = results.filter(
    (r) =>
      r.agentId !== "main" &&
      r.name === "databoxes" &&
      JSON.stringify(r.result).includes("ACEITE_COMPARTILHADO"),
  );
  assert.ok(
    new Set(childReads.map((r) => r.agentId)).size >= 2,
    "Compartilhamento entre dois filhos não demonstrado.",
  );
  const children = [
    ...new Set(
      saved.messages.filter((m) => m.agentId !== "main").map((m) => m.agentId),
    ),
  ].map((id) =>
    saved.messages
      .filter((m) => m.agentId === id)
      .map((m) => new Date(m.createdAt).getTime()),
  );
  assert.ok(
    Math.max(Math.min(...children[0]), Math.min(...children[1])) <
      Math.min(Math.max(...children[0]), Math.max(...children[1])),
    "Subagentes não tiveram trabalho sobreposto.",
  );
  const report = results.find(
    (r) => r.name === "generate_report" && r.result.path,
  ).result.path;
  const html = await readFile(report, "utf8");
  const findings = await api(`/projects/${project.id}/findings`);
  const evidenceIds = [...new Set(findings.flatMap((f) => f.evidenceIds))];
  assert.ok(evidenceIds.length);
  const directory = resolve("data/acceptance", project.id);
  await mkdir(directory, { recursive: true });
  await writeFile(
    resolve(directory, "investigation-history.json"),
    JSON.stringify(saved, null, 2),
  );
  const { chromium } =
    await import("../apps/server/node_modules/playwright/index.mjs");
  const { pathToFileURL } = await import("node:url");
  const browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.SMOKE_CHROME || process.env.CHROME_PATH || undefined,
  });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(report).href);
    assert.ok((await page.locator("body").innerText()).length > 100);
    assert.equal(await page.locator("script").count(), 0);
    await page.screenshot({
      path: resolve(directory, "report.png"),
      fullPage: true,
    });
  } finally {
    await browser.close();
  }
  await api(`/chats/${chat.id}`, "DELETE");
  assert.equal(
    (await api(`/projects/${project.id}/findings`)).length,
    findings.length,
  );
  for (const id of evidenceIds)
    assert.ok(await api(`/projects/${project.id}/evidence/${id}`));
  assert.equal(await readFile(report, "utf8"), html);
  console.log(
    JSON.stringify({
      result:
        "PASS subagentes paralelos, compartilhamento, relatório no navegador e preservação após excluir chat",
      findings: findings.length,
      evidence: evidenceIds.length,
      history: resolve(directory, "investigation-history.json"),
      report,
    }),
  );
  process.exit(0);
}
if (process.argv.includes("--interrupt")) {
  let received = 0,
    closed = 0;
  const slow = createServer((_req, res) => {
    received++;
    const timer = setTimeout(() => res.end("fim"), 60000);
    res.on("close", () => {
      clearTimeout(timer);
      closed++;
    });
  });
  slow.listen(0, "127.0.0.1");
  await once(slow, "listening");
  const target = `http://127.0.0.1:${slow.address().port}`;
  const chat = await api(`/projects/${project.id}/chats`, "POST", {
    title: "Interrupção real de dois subagentes",
  });
  try {
    await api(`/projects/${project.id}`, "PATCH", {
      urls: [...project.urls, target],
    });
    await api(`/chats/${chat.id}/messages`, "POST", {
      content: `Inicie imediatamente dois subagentes call_agent em paralelo. Cada um deve executar exatamente um http_request GET ${target}/wait, com tarefa independente. Ambos são testes autorizados de interrupção. Depois aguarde ambos por receive_messages waitFor; não execute outras ferramentas.`,
    });
    const deadline = Date.now() + 90000;
    while (received < 2 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 500));
    assert.equal(
      received,
      2,
      "Dois subagentes não iniciaram HTTP em paralelo.",
    );
    await api(`/chats/${chat.id}/stop`, "POST");
    let saved;
    for (let i = 0; i < 40; i++) {
      saved = await api(`/chats/${chat.id}`);
      if (!saved.active) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.equal(saved.active, false);
    assert.equal(saved.status, "interrupted");
    for (let i = 0; i < 20 && closed < 2; i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(closed, 2, "HTTP dos filhos não foi abortado.");
    assert.ok(
      saved.messages.some(
        (m) => m.role === "tool_call" && m.agentId !== "main",
      ),
    );
    const count = saved.messages.length;
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(
      (await api(`/chats/${chat.id}`)).messages.length,
      count,
      "Trabalho continuou após interrupção.",
    );
    console.log(
      JSON.stringify({
        result: "PASS interrupção real propagada",
        chatId: chat.id,
        requests: received,
        aborted: closed,
        history: count,
      }),
    );
  } finally {
    await api(`/chats/${chat.id}/stop`, "POST");
    await api(`/projects/${project.id}`, "PATCH", { urls: project.urls });
    slow.closeAllConnections();
    await new Promise((r) => slow.close(r));
  }
  process.exit(0);
}
async function run(title, content) {
  const chat = await api(`/projects/${project.id}/chats`, "POST", { title });
  const controller = new AbortController();
  let deltas = 0;
  const response = await fetch(`${base}/api/chats/${chat.id}/events`, {
    headers: { cookie },
    signal: controller.signal,
  });
  const reader = response.body.getReader();
  const reading = (async () => {
    let buffer = "";
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (!event.startsWith("data: ")) continue;
          const value = JSON.parse(event.slice(6));
          if (value.type === "delta") deltas++;
          if (value.type === "message" && value.message.role === "tool_call")
            console.log("Ferramenta:", JSON.parse(value.message.content).name);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  })();
  try {
    await api(`/chats/${chat.id}/messages`, "POST", { content });
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      const saved = await api(`/chats/${chat.id}`);
      if (
        !saved.active &&
        saved.messages.some(
          (m) => m.role === "assistant" || m.role === "system",
        )
      ) {
        assert.notEqual(
          saved.status,
          "error",
          saved.messages
            .filter((m) => m.role === "system")
            .map((m) => m.content)
            .join("\n"),
        );
        console.log(
          JSON.stringify({
            chatId: chat.id,
            status: saved.status,
            deltas,
            messages: saved.messages.length,
          }),
        );
        return { ...saved, deltas };
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await api(`/chats/${chat.id}/stop`, "POST");
    throw new Error("Prazo técnico do teste atingido; execução interrompida.");
  } finally {
    controller.abort();
    await reading;
  }
}
const basic = await run(
  "Resposta e streaming",
  "Responda exatamente DEEPCHECK_PLUS_OK. Não use ferramentas.",
);
assert.ok(basic.deltas > 0);
assert.ok(
  basic.messages.some(
    (m) => m.role === "assistant" && m.content.includes("DEEPCHECK_PLUS_OK"),
  ),
);
console.log("PASS resposta real e SSE com assinatura ChatGPT");
if (process.argv.includes("--basic")) process.exit(0);
const investigation = await run(
  "Investigação, subagentes e relatório",
  `Execute este aceite no laboratório http://127.0.0.1:4010:
1. Crie uma databox global chamada aceite com texto ACEITE_COMPARTILHADO.
2. Inicie dois subagentes via call_agent, um para cada tarefa abaixo, antes de aguardar os resultados. Eles devem ler a databox global.
A: use HTTP GET em /profile?id=2 e /safe-profile?id=2. Registre um achado Vulnerável para a exposição de perfil sem autorização com IDs reais de evidência; registre Seguro para o controle que retorna403, descrevendo apenas o teste realizado. Não altere dados.
B: use HTTP GET em /reflect?text=%3Cb%3EACEITE%3C%2Fb%3E e /safe-reflect?text=%3Cb%3EACEITE%3C%2Fb%3E. Compare HTML bruto e escape, registre o resultado como Investigar (não afirme execução de JavaScript).
3. Aguarde ambos usando receive_messages waitFor; consolide os achados via list_findings.
4. Crie um rascunho via create_report com os IDs dos achados consolidados. Use update_report para preencher cada seção e cada achado, consultando read_evidence para incluir trechos reais. Revise as pendências com read_report e use generate_report com reportId e name=aceite-chatgpt.html. Informe o caminho e encerre.`,
);
const calls = investigation.messages
  .filter((m) => m.role === "tool_call")
  .map((m) => JSON.parse(m.content));
assert.ok(
  calls.filter((c) => c.name === "call_agent").length >= 2,
  "Dois subagentes não foram demonstrados.",
);
assert.ok(
  new Set(
    investigation.messages
      .filter((m) => m.agentId !== "main")
      .map((m) => m.agentId),
  ).size >= 2,
);
const findings = await api(`/projects/${project.id}/findings`);
assert.ok(findings.some((f) => f.tag === "Vulnerável" && f.evidenceIds.length));
assert.ok(findings.some((f) => f.tag === "Seguro"));
const reportResult = investigation.messages
  .filter((m) => m.role === "tool_result")
  .map((m) => JSON.parse(m.content))
  .find((r) => r.name === "generate_report" && r.result.path);
assert.ok(reportResult, "Relatório não foi gerado.");
assert.ok((await readFile(reportResult.result.path, "utf8")).includes("<html"));
const boxes = await api(`/projects/${project.id}/databoxes`);
assert.ok(
  boxes.some((b) => b.global && b.texto.includes("ACEITE_COMPARTILHADO")),
);
console.log(
  JSON.stringify({
    result: "PASS investigação real",
    findings: findings.length,
    report: reportResult.result.path,
  }),
);
