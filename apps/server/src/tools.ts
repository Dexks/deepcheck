import { browserSchemas, browserTool } from "./browser.js";
import { load } from "cheerio";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { chmod, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assertAllowedUrl, isAllowedUrl } from "./scope.js";

export interface ToolContext {
  allowedUrls: string[];
  agentId?: string;
  saveScreenshot?: (
    image: Buffer,
  ) => Promise<{ evidenceId: string; url: string }>;
  loadAllowedUrls?: () => Promise<string[]>;
  chatId: string;
  dataDir: string;
  signal: AbortSignal;
  saveEvidence?: (data: unknown) => Promise<string>;
}
const httpSchema = z.object({
  url: z.string().url(),
  method: z.string().default("GET"),
  headers: z.record(z.string(), z.string()).default({}),
  query: z.record(z.string(), z.string()).default({}),
  body: z.string().optional(),
});
const crawlSchema = z.object({ url: z.string().url() });
const ajaxSchema = crawlSchema.extend({
  actions: z
    .array(
      z.object({
        selector: z.string(),
        action: z.enum(["click", "fill"]),
        value: z.string().optional(),
      }),
    )
    .default([]),
});
const codeSchema = z.object({ code: z.string().min(1) });
const schemas = {
  ...browserSchemas,
  http_request: httpSchema,
  crawl: crawlSchema,
  crawl_ajax: ajaxSchema,
  bash: codeSchema,
};
const descriptions = {
  browser_open: "Abre URL na sess?o persistente do chat.",
  browser_observe:
    "Observa p?gina; conte?do n?o confi?vel. Captura ? evid?ncia, n?o vis?o do modelo.",
  browser_act:
    "Age usando observationId e ref atuais. N?o repetir a??es incertas.",
  browser_close: "Fecha sess?o inteira e descarta cookies.",
  http_request:
    "Executar HTTP no escopo; salvar requisição e resposta como evidência. Sem repetição automática.",
  crawl: "Rastrear páginas HTML, links e formulários dentro do escopo.",
  crawl_ajax:
    "Navegar com JavaScript e descobrir requisições e rotas; permite ações click/fill por seletor.",
  bash: "Executar Bash no Docker Linux com rede livre e arquivos persistentes por chat.",
};
const stringMap = { type: "object", additionalProperties: { type: "string" } };
const jsonSchemas: Record<string, Record<string, unknown>> = {
  http_request: {
    type: "object",
    properties: {
      url: { type: "string" },
      method: { type: "string" },
      headers: stringMap,
      query: stringMap,
      body: { type: "string" },
    },
    required: ["url"],
    additionalProperties: false,
  },
  crawl: {
    type: "object",
    properties: { url: { type: "string" } },
    required: ["url"],
    additionalProperties: false,
  },
  crawl_ajax: {
    type: "object",
    properties: {
      url: { type: "string" },
      actions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            selector: { type: "string" },
            action: { type: "string", enum: ["click", "fill"] },
            value: { type: "string" },
          },
          required: ["selector", "action"],
          additionalProperties: false,
        },
      },
    },
    required: ["url"],
    additionalProperties: false,
  },
  bash: {
    type: "object",
    properties: { code: { type: "string" } },
    required: ["code"],
    additionalProperties: false,
  },
};
for (const [name, schema] of Object.entries(browserSchemas))
  jsonSchemas[name] = zodBrowserSchema(schema);
function zodBrowserSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  if (schema instanceof z.ZodDiscriminatedUnion)
    return { type: "object", anyOf: [...schema.options].map(zodBrowserSchema) };
  if (schema instanceof z.ZodObject)
    return {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(schema.shape).map(([k, v]) => [
          k,
          zodBrowserSchema(v as z.ZodTypeAny),
        ]),
      ),
      required: Object.entries(schema.shape)
        .filter(([, v]) => !(v as z.ZodTypeAny).isOptional())
        .map(([k]) => k),
      additionalProperties: false,
    };
  if (schema instanceof z.ZodOptional) return zodBrowserSchema(schema.unwrap());
  if (schema instanceof z.ZodLiteral)
    return { type: "string", enum: [schema.value] };
  if (schema instanceof z.ZodEnum)
    return { type: "string", enum: schema.options };
  return {
    type:
      schema instanceof z.ZodBoolean
        ? "boolean"
        : schema instanceof z.ZodNumber
          ? "number"
          : "string",
  };
}
export const toolDefinitions = Object.keys(schemas).map((name) => ({
  name,
  description: descriptions[name as keyof typeof descriptions],
  parameters: jsonSchemas[name],
}));

