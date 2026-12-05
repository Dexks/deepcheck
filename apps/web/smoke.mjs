import { chromium } from "../server/node_modules/playwright/index.mjs";
const browser = await chromium.launch({
  headless: true,
  ...(process.env.SMOKE_CHROME
    ? { executablePath: process.env.SMOKE_CHROME }
    : {}),
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
const projectName = `UI regression ${Date.now()}`;
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:3001");
  await page
    .getByRole("button", { name: "Criar projeto", exact: true })
    .first()
    .click();
  await page.getByLabel("Nome do projeto").fill(projectName);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Criar projeto", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  await page.getByLabel("URLs permitidas").fill("http://127.0.0.1:4010");
  await page
    .getByLabel("Prompt global")
    .fill("Investigue o laboratório local.");
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  // A first message works without clicking a suggestion or creating a chat.
  await page
    .getByLabel("Mensagem para o agente")
    .fill("Primeira mensagem livre");
  let sent;
  await page.route("**/api/chats/*/messages", async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByLabel("Mensagem para o agente").press("Enter");
  await page.waitForFunction(
    () =>
      document.querySelector('textarea[aria-label="Mensagem para o agente"]')
        .value === "",
  );
  if (sent?.content !== "Primeira mensagem livre")
    throw new Error("First message was not sent");
  await page.unroute("**/api/chats/*/messages");
  await page
    .getByRole("button", { name: "Novo chat", exact: true })
    .first()
    .click();
  await page.getByLabel("Mensagem para o agente").waitFor();
  await page.getByRole("button", { name: "Caixas de dados" }).click();
  await page.getByRole("button", { name: "Nova caixa" }).click();
  await page.getByLabel("Nome", { exact: true }).fill("Contexto de teste");
  await page
    .getByLabel("Texto", { exact: true })
    .fill("Informação local persistida.");
  await page.getByRole("button", { name: "Salvar caixa" }).click();
  await page.getByRole("button", { name: "Contexto de teste" }).waitFor();
  await page.getByRole("button", { name: "Contexto de teste" }).click();
  await page.getByLabel("Compartilhar com todos os chats do projeto").check();
  await page.getByRole("button", { name: "Salvar caixa" }).click();
  await page.getByRole("button", { name: "Contexto de teste" }).waitFor();
  await page.getByRole("button", { name: "Contexto de teste" }).click();
  if (
    !(await page
      .getByLabel("Compartilhar com todos os chats do projeto")
      .isChecked())
  )
    throw new Error("Global databox was not saved");

  await page.getByRole("button", { name: "Fechar", exact: true }).click();
  await page.getByRole("button", { name: /Achados/ }).click();
  await page.getByRole("button", { name: "Novo achado" }).click();
  await page
    .getByLabel("Título", { exact: true })
    .fill("Hipótese de interface");
  await page
    .getByLabel("Descrição / teste realizado")
    .fill("Hipótese registrada manualmente no fluxo da interface.");
  await page.getByRole("button", { name: "Salvar achado" }).click();
  await page.getByRole("button", { name: "Hipótese de interface" }).waitFor();
  await page.getByRole("button", { name: "Editar ↗" }).click();
  await page.getByLabel("Título", { exact: true }).fill("Hipótese editada");
  await page.getByRole("button", { name: "Salvar achado" }).click();
  await page.getByRole("button", { name: "Hipótese editada" }).waitFor();
  await page.reload();
  await page
    .locator(".project-button")
    .filter({ hasText: projectName })
    .click();
  await page.getByRole("button", { name: /Achados/ }).click();
  await page.getByRole("button", { name: "Hipótese editada" }).waitFor();
  await page.screenshot({ path: "apps/web/smoke-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "apps/web/smoke-mobile.png", fullPage: true });
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(
    "PASS: projeto, configuração, chat, caixa local, achado, edição e persistência; sem erros de JavaScript.",
  );
} finally {
  await browser.close();
}
