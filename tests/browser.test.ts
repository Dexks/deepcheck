import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  browserTool,
  closeAllBrowsers,
  closeBrowser,
  closeAgentPage,
  browserSchemas,
} from "../apps/server/src/browser.js";
import type { ToolContext } from "../apps/server/src/tools.js";

test("browser valida ações sem seletores ou JavaScript", () => {
  assert.throws(() =>
    browserSchemas.browser_act.parse({ action: "click", selector: "button" }),
  );
  assert.throws(() =>
    browserSchemas.browser_open.parse({ url: "http://localhost", script: "1" }),
  );
});
test(
  "browser real: sessão, ações, isolamento, referências, rede e limpeza",
  { skip: !process.env.BROWSER_TEST, timeout: 60000 },
  async () => {
    let outside = 0,
      submits = 0;
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const url = new URL(req.url!, "http://localhost");
      if (url.pathname === "/outside") {
        outside++;
        return res.end("fora");
      }
      if (url.pathname === "/app/redirect") {
        res.writeHead(302, { location: "/outside" });
        return res.end();
      }
      if (url.pathname === "/app/chain") {
        res.writeHead(302, { location: "/app/redirect" });
        return res.end();
      }
      if (url.pathname === "/app/change")
        return res.end(
          `<h1>Antes</h1><button onclick="document.querySelector('h1').textContent='Depois'">Alterar</button><script>setTimeout(()=>document.querySelector('h1').textContent='Mutation',300)</script>`,
        );
      if (url.pathname === "/app/background")
        return res.end(
          `<h1>Background</h1><script>setTimeout(()=>fetch('/app/ping').catch(()=>{}),500)</script>`,
        );
      if (url.pathname === "/app/ping") {
        outside++;
        return res.end("ping");
      }
      if (url.pathname === "/app/policy")
        return res.end(
          `<h1>Policy</h1><script>new WebSocket('ws://127.0.0.1:'+location.port+'/outside');navigator.serviceWorker.register('/app/worker.js').catch(()=>{})</script>`,
        );
      if (url.pathname === "/app/postslow" && req.method === "POST") {
        submits++;
        setTimeout(() => res.end("enviado"), 10000).unref();
        return;
      }
      if (url.pathname === "/app/postslow")
        return res.end(
          '<form method="post"><button>Enviar lento</button></form>',
        );
      if (url.pathname === "/app/slow") {
        setTimeout(() => res.end("tarde"), 10000).unref();
        return;
      }
      if (req.method === "POST") {
        submits++;
        res.setHeader("Set-Cookie", "login=yes; Path=/");
        return res.end('<h1>Autenticado</h1><a href="/app">Voltar</a>');
      }
      res.end(
        `<h1>${req.headers.cookie || "Sem cookie"}</h1><form method="post"><label>Nome<input name="name"></label><label>Categoria<select name="category"><option value="a">Alpha</option><option value="b">Beta</option></select></label><button>Enviar</button></form><button onclick="document.querySelector('h1').textContent='SPA'">Mudar</button><button onclick="window.open('/outside')">Popup</button><button onclick="alert('teste')">Diálogo</button><a href="/app/redirect">Redirecionar</a><a href="/app/file" download>Download</a><button onclick="fetch('/outside');let f=document.createElement('iframe');f.src='/outside';document.body.append(f)">Rede</button>`,
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    let allowed = [base + "/app"];
    let evidence = 0,
      screenshots = 0;
    const controller = new AbortController();
    const ctx: ToolContext = {
      allowedUrls: allowed,
      loadAllowedUrls: async () => allowed,
      chatId: "browser-test",
      agentId: "main",
      dataDir: "data",
      signal: controller.signal,
      saveEvidence: async () => String(++evidence),
      saveScreenshot: async (image) => {
        assert.equal(image[0], 137);
        screenshots++;
        return { evidenceId: "png", url: "/png" };
      },
    };
    const call = async (name: any, args: any = {}, context = ctx) =>
      (await browserTool(name, args, context)) as any;
    const act = async (
      obs: any,
      name: string,
      action = "click",
      extra: any = {},
    ) => {
      const element = obs.elements.find((e: any) => e.name?.trim() === name);
      assert.ok(element, JSON.stringify(obs));
      return call("browser_act", {
        action,
        observationId: obs.observationId,
        ref: element.ref,
        ...extra,
      });
    };
    try {
      let o = await call("browser_open", { url: base + "/app" });
      assert.match(o.text, /Sem cookie/);
      assert.ok(o.evidenceId);
      o = await act(o, "Nome", "fill", { text: "Alice" });
      o = await act(o, "Categoria", "select", { value: "b" });
      o = await call("browser_act", { action: "press", key: "Tab" });
      o = await call("browser_act", {
        action: "scroll",
        direction: "down",
        distance: 100,
      });
      const stale = o;
      o = await act(o, "Enviar");
      assert.match(o.text, /Autenticado/);
      assert.equal(submits, 1);
      o = await call("browser_act", {
        action: "click",
        observationId: stale.observationId,
        ref: stale.elements[0].ref,
      });
      assert.match(o.error, /antiga/);
      assert.equal(submits, 1);
      o = await call("browser_act", { action: "back" });
      assert.match(o.text, /login=yes/);
      const observed = await call("browser_observe", { screenshot: true });
      assert.equal(screenshots, 1);
      assert.equal(observed.screenshot.url, "/png");
      const [a, b] = await Promise.all([
        call("browser_open", { url: base + "/app" }, { ...ctx, agentId: "a" }),
        call("browser_open", { url: base + "/app" }, { ...ctx, agentId: "b" }),
      ]);
      assert.match(a.text, /login=yes/);
      assert.match(b.text, /login=yes/);
      const other = await call(
        "browser_open",
        { url: base + "/app" },
        { ...ctx, chatId: "other" },
      );
      assert.match(other.text, /Sem cookie/);
      o = await call("browser_observe");
      o = await act(o, "Popup");
      o = await act(o, "Diálogo");
      o = await act(o, "Rede");
      assert.equal(outside, 0);
      o = await act(o, "Redirecionar");
      assert.equal(outside, 0);
      allowed = [];
      o = await call("browser_open", { url: base + "/app" });
      assert.match(o.error, /escopo/);
      await closeAgentPage(ctx.chatId, "a");
      await closeAgentPage(ctx.chatId, "b");
      await call("browser_close");
      allowed = [base + "/app"];
      o = await call("browser_open", { url: base + "/app" });
      assert.match(o.text, /Sem cookie/);
      const oldChrome = process.env.CHROME_PATH;
      process.env.CHROME_PATH = "C:/missing-deepcheck-browser.exe";
      await assert.rejects(
        call(
          "browser_open",
          { url: base + "/app" },
          { ...ctx, chatId: "init-fail" },
        ),
      );
      process.env.CHROME_PATH = oldChrome;
      assert.match(
        (
          await call(
            "browser_open",
            { url: base + "/app" },
            { ...ctx, chatId: "init-fail" },
          )
        ).text,
        /Sem cookie/,
      );
      // An allowed redirect must not conceal a later forbidden redirect.
      await call("browser_open", { url: base + "/app/chain" });
      assert.equal(outside, 0);
      o = await call("browser_open", { url: base + "/app/change" });
      await new Promise((r) => setTimeout(r, 400));
      o = await act(o, "Alterar");
      assert.match(o.error, /Page changed/);
      assert.match(o.text, /Mutation/);
      o = await call("browser_open", { url: base + "/app/background" });
      allowed = [];
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(outside, 0);
      o = await call("browser_observe");
      assert.ok(o.events.some((e: any) => e.blocked === base + "/app/ping"));
      allowed = [base + "/app"];
      o = await call("browser_open", { url: base + "/app/policy" });
      assert.ok(o.events.some((e: any) => e.blockedWebSocket));
      // Same-agent calls share a single page and queue.
      await Promise.all([
        call(
          "browser_open",
          { url: base + "/app" },
          { ...ctx, agentId: "same" },
        ),
        call(
          "browser_open",
          { url: base + "/app/change" },
          { ...ctx, agentId: "same" },
        ),
      ]);
      assert.equal(
        (await call("browser_observe", {}, { ...ctx, agentId: "same" })).url,
        base + "/app/change",
      );
      const postController = new AbortController();
      const postCtx = { ...ctx, chatId: "post", signal: postController.signal };
      const post = await call(
        "browser_open",
        { url: base + "/app/postslow" },
        postCtx,
      );
      const sending = call(
        "browser_act",
        {
          action: "click",
          observationId: post.observationId,
          ref: post.elements[0].ref,
        },
        postCtx,
      );
      setTimeout(() => postController.abort(), 200);
      await assert.rejects(sending);
      assert.equal(submits, 2);
      const pending = call("browser_open", { url: base + "/app/slow" });
      setTimeout(() => controller.abort(), 100);
      await assert.rejects(pending);
      await closeBrowser(ctx.chatId);
    } finally {
      await closeAllBrowsers();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  },
);