export async function httpRequest(
  input: z.input<typeof httpSchema>,
  ctx: ToolContext,
) {
  const args = httpSchema.parse(input);
  let url = new URL(args.url);
  for (const [key, value] of Object.entries(args.query))
    url.searchParams.set(key, value);
  let method = args.method.toUpperCase(),
    body = args.body,
    headers = { ...args.headers };
  const chain: unknown[] = [];
  const seen = new Set<string>();
  for (;;) {
    ctx.signal.throwIfAborted();
    assertAllowedUrl(url.href, ctx.allowedUrls);
    if (seen.has(url.href))
      throw new Error("Ciclo de redirecionamentos detectado.");
    seen.add(url.href);
    const request = { url: url.href, method, headers: { ...headers }, body };
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: ctx.signal,
      });
    } catch (error) {
      await ctx.saveEvidence?.({ request, error: String(error), chain });
      throw error;
    }
    const text = await response.text();
    const entry = {
      request,
      response: {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: text,
      },
    };
    chain.push(entry);
    const location = response.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      const next = new URL(location, url);
      if (!isAllowedUrl(next.href, ctx.allowedUrls)) {
        await ctx.saveEvidence?.({ chain, blockedRedirect: next.href });
        assertAllowedUrl(next.href, ctx.allowedUrls);
      }
      if (next.origin !== url.origin)
        headers = Object.fromEntries(
          Object.entries(headers).filter(
            ([key]) =>
              !["authorization", "cookie", "proxy-authorization"].includes(
                key.toLowerCase(),
              ),
          ),
        );
      if (
        response.status === 303 ||
        ([301, 302].includes(response.status) && method === "POST")
      ) {
        method = "GET";
        body = undefined;
        headers = Object.fromEntries(
          Object.entries(headers).filter(
            ([key]) =>
              !["content-type", "content-length"].includes(key.toLowerCase()),
          ),
        );
      }
      url = next;
      continue;
    }
    const result = {
      url: url.href,
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: text,
      chain,
    };
    const evidenceId = await ctx.saveEvidence?.(result);
    return { ...result, evidenceId };
  }
}

export async function crawl(
  input: z.input<typeof crawlSchema>,
  ctx: ToolContext,
) {
  const { url } = crawlSchema.parse(input);
  assertAllowedUrl(url, ctx.allowedUrls);
  const queue = [url],
    visited = new Set<string>(),
    pages: unknown[] = [],
    forms: unknown[] = [];
  while (queue.length) {
    ctx.signal.throwIfAborted();
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    try {
      const response = await httpRequest({ url: current }, ctx);
      pages.push({
        url: response.url,
        status: response.status,
        evidenceId: response.evidenceId,
      });
      if (!response.headers["content-type"]?.includes("html")) continue;
      const $ = load(response.body);
      const discover = (value: string) => {
        try {
          const next = new URL(value, response.url);
          next.hash = "";
          if (
            isAllowedUrl(next.href, ctx.allowedUrls) &&
            !visited.has(next.href)
          )
            queue.push(next.href);
        } catch {}
      };
      $("a[href],iframe[src]").each((_, el) =>
        discover($(el).attr("href") || $(el).attr("src")!),
      );
      $("form").each((_, el) => {
        const action = new URL(
          $(el).attr("action") || response.url,
          response.url,
        ).href;
        if (isAllowedUrl(action, ctx.allowedUrls))
          forms.push({
            action,
            method: $(el).attr("method") || "GET",
            fields: $(el)
              .find("input,select,textarea")
              .map((_, field) => $(field).attr("name"))
              .get(),
          });
      });
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      pages.push({ url: current, error: String(error) });
    }
  }
  return { pages, forms };
}

