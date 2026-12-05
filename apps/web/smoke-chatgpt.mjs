import assert from "node:assert/strict";
import { chromium } from "../server/node_modules/playwright/index.mjs";

// Exercise the actual browser UI with controlled account states; never logs in to a real account.
const browser = await chromium.launch({
  headless: true,
  ...(process.env.SMOKE_CHROME
    ? { executablePath: process.env.SMOKE_CHROME }
    : {}),
});
const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
let connected = false,
  loginRequested = false,
  disconnected = false,
  modelRequests = 0,
  saved = null;
const project = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Configuração ChatGPT",
  urls: ["http://127.0.0.1:3002"],
  prompt: "",
  model: "gpt-4.1",
  authMode: "api_key",
  hasApiKey: true,
};
await page.route("**/api/**", async (route) => {
  const request = route.request(),
    url = new URL(request.url());
  let value;
  if (url.pathname === "/api/session") value = { token: "ui-test-session" };
  else if (url.pathname === "/api/projects") value = [project];
  else if (
    url.pathname.endsWith("/chats") ||
    url.pathname.endsWith("/findings")
  )
    value = [];
  else if (url.pathname === "/api/chatgpt/status")
    value = {
      connected,
      ...(connected ? { email: "conta@example.test", planEnabled: true } : {}),
    };
  else if (url.pathname === "/api/chatgpt/login") {
    loginRequested = true;
    value = { url: "https://auth.openai.com/authorize?ui-test=1" };
  } else if (url.pathname === "/api/chatgpt/models") {
    modelRequests++;
    value = [{ id: "test-model", name: "Modelo disponível para teste" }];
  } else if (url.pathname === "/api/chatgpt/connection") {
    connected = false;
    disconnected = true;
    value = { connected: false };
  } else if (
    url.pathname === `/api/projects/${project.id}` &&
    request.method() === "PATCH"
  ) {
    saved = request.postDataJSON();
    Object.assign(project, saved);
    value = project;
  } else throw new Error(`Unexpected UI test route: ${url.pathname}`);
  await route.fulfill({ json: value });
});
try {
  await page.goto(process.env.SMOKE_URL || "http://127.0.0.1:3001");
  await page
    .getByRole("button", { name: /Configurações/ })
    .first()
    .click();
  await page.getByLabel("Credencial OpenAI").waitFor();
  await page.getByLabel("Forma de acesso").selectOption("chatgpt");
  await page.getByText("Não conectada", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Credencial OpenAI").count(), 0);
  await page.route("https://auth.openai.com/**", (route) =>
    route.fulfill({ body: "Login simulado no teste de interface." }),
  );
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
  const popup = await popupPromise;
  assert.equal(loginRequested, true);
  await page.getByText("Aguardando login…", { exact: false }).waitFor();
  connected = true;
  await page.getByText("conta@example.test", { exact: true }).waitFor();
  await page
    .getByRole("combobox")
    .filter({ has: page.locator('option[value="test-model"]') })
    .selectOption("test-model");
  await page.getByRole("button", { name: "Atualizar modelos" }).click();
  assert.ok(modelRequests >= 2);
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(saved.authMode, "chatgpt");
  assert.equal(saved.model, "test-model");
  assert.equal("apiKey" in saved, false);
  await page
    .getByRole("button", { name: /Configurações/ })
    .first()
    .click();
  await page.getByText("conta@example.test", { exact: true }).waitFor();
  await page.screenshot({ path: "apps/web/smoke-chatgpt.png", fullPage: true });
  await page
    .getByRole("button", { name: "Desconectar conta desta instalação" })
    .click();
  await page.getByText("Não conectada", { exact: true }).waitFor();
  assert.equal(disconnected, true);
  await page.getByLabel("Forma de acesso").selectOption("api_key");
  await page.getByLabel("Credencial OpenAI").waitFor();
  await popup.close();
  assert.deepEqual(errors, []);
  console.log(
    "PASS UI com estados auth simulados: seletor, popup login, polling conexão, catálogo/refresh, salvar authMode/modelo sem chave, desconectar e retorno API.",
  );
} finally {
  await browser.close();
}
