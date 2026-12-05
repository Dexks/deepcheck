import { createServer } from "node:http";

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
let notes: string[] = [];
export const server = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://localhost");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (url.pathname === "/")
    return res.end(
      `<h1>Laboratório DeepCheck</h1><p>Casos deliberadamente vulneráveis: reflexão HTML sem escape e acesso a perfil sem autorização. Controles: escape e autorização.</p><a href="/reflect?text=teste">Reflexão vulnerável</a> <a href="/safe-reflect?text=teste">Controle reflexão</a> <a href="/profile?id=2">Perfil vulnerável</a> <a href="/safe-profile?id=2">Controle perfil</a> <a href="/dynamic">AJAX</a> <a href="/browser/login">Browser interativo</a><form action="/notes" method="post"><input name="text"><button>Adicionar</button></form>`,
    );

  if (url.pathname === "/browser/login") {
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const fields = new URLSearchParams(body);
      if (
        fields.get("user") === "alice" &&
        fields.get("password") === "lab123"
      ) {
        res.writeHead(303, {
          "Set-Cookie":
            "lab_session=alice; HttpOnly; SameSite=Lax; Path=/browser",
          location: "/browser/account",
        });
        return res.end();
      }
      res.statusCode = 401;
    }
    return res.end(
      `<h1>Login do browser</h1><p>Credenciais de teste: alice / lab123</p><form method="post"><label>Usu?rio<input name="user" autocomplete="username"></label><label>Senha<input name="password" type="password" autocomplete="current-password"></label><button>Entrar</button></form>`,
    );
  }
  if (url.pathname === "/browser/account") {
    if (!req.headers.cookie?.includes("lab_session=alice")) {
      res.writeHead(303, { location: "/browser/login" });
      return res.end();
    }
    return res.end(
      `<h1>Conta Alice</h1><a href="/browser/form">Abrir formul?rio</a><a href="/browser/spa">P?gina din?mica</a>`,
    );
  }
  if (url.pathname === "/browser/form") {
    if (!req.headers.cookie?.includes("lab_session=alice")) {
      res.writeHead(303, { location: "/browser/login" });
      return res.end();
    }
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      return res.end(
        `<h1>Formul?rio recebido</h1><pre>${escape(body)}</pre><a href="/browser/account">Conta</a>`,
      );
    }
    return res.end(
      `<h1>Formul?rio</h1><form method="post"><label>Mensagem<textarea name="message"></textarea></label><label>Categoria<select name="category"><option value="a">Alpha</option><option value="b">Beta</option></select></label><button>Salvar</button></form><div style="height:1500px"></div><p>Fim da p?gina</p>`,
    );
  }
  if (url.pathname === "/browser/spa")
    return res.end(
      `<h1>P?gina din?mica</h1><button onclick="document.querySelector('#panel').innerHTML='<button>Elemento novo</button>'">Atualizar</button><div id="panel"><button>Elemento antigo</button></div>`,
    );
  if (url.pathname === "/reflect")
    return res.end(`<p>${url.searchParams.get("text") || ""}</p>`);
  if (url.pathname === "/safe-reflect")
    return res.end(`<p>${escape(url.searchParams.get("text") || "")}</p>`);
  if (url.pathname === "/profile" || url.pathname === "/safe-profile") {
    const id = url.searchParams.get("id") || "1";
    if (url.pathname === "/safe-profile" && id !== "1") {
      res.statusCode = 403;
      return res.end("Acesso negado");
    }
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        id,
        name: id === "1" ? "Alice" : "Bob",
        email: id === "1" ? "alice@example.test" : "bob@example.test",
      }),
    );
  }
  if (url.pathname === "/redirect") {
    res.writeHead(302, { location: url.searchParams.get("to") || "/" });
    return res.end();
  }
  if (url.pathname === "/dynamic")
    return res.end(
      `<h1>Aplicação dinâmica</h1><button id="load">Carregar</button><pre id="result"></pre><script>async function load(){let endpoint=['/api','hidden'].join('/');document.querySelector('#result').textContent=await(await fetch(endpoint)).text()}document.querySelector('#load').onclick=load;load()</script>`,
    );
  if (url.pathname === "/api/hidden") {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        route: "/api/hidden",
        message: "Descoberto por JavaScript",
      }),
    );
  }
  if (url.pathname === "/notes") {
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      notes.push(new URLSearchParams(body).get("text") || body);
    }
    return res.end(JSON.stringify(notes));
  }
  if (url.pathname === "/reset" && req.method === "POST") {
    notes = [];
    return res.end("Reinicializado");
  }
  if (url.pathname === "/error") {
    res.statusCode = 500;
    return res.end("Erro intencional do laboratório");
  }
  res.statusCode = 404;
  res.end("Não encontrado");
});
server.listen(Number(process.env.LAB_PORT || 4010), "127.0.0.1", () =>
  console.log("Laboratório: http://127.0.0.1:4010"),
);