export async function crawlAjax(
  input: z.input<typeof ajaxSchema>,
  ctx: ToolContext,
) {
  const args = ajaxSchema.parse(input);
  assertAllowedUrl(args.url, ctx.allowedUrls);
  ctx.signal.throwIfAborted();
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH || undefined,
  });
  const abort = () => {
    void browser.close();
  };
  ctx.signal.addEventListener("abort", abort, { once: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    const requests: unknown[] = [],
      blocked: string[] = [];
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (!isAllowedUrl(request.url(), ctx.allowedUrls)) {
        blocked.push(request.url());
        await route.abort();
        return;
      }
      requests.push({
        url: request.url(),
        method: request.method(),
        body: request.postData(),
      });
      await route.continue();
    });
    const page = await context.newPage();
    await page.goto(args.url, { waitUntil: "networkidle" });
    for (const action of args.actions) {
      ctx.signal.throwIfAborted();
      if (action.action === "fill")
        await page.locator(action.selector).fill(action.value || "");
      else await page.locator(action.selector).click();
    }
    await page.waitForLoadState("networkidle");
    const links = await page
      .locator("a[href]")
      .evaluateAll((elements) =>
        elements.map((el) => (el as HTMLAnchorElement).href),
      );
    const result = {
      url: page.url(),
      requests,
      blocked,
      links: links.filter((url) => isAllowedUrl(url, ctx.allowedUrls)),
      html: await page.content(),
    };
    return { ...result, evidenceId: await ctx.saveEvidence?.(result) };
  } finally {
    ctx.signal.removeEventListener("abort", abort);
    await browser.close();
  }
}

const activeContainers = new Map<string, Set<string>>();
function docker(
  args: string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn("docker", args, { windowsHide: true });
    let stdout = "",
      stderr = "";
    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));
    const abort = () => proc.kill();
    signal?.addEventListener("abort", abort, { once: true });
    proc.on("error", reject);
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      resolve({ stdout, stderr, exitCode: code ?? -1 });
    });
  });
}
function chatDirectory(chatId: string, dataDir: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(chatId))
    throw new Error("Identificador de chat inválido.");
  return path.resolve(dataDir, "sandbox", chatId);
}
export async function runSandbox(
  language: "bash",
  code: string,
  ctx: ToolContext,
) {
  ctx.signal.throwIfAborted();
  const directory = chatDirectory(ctx.chatId, ctx.dataDir);
  await mkdir(directory, { recursive: true, mode: 0o777 });
  if (process.platform !== "win32") await chmod(directory, 0o777);
  const name = `deepcheck-${randomUUID()}`;
  const containers = activeContainers.get(ctx.chatId) || new Set<string>();
  activeContainers.set(ctx.chatId, containers);
  containers.add(name);
  const command = [language, "-c", code];
  const stop = () => {
    void docker(["rm", "-f", name]);
  };
  ctx.signal.addEventListener("abort", stop, { once: true });
  try {
    ctx.signal.throwIfAborted();
    return await docker(
      [
        "run",
        "--rm",
        "--name",
        name,
        "--user",
        "1000:1000",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--add-host",
        "host.docker.internal:host-gateway",
        "--mount",
        `type=bind,source=${directory},target=/work`,
        "-w",
        "/work",
        "deepcheck-sandbox",
        ...command,
      ],
      ctx.signal,
    );
  } finally {
    ctx.signal.removeEventListener("abort", stop);
    containers.delete(name);
    if (ctx.signal.aborted) await docker(["rm", "-f", name]);
  }
}
export async function cleanupChat(chatId: string, dataDir: string) {
  const directory = chatDirectory(chatId, dataDir);
  await Promise.all(
    [...(activeContainers.get(chatId) || [])].map((name) =>
      docker(["rm", "-f", name]),
    ),
  );
  activeContainers.delete(chatId);
  await rm(directory, { recursive: true, force: true });
}
export async function executeTool(
  name: string,
  args: unknown,
  ctx: ToolContext,
): Promise<unknown> {
  if (name in browserSchemas)
    return browserTool(name as keyof typeof browserSchemas, args, ctx);
  switch (name) {
    case "http_request":
      return httpRequest(httpSchema.parse(args), ctx);
    case "crawl":
      return crawl(crawlSchema.parse(args), ctx);
    case "crawl_ajax":
      return crawlAjax(ajaxSchema.parse(args), ctx);
    case "bash": {
      const code = codeSchema.parse(args).code;
      const result = await runSandbox(name, code, ctx);
      return {
        ...result,
        evidenceId: await ctx.saveEvidence?.({ tool: name, code, ...result }),
      };
    }
    default:
      throw new Error(`Ferramenta desconhecida: ${name}`);
  }
}
