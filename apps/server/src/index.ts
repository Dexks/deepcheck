import { closeBrowser, closeAllBrowsers } from "./browser.js";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { db, migrate, project, root, dataDir } from "./db.js";
import { normalizeUrl } from "./scope.js";
import { active, events, submit, stop } from "./engine.js";
import { boxes, saveBox, saveFinding } from "./records.js";
import { cleanupChat } from "./tools.js";
import {
  startLogin,
  getStatus,
  disconnect,
  closeLogin,
} from "./chatgpt-auth.js";
import { listChatGPTModels } from "./inference.js";
import { openrouterContextWindow } from "./openrouter-models.js";
export async function createApp() {
  const app = Fastify({ logger: true });
  const token = randomBytes(32).toString("hex");
  const port = Number(process.env.PORT || 3001);
  const origins = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
  ]);
  app.addHook("onRequest", async (req, reply) => {
    const host = (req.headers.host || "").split(":")[0];
    if (!["localhost", "127.0.0.1"].includes(host)) {
      return reply.code(403).send({ error: "Host local obrigatório." });
    }
    const origin = req.headers.origin;
    if (origin && !origins.has(origin))
      return reply.code(403).send({ error: "Origem não permitida." });
    if (req.url.startsWith("/api/") && req.url !== "/api/session") {
      const cookie = req.headers.cookie
        ?.split(";")
        .some((v) => v.trim() === "deepcheck_session=" + token);
      if (
        !cookie ||
        (!["GET", "HEAD"].includes(req.method) &&
          req.headers["x-session-token"] !== token)
      )
        return reply
          .code(403)
          .send({ error: "Sessão local inválida. Recarregue a página." });
    }
  });
  app.setErrorHandler((error, req, reply) => {
    const e = error as any;
    reply
      .code(e instanceof z.ZodError ? 400 : e.statusCode || 500)
      .send({ error: e.message || "Erro interno" });
  });
  app.get("/api/session", async (_req, reply) => {
    reply.header(
      "Set-Cookie",
      `deepcheck_session=${token}; HttpOnly; SameSite=Strict; Path=/`,
    );
    return { token };
  });
  app.get("/api/health", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });
  app.get("/api/chatgpt/status", async () => getStatus());
  app.post("/api/chatgpt/login", async () => startLogin());
  app.get("/api/chatgpt/models", async () => listChatGPTModels());
  app.delete("/api/chatgpt/connection", async () => {
    const chats = (
      await db.query(
        "SELECT chats.id FROM chats JOIN projects ON projects.id=chats.project_id WHERE projects.data->>'authMode'='chatgpt'",
      )
    ).rows;
    const pending = chats.map(({ id }) => {
      stop(id);
      return active.get(id)?.done;
    });
    await Promise.allSettled(pending);
    await disconnect();
    return { disconnected: true };
  });
  const pid = (req: any) => z.string().uuid().parse(req.params.id);
  const publicProject = (p: any) => {
    const { apiKey, openrouterApiKey, compatibleApiKey, ...rest } = p;
    return {
      ...rest,
      authMode: p.authMode || "api_key",
      hasApiKey: !!(apiKey || process.env.OPENAI_API_KEY),
      hasOpenrouterApiKey: !!(
        openrouterApiKey || process.env.OPENROUTER_API_KEY
      ),
      hasCompatibleApiKey: !!(
        compatibleApiKey || process.env.OPENAI_COMPATIBLE_API_KEY
      ),
      hasCompatibleBaseUrl: !!(
        p.compatibleBaseUrl || process.env.OPENAI_COMPATIBLE_BASE_URL
      ),
    };
  };
  const httpUrl = z
    .string()
    .trim()
    .refine((v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v), {
      message: "Use uma URL http(s)://",
    });
  const projectSchema = z.object({
    name: z.string().min(1),
    urls: z.array(z.string()).default([]),
    prompt: z.string().default(""),
    model: z.string().min(1).default("gpt-4.1"),
    reasoningEffort: z
      .enum([
        "auto",
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ])
      .default("auto"),
    apiKey: z.string().optional(),
    openrouterApiKey: z.string().optional(),
    openrouterProvider: z.string().trim().optional(),
    compatibleBaseUrl: httpUrl.optional(),
    compatibleApiKey: z.string().optional(),
    compatibleApi: z.enum(["chat", "responses"]).optional(),
    authMode: z
      .enum(["api_key", "chatgpt", "openrouter", "compatible"])
      .default("api_key"),
  });
  // Lists models from an OpenAI-compatible server (GET {baseUrl}/models).
  app.post("/api/compatible/models", async (req, reply) => {
    const body = z
      .object({
        baseUrl: httpUrl.optional(),
        apiKey: z.string().optional(),
        projectId: z.string().uuid().optional(),
      })
      .parse(req.body || {});
    const saved = body.projectId ? await project(body.projectId) : undefined;
    const baseUrl = (
      body.baseUrl ||
      saved?.compatibleBaseUrl ||
      process.env.OPENAI_COMPATIBLE_BASE_URL ||
      ""
    ).replace(/\/+$/, "");
    if (!baseUrl)
      return reply.code(400).send({ error: "Informe a URL base da API." });
    // A saved key only goes to the URL it was saved with: typing a new URL in
    // the form must not send the stored credential to that new host.
    const savedUrl = (
      saved?.compatibleBaseUrl ||
      process.env.OPENAI_COMPATIBLE_BASE_URL ||
      ""
    ).replace(/\/+$/, "");
    const key =
      body.apiKey ||
      (baseUrl === savedUrl
        ? saved?.compatibleApiKey || process.env.OPENAI_COMPATIBLE_API_KEY
        : undefined);
    let response: Response;
    try {
      response = await fetch(baseUrl + "/models", {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      return reply
        .code(502)
        .send({ error: `Sem resposta de ${baseUrl}/models.` });
    }
    if (!response.ok)
      return reply.code(502).send({
        error: `A API respondeu HTTP ${response.status} em /models.`,
      });
    const data: any = await response.json().catch(() => null);
    const list = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
        ? data.models
        : [];
    return list
      .map((m: any) => (typeof m === "string" ? m : m?.id || m?.name))
      .filter((id: unknown) => typeof id === "string" && id)
      .map((id: string) => ({ id, name: id }));
  });
  app.get("/api/projects", async () =>
    (
      await db.query("SELECT data FROM projects ORDER BY data->>'name'")
    ).rows.map((r) => publicProject(r.data)),
  );
  app.post("/api/projects", async (req) => {
    const p = { ...projectSchema.parse(req.body), id: randomUUID() };
    // New projects start with prompts/system.txt as their global prompt.
    if ((req.body as any)?.prompt === undefined)
      p.prompt = (
        await readFile(resolve(root, "prompts", "system.txt"), "utf8").catch(
          () => "",
        )
      ).trim();
    p.urls = p.urls.map(normalizeUrl);
    await db.query("INSERT INTO projects VALUES($1,$2)", [p.id, p]);
    return publicProject(p);
  });
  app.patch("/api/projects/:id", async (req) => {
    const id = pid(req);
    const old = await project(id);
    const p = { ...old, ...projectSchema.partial().parse(req.body), id };
    p.urls = p.urls.map(normalizeUrl);
    await db.query("UPDATE projects SET data=$2 WHERE id=$1", [id, p]);
    if (JSON.stringify(old.urls) !== JSON.stringify(p.urls)) {
      const chats = (
        await db.query("SELECT id FROM chats WHERE project_id=$1", [id])
      ).rows;
      await Promise.all(chats.map((chat) => closeBrowser(chat.id)));
    }
    return publicProject(p);
  });
  async function deleteChat(id: string) {
    stop(id);
    await active.get(id)?.done;
    await closeBrowser(id);
    await cleanupChat(id, dataDir);
    await db.query("DELETE FROM chats WHERE id=$1", [id]);
  }
  app.delete("/api/projects/:id", async (req) => {
    const id = pid(req);
    for (const chat of (
      await db.query("SELECT id FROM chats WHERE project_id=$1", [id])
    ).rows)
      await deleteChat(chat.id);
    await db.query("DELETE FROM projects WHERE id=$1", [id]);
    for (const dir of ["reports", "evidence"])
      await rm(resolve(dataDir, dir, id), { recursive: true, force: true });
    return { deleted: true };
  });
  app.get(
    "/api/projects/:id/chats",
    async (req) =>
      (
        await db.query(
          'SELECT id,title,status,project_id AS "projectId",created_at AS "createdAt" FROM chats WHERE project_id=$1 ORDER BY created_at',
          [pid(req)],
        )
      ).rows,
  );
  app.post("/api/projects/:id/chats", async (req) => {
    const id = randomUUID();
    const { title } = z
      .object({ title: z.string().min(1).default("Nova investigação") })
      .parse(req.body || {});
    return (
      await db.query(
        'INSERT INTO chats(id,project_id,title) VALUES($1,$2,$3) RETURNING id,title,status,project_id AS "projectId"',
        [id, pid(req), title],
      )
    ).rows[0];
  });
  const history = async (id: string) =>
    (
      await db.query(
        'SELECT id,role,content,agent_id AS "agentId",created_at AS "createdAt" FROM messages WHERE chat_id=$1 ORDER BY id',
        [id],
      )
    ).rows;
  app.get("/api/chats/:id", async (req, reply) => {
    const id = pid(req);
    const c = (
      await db.query(
        'SELECT id,title,status,project_id AS "projectId",context_tokens AS "contextTokens" FROM chats WHERE id=$1',
        [id],
      )
    ).rows[0];
    if (!c) return reply.code(404).send({ error: "Chat não encontrado" });
    const p = await project(c.projectId);
    // Context usage is only reported for OpenRouter, whose catalog exposes the window.
    const openrouter = p.authMode === "openrouter";
    return {
      ...c,
      contextTokens: openrouter ? c.contextTokens : null,
      contextWindow: openrouter ? await openrouterContextWindow(p.model) : null,
      messages: await history(id),
      active: active.has(id),
    };
  });
  app.delete("/api/chats/:id/messages/:messageId", async (req, reply) => {
    const id = pid(req);
    const messageId = z
      .string()
      .regex(/^\d+$/)
      .parse((req.params as any).messageId);
    // The running loop keeps its own copy of the history; edits would diverge.
    if (active.has(id))
      return reply
        .code(409)
        .send({ error: "Interrompa a execução antes de excluir mensagens." });
    const target = (
      await db.query(
        "SELECT id,role,content FROM messages WHERE id=$1 AND chat_id=$2",
        [messageId, id],
      )
    ).rows[0];
    if (!target)
      return reply.code(404).send({ error: "Mensagem não encontrada" });
    const ids = [target.id];
    // A tool call and its result are one unit; never leave half of the pair.
    const callId = (() => {
      try {
        return JSON.parse(target.content).callId;
      } catch {
        return undefined;
      }
    })();
    if (["tool_call", "tool_result"].includes(target.role) && callId)
      for (const row of (
        await db.query(
          "SELECT id,content FROM messages WHERE chat_id=$1 AND role IN ('tool_call','tool_result') AND id<>$2",
          [id, target.id],
        )
      ).rows)
        try {
          if (JSON.parse(row.content).callId === callId) ids.push(row.id);
        } catch {
          /* Not a structured tool row. */
        }
    await db.query("DELETE FROM messages WHERE chat_id=$1 AND id = ANY($2)", [
      id,
      ids,
    ]);
    return { deleted: ids.map(String) };
  });
  app.get("/api/prompts", async () => {
    const read = (name: string) =>
      readFile(resolve(root, "prompts", name + ".txt"), "utf8").catch(() => "");
    const [recon, analysis, exploration] = await Promise.all([
      read("recon"),
      read("analysis"),
      read("exploration"),
    ]);
    return { recon, analysis, exploration };
  });
  app.get("/api/chats/:id/messages", async (req) => history(pid(req)));
  app.delete("/api/chats/:id", async (req) => {
    await deleteChat(pid(req));
    return { deleted: true };
  });
  app.post("/api/chats/:id/messages", async (req, reply) => {
    await submit(
      pid(req),
      z.object({ content: z.string().min(1) }).parse(req.body).content,
    );
    return reply.code(202).send({ accepted: true });
  });
  app.post("/api/chats/:id/stop", async (req) => {
    stop(pid(req));
    return { stopping: true };
  });
  app.get("/api/chats/:id/events", async (req, reply) => {
    const id = pid(req);
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (value: unknown) =>
      reply.raw.write("data: " + JSON.stringify(value) + "\n\n");
    send({ type: "status", status: active.has(id) ? "running" : "idle" });
    events.on(id, send);
    const timer = setInterval(() => reply.raw.write(": keepalive\n\n"), 15000);
    req.raw.on("close", () => {
      events.off(id, send);
      clearInterval(timer);
    });
  });
  app.get("/api/projects/:id/findings", async (req) =>
    (
      await db.query(
        "SELECT data FROM findings WHERE project_id=$1 ORDER BY data->>'createdAt'",
        [pid(req)],
      )
    ).rows.map((r) => r.data),
  );
  app.post("/api/projects/:id/findings", async (req) =>
    saveFinding(pid(req), req.body, "usuário"),
  );
  app.patch("/api/projects/:id/findings/:findingId", async (req) => {
    const id = z
      .string()
      .uuid()
      .parse((req.params as any).findingId);
    const row = (
      await db.query(
        "SELECT data FROM findings WHERE id=$1 AND project_id=$2",
        [id, pid(req)],
      )
    ).rows[0];
    if (!row)
      throw Object.assign(new Error("Achado não encontrado"), {
        statusCode: 404,
      });
    return saveFinding(
      pid(req),
      { ...row.data, ...(req.body as object) },
      "usuário",
      id,
    );
  });
  app.delete("/api/projects/:id/findings/:findingId", async (req) => {
    await db.query("DELETE FROM findings WHERE id=$1 AND project_id=$2", [
      z
        .string()
        .uuid()
        .parse((req.params as any).findingId),
      pid(req),
    ]);
    return { deleted: true };
  });
  app.get("/api/projects/:id/databoxes", async (req) =>
    boxes(
      pid(req),
      z
        .string()
        .uuid()
        .optional()
        .parse((req.query as any).chatId),
    ),
  );
  app.post("/api/projects/:id/databoxes", async (req) =>
    saveBox(pid(req), req.body, (req.query as any).chatId),
  );
  app.patch("/api/projects/:id/databoxes/:boxId", async (req) => {
    const id = z
      .string()
      .uuid()
      .parse((req.params as any).boxId);
    const row = (
      await db.query(
        "SELECT data,chat_id FROM databoxes WHERE id=$1 AND project_id=$2",
        [id, pid(req)],
      )
    ).rows[0];
    if (!row)
      throw Object.assign(new Error("Caixa não encontrada"), {
        statusCode: 404,
      });
    return saveBox(
      pid(req),
      { ...row.data, ...(req.body as object) },
      (req.body as any).chatId || row.chat_id,
      id,
    );
  });
  app.delete("/api/projects/:id/databoxes/:boxId", async (req) => {
    await db.query("DELETE FROM databoxes WHERE id=$1 AND project_id=$2", [
      z
        .string()
        .uuid()
        .parse((req.params as any).boxId),
      pid(req),
    ]);
    return { deleted: true };
  });
  app.get("/api/projects/:id/evidence/:evidenceId", async (req, reply) => {
    const row = (
      await db.query(
        "SELECT path FROM evidence WHERE project_id=$1 AND id=$2",
        [
          pid(req),
          z
            .string()
            .uuid()
            .parse((req.params as any).evidenceId),
        ],
      )
    ).rows[0];
    if (!row)
      return reply.code(404).send({ error: "Evidência não encontrada" });
    const { readFile } = await import("node:fs/promises");
    if (row.path.endsWith(".png")) {
      if ((req.query as { image?: string }).image === "1")
        return reply.type("image/png").send(await readFile(row.path));
      return {
        imageUrl: `/api/projects/${pid(req)}/evidence/${(req.params as any).evidenceId}?image=1`,
      };
    }
    return JSON.parse(await readFile(row.path, "utf8"));
  });
  const web = resolve(root, "apps/web/dist");
  if (existsSync(web)) {
    await app.register(fastifyStatic, { root: web });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith("/api/")
        ? reply.code(404).send({ error: "Rota não encontrada" })
        : reply.sendFile("index.html"),
    );
  }
  app.addHook("onClose", async () => {
    await closeLogin();
    const pending = [...active.values()].map((state) => state.done);
    for (const id of active.keys()) stop(id);
    await Promise.allSettled(pending);
    await closeAllBrowsers();
    await db.end();
  });
  return app;
}
if (process.env.NODE_ENV !== "test") {
  await migrate();
  const app = await createApp();
  await app.listen({
    host: "127.0.0.1",
    port: Number(process.env.PORT || 3001),
  });
  for (const s of ["SIGINT", "SIGTERM"] as const)
    process.on(s, () => {
      void app.close();
    });
}
