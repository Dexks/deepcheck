import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Locator,
  type ElementHandle,
} from "playwright";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assertAllowedUrl, isAllowedUrl } from "./scope.js";
import type { ToolContext } from "./tools.js";
const target = { observationId: z.string(), ref: z.string() };
export const browserSchemas = {
  browser_open: z.object({ url: z.string().url() }).strict(),
  browser_observe: z.object({ screenshot: z.boolean().optional() }).strict(),
  browser_close: z.object({}).strict(),
  browser_act: z.discriminatedUnion("action", [
    z.object({ action: z.literal("click"), ...target }).strict(),
    z
      .object({ action: z.literal("fill"), ...target, text: z.string() })
      .strict(),
    z
      .object({ action: z.literal("select"), ...target, value: z.string() })
      .strict(),
    z
      .object({
        action: z.literal("press"),
        key: z.string(),
        observationId: z.string().optional(),
        ref: z.string().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("scroll"),
        direction: z.enum(["up", "down", "left", "right"]),
        distance: z.number().int().positive().max(10000),
      })
      .strict(),
    z.object({ action: z.literal("back") }).strict(),
  ]),
};
type AgentPage = {
  page: Page;
  refs: Map<string, { locator: Locator; handle: ElementHandle }>;
  observationId: string;
  revision: string;
  queue: Promise<unknown>;
};
type Session = {
  browser: Browser;
  context: BrowserContext;
  closed: boolean;
  controlled: Set<Page>;
  pages: Map<string, Promise<AgentPage>>;
  events: unknown[];
};
const sessions = new Map<string, Promise<Session>>();
const closing = new Map<string, Promise<void>>();
export function closeBrowser(chatId: string): Promise<void> {
  const existing = closing.get(chatId);
  if (existing) return existing;
  const pending = sessions.get(chatId);
  sessions.delete(chatId);
  const task = (async () => {
    const s = await pending?.catch(() => undefined);
    if (s) {
      s.closed = true;
      await s.browser.close();
    }
  })();
  closing.set(chatId, task);
  void task
    .finally(() => {
      if (closing.get(chatId) === task) closing.delete(chatId);
    })
    .catch(() => {});
  return task;
}
export async function closeAllBrowsers() {
  await Promise.all([...sessions.keys(), ...closing.keys()].map(closeBrowser));
}
export async function closeAgentPage(chatId: string, agentId: string) {
  const s = await sessions.get(chatId);
  const pending = s?.pages.get(agentId);
  s?.pages.delete(agentId);
  const p = await pending;
  if (p) {
    invalidate(p);
    await p.page.close();
  }
}
async function session(ctx: ToolContext) {
  await closing.get(ctx.chatId);
  ctx.signal.throwIfAborted();
  let pending = sessions.get(ctx.chatId);
  if (!pending) {
    pending = (async () => {
      const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_PATH || undefined,
      });
      try {
        const context = await browser.newContext({
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        const s: Session = {
          browser,
          context,
          closed: false,
          controlled: new Set(),
          pages: new Map(),
          events: [],
        };
        context.setDefaultTimeout(8000);
        const controlled = s.controlled;
        context.on("page", (page) => {
          void page
            .opener()
            .then((opener) => {
              if (opener) {
                log({ popup: page.url() });
                return page.close();
              }
            })
            .catch(() => {});
        });
        await context.addInitScript(() => {
          const state = { id: crypto.randomUUID(), version: 0 };
          (window as any).__deepcheckRevision = state;
          new MutationObserver((records) => {
            if (
              records.some(
                (r) =>
                  r.type !== "attributes" ||
                  r.attributeName !== "data-deepcheck-ref",
              )
            )
              state.version++;
          }).observe(document, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
          });
        });
        const log = (event: unknown) => {
          s.events.push(event);
          if (s.events.length > 100) s.events.shift();
        };
        await context.routeWebSocket("**/*", (socket) => {
          log({ blockedWebSocket: socket.url() });
          socket.close();
        });
        await context.route("**/*", async (route) => {
          try {
            const urls = (await ctx.loadAllowedUrls?.()) ?? ctx.allowedUrls;
            let requestPage: Page | undefined;
            try {
              requestPage = route.request().frame().page();
            } catch {}
            if (s.closed || !requestPage || !controlled.has(requestPage)) {
              log({ blockedWindow: route.request().url() });
              await route.abort();
              return;
            }
            if (!isAllowedUrl(route.request().url(), urls)) {
              log({ blocked: route.request().url() });
              await route.abort();
            } else {
              // Main-document redirects are checked hop by hop by Fetch below.
              // Embedded resources are fetched without redirects: abort rather than
              // allow a redirected frame/resource to bypass Playwright routing.
              const request = route.request();
              if (
                request.isNavigationRequest() &&
                request.frame() === requestPage.mainFrame()
              )
                await route.continue();
              else {
                const response = await route.fetch({
                  maxRedirects: 0,
                  maxRetries: 0,
                  timeout: 8000,
                });
                try {
                  if (
                    response.status() >= 300 &&
                    response.status() < 400 &&
                    response.headers()["location"]
                  ) {
                    log({
                      blockedResourceRedirect: new URL(
                        response.headers()["location"],
                        request.url(),
                      ).href,
                    });
                    await route.abort();
                  } else if (
                    s.closed ||
                    !isAllowedUrl(
                      request.url(),
                      (await ctx.loadAllowedUrls?.()) ?? ctx.allowedUrls,
                    )
                  )
                    await route.abort();
                  else await route.fulfill({ response });
                } finally {
                  await response.dispose();
                }
              }
            }
          } catch {
            await route.abort().catch(() => {});
          }
        });
        context.on("response", (response) => {
          const entry = {
            url: response.url(),
            method: response.request().method(),
            requestBody: response.request().postData()?.slice(0, 10000),
            status: response.status(),
            body: undefined as string | undefined,
          };
          log(entry);
          if (
            /json|text|javascript|xml/.test(
              response.headers()["content-type"] || "",
            ) &&
            Number(response.headers()["content-length"] || 0) < 100000
          )
            void response
              .body()
              .then((body) => {
                entry.body = body.toString("utf8").slice(0, 10000);
              })
              .catch(() => {});
        });
        context.on("page", (page) => {
          page.on("popup", (popup) => {
            log({ popup: popup.url() });
            void popup.close().catch(() => {});
          });
          page.on("dialog", (dialog) => {
            log({ dialog: dialog.message() });
            void dialog.dismiss().catch(() => {});
          });
          page.on("download", (download) => {
            log({ download: download.suggestedFilename() });
            void download.cancel().catch(() => {});
          });
        });
        browser.on("disconnected", () => {
          if (sessions.get(ctx.chatId) === pending) sessions.delete(ctx.chatId);
        });
        return s;
      } catch (error) {
        await browser.close();
        throw error;
      }
    })();
    sessions.set(ctx.chatId, pending);
    pending.catch(() => {
      if (sessions.get(ctx.chatId) === pending) sessions.delete(ctx.chatId);
    });
  }
  return pending;
}
export async function browserTool(
  name: keyof typeof browserSchemas,
  input: unknown,
  ctx: ToolContext,
): Promise<unknown> {
  const args: any = browserSchemas[name].parse(input);
  ctx.signal.throwIfAborted();
  if (name === "browser_close") {
    await closeBrowser(ctx.chatId);
    return { closed: true, message: "Cookies e estado descartados." };
  }
  const abort = () => {
    void closeBrowser(ctx.chatId).catch(() => {});
  };
  ctx.signal.addEventListener("abort", abort, { once: true });
  try {
    const s = await session(ctx);
    ctx.signal.throwIfAborted();
    const id = ctx.agentId || "main";
    let pendingPage = s.pages.get(id);
    if (!pendingPage) {
      pendingPage = (async () => {
        if (s.closed) throw new Error("Session closed.");
        const page = await s.context.newPage();
        // Playwright routing runs only once for a redirect chain. Chromium's
        // request-stage interception checks every hop before it reaches the wire.
        const network = await s.context.newCDPSession(page);
        await network.send("Fetch.enable", {
          patterns: [
            { urlPattern: "http://*", requestStage: "Request" },
            { urlPattern: "https://*", requestStage: "Request" },
          ],
        });
        network.on("Fetch.requestPaused", (event) => {
          void (async () => {
            const allowed = (await ctx.loadAllowedUrls?.()) ?? ctx.allowedUrls;
            if (s.closed || !isAllowedUrl(event.request.url, allowed)) {
              s.events.push({ blocked: event.request.url });
              if (s.events.length > 100) s.events.shift();
              await network.send("Fetch.failRequest", {
                requestId: event.requestId,
                errorReason: "BlockedByClient",
              });
            } else
              await network.send("Fetch.continueRequest", {
                requestId: event.requestId,
              });
          })().catch(() => {
            void network
              .send("Fetch.failRequest", {
                requestId: event.requestId,
                errorReason: "Aborted",
              })
              .catch(() => {});
          });
        });
        s.controlled.add(page);
        page.on("close", () => s.controlled.delete(page));
        if (s.closed) {
          await page.close();
          throw new Error("Session closed.");
        }
        const p: AgentPage = {
          page,
          refs: new Map(),
          observationId: "",
          revision: "",
          queue: Promise.resolve(),
        };
        page.on("framenavigated", (frame) => {
          if (frame === page.mainFrame()) {
            invalidate(p);
          }
        });
        return p;
      })();
      s.pages.set(id, pendingPage);
      pendingPage.catch(() => {
        if (s.pages.get(id) === pendingPage) s.pages.delete(id);
      });
    }
    const current = await pendingPage;
    const task = current.queue
      .catch(() => {})
      .then(async () => {
        ctx.signal.throwIfAborted();
        const page = current.page;
        const observe = async (error?: string) => {
          invalidate(current);
          current.observationId = randomUUID();
          const initialRevision = await revision(page);
          const elements = [];
          const nodes = page.locator(
            "a,button,input:not([type=file]),textarea,select,[role=button]",
          );
          for (let i = 0; i < Math.min(await nodes.count(), 200); i++) {
            const el = nodes.nth(i);
            if (!(await el.isVisible())) continue;
            const ref = String(i);
            const handle = await el.elementHandle();
            if (!handle) continue;
            const marker = randomUUID();
            await handle.evaluate(
              (node, value) => node.setAttribute("data-deepcheck-ref", value),
              marker,
            );
            current.refs.set(ref, {
              locator: page.locator(`[data-deepcheck-ref="${marker}"]`),
              handle,
            });
            elements.push({
              ref,
              enabled: await el.isEnabled(),
              ...(await el.evaluate((node) => ({
                type: node.tagName,
                name:
                  node.getAttribute("aria-label") ||
                  Array.from((node as HTMLInputElement).labels || [])
                    .map((label) => {
                      const clone = label.cloneNode(true) as HTMLElement;
                      clone
                        .querySelectorAll("input,select,textarea")
                        .forEach((el) => el.remove());
                      return clone.textContent;
                    })
                    .join(" ") ||
                  node.textContent?.slice(0, 300) ||
                  node.getAttribute("name"),
                options:
                  node instanceof HTMLSelectElement
                    ? Array.from(node.options).map((o) => ({
                        value: o.value,
                        label: o.label,
                      }))
                    : undefined,
              }))),
            });
          }
          current.revision = await revision(page);
          if (initialRevision !== current.revision) {
            invalidate(current);
            error = error || "Page changed during observation. Observe again.";
          }
          const screenshot = args.screenshot
            ? await ctx.saveScreenshot?.(await page.screenshot())
            : undefined;
          const result = {
            url: page.url(),
            title: await page.title(),
            text: (await page.locator("body").innerText()).slice(0, 20000),
            observationId: current.observationId,
            elements,
            events: s.events.slice(),
            error,
            screenshot,
          };
          return { ...result, evidenceId: await ctx.saveEvidence?.(result) };
        };
        try {
          if (name === "browser_open") {
            assertAllowedUrl(
              args.url,
              (await ctx.loadAllowedUrls?.()) ?? ctx.allowedUrls,
            );
            invalidate(current);
            await page.goto(args.url, { waitUntil: "domcontentloaded" });
          }
          if (name === "browser_act") {
            let el: ElementHandle | undefined;
            if (args.ref) {
              if (
                args.observationId !== current.observationId ||
                !current.refs.has(args.ref)
              )
                throw new Error("Referência antiga. Observe novamente.");
              if (current.revision !== (await revision(page)))
                throw new Error("Page changed. Observe again.");
              const entry = current.refs.get(args.ref)!;
              const locator = entry.locator;
              if (
                (await locator.count()) !== 1 ||
                !(await locator.evaluate(
                  (node, original) => node === original,
                  entry.handle,
                ))
              )
                throw new Error(
                  "Elemento ausente ou ambíguo. Observe novamente.",
                );
              el = entry.handle;
            }
            current.observationId = "";
            current.observationId = "";
            if (args.action === "click") await el!.click();
            if (args.action === "fill") await el!.fill(args.text);
            if (args.action === "select") await el!.selectOption(args.value);
            if (args.action === "press") {
              if (args.ref && !args.observationId)
                throw new Error("observationId required with ref.");
              if (el) await el.press(args.key);
              else await page.keyboard.press(args.key);
            }
            if (args.action === "scroll")
              await page.mouse.wheel(
                args.direction === "left"
                  ? -args.distance
                  : args.direction === "right"
                    ? args.distance
                    : 0,
                args.direction === "up"
                  ? -args.distance
                  : args.direction === "down"
                    ? args.distance
                    : 0,
              );
            if (args.action === "back")
              await page.goBack({ waitUntil: "domcontentloaded" });
          }
          return await observe();
        } catch (error) {
          ctx.signal.throwIfAborted();
          invalidate(current);
          const message =
            String(error) +
            " Action was not retried; observe again before continuing.";
          try {
            await page.waitForLoadState("domcontentloaded", { timeout: 1000 });
            return await observe(message);
          } catch {
            const result = {
              url: page.url(),
              error: message,
              observationId: "",
              elements: [],
              events: s.events.slice(),
            };
            return { ...result, evidenceId: await ctx.saveEvidence?.(result) };
          }
        }
      });
    current.queue = task;
    return await task;
  } finally {
    ctx.signal.removeEventListener("abort", abort);
  }
}

async function revision(page: Page) {
  return page.evaluate(() =>
    JSON.stringify((window as any).__deepcheckRevision),
  );
}

function invalidate(p: AgentPage) {
  p.observationId = "";
  for (const entry of p.refs.values())
    void entry.handle.dispose().catch(() => {});
  p.refs.clear();
}
