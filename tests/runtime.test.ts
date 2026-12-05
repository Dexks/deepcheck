import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  crawlAjax,
  runSandbox,
  cleanupChat,
} from "../apps/server/src/tools.js";

test(
  "AJAX descobre endpoint dinâmico e bloqueia requests fora do escopo",
  { skip: process.env.TEST_AJAX !== "1" },
  async () => {
    let escaped = 0;
    const server = createServer((req, res) => {
      if (req.url === "/outside") {
        escaped++;
        return res.end("fora");
      }
      if (req.url === "/app/api") {
        res.setHeader("Content-Type", "application/json");
        return res.end('{"ok":true}');
      }
      res.setHeader("Content-Type", "text/html");
      res.end(
        `<button id="test" onclick="fetch('/app/api')">Testar</button><script>fetch(['/app','api'].join('/'));fetch('/outside').catch(()=>{})</script>`,
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/app`;
    try {
      const result = await crawlAjax(
        { url, actions: [{ selector: "#test", action: "click" }] },
        {
          allowedUrls: [url],
          chatId: "ajax",
          dataDir: "data",
          signal: new AbortController().signal,
        },
      );
      assert.ok(result.requests.some((r: any) => r.url.endsWith("/app/api")));
      assert.ok(result.blocked.some((url) => url.endsWith("/outside")));
      assert.equal(escaped, 0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test(
  "Docker executa Bash/Python/Node, rede, persistência, isolamento e interrupção",
  { skip: process.env.TEST_DOCKER !== "1" },
  async () => {
    const ctx = {
      allowedUrls: [],
      chatId: `test-${randomUUID()}`,
      dataDir: path.resolve("data"),
      signal: new AbortController().signal,
    };
    try {
      const first = await runSandbox(
        "bash",
        `id -u; printf persistente > prova.txt; python3 -c 'print("python-ok")'; node -e 'console.log("node-ok")'; test ! -e /var/run/docker.sock; test ! -e /work/package.json; curl -I -s https://example.com`,
        ctx,
      );
      assert.equal(first.exitCode, 0, first.stderr);
      assert.match(first.stdout, /1000/);
      assert.match(first.stdout, /python-ok/);
      assert.match(first.stdout, /node-ok/);
      assert.match(first.stdout, /HTTP/);
      assert.equal(
        (await runSandbox("bash", "cat prova.txt", ctx)).stdout,
        "persistente",
      );
      const controller = new AbortController();
      const pending = runSandbox("bash", "sleep 60", {
        ...ctx,
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 1200);
      const stopped = await pending;
      assert.notEqual(stopped.exitCode, 0);
    } finally {
      await cleanupChat(ctx.chatId, ctx.dataDir);
    }
  },
);
