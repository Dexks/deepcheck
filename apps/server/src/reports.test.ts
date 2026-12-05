import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { load } from "cheerio";
import { ReportStore, reportTools } from "./reports.js";

test("relatório incremental: isolamento, recuperação, cópia estável, concorrência e HTML seguro", async () => {
  const directory = await mkdtemp(join(tmpdir(), "deepcheck-reports-"));
  const projectId = randomUUID(),
    otherProject = randomUUID(),
    findingId = randomUUID(),
    evidenceId = randomUUID();
  const finding = {
    id: findingId,
    title: "Exposição de perfil",
    url: "https://example.test/perfil",
    description: "Dados expostos",
    tag: "Vulnerável",
    evidenceIds: [evidenceId],
    severity: "Alta",
    recommendation: "Validar autorização",
  };
  let evidenceAvailable = true;
  const store = new ReportStore(directory, {
    findings: async (project, ids) =>
      project === projectId && ids.includes(findingId) ? [finding] : [],
    evidenceExists: async (project, ids) =>
      ids.every(
        (id) => evidenceAvailable && project === projectId && id === evidenceId,
      ),
  });
  try {
    await assert.rejects(
      store.create(otherProject, { title: "Outro", findingIds: [findingId] }),
    );
    await assert.rejects(
      store.create(projectId, {
        title: "Outro",
        findingIds: [findingId, findingId],
      }),
    );
    const created = await store.create(projectId, {
      title: "Investigação <script>alert(1)</script>",
      findingIds: [findingId],
    });
    const reportId = created.reportId;
    finding.title = "Alterado depois";
    assert.equal(
      (await store.read(projectId, { reportId, findingId })).content &&
        ((await store.read(projectId, { reportId, findingId })).content as any)
          .snapshot.title,
      "Exposição de perfil",
    );
    await assert.rejects(store.read(otherProject, { reportId }));
    await assert.rejects(store.read(projectId, { reportId: "../escape" }));
    assert.equal(
      (await store.generate(projectId, { reportId, name: "relatorio.html" }))
        .saved,
      false,
    );
    await assert.rejects(
      readFile(join(directory, projectId, "relatorio.html")),
    );

    // Independent parallel updates must survive; a new store simulates restart.
    await Promise.all(
      [
        "summary",
        "scope",
        "methodology",
        "limitations",
        "conclusion",
        "remediationPlan",
      ].map((section) =>
        store.update(projectId, {
          reportId,
          target: "section",
          section,
          content: `Conteúdo ${section}\nSegunda linha`,
        }),
      ),
    );
    const invalid = await store.update(projectId, {
      reportId,
      target: "section",
      section: "scope",
      content: "",
    });
    assert.equal(invalid.saved, false);
    const resumed = new ReportStore(directory, {
      findings: async () => [],
      evidenceExists: async (_p, ids) =>
        ids.every((id) => evidenceAvailable && id === evidenceId),
    });
    assert.equal(
      (await resumed.read(projectId, { reportId, section: "scope" })).content,
      "Conteúdo scope\nSegunda linha",
    );
    const details = {
      steps: "GET /perfil",
      observed: "HTTP 200 e dados",
      impact: "Exposição confirmada no perfil testado",
      recommendation: "Validar autorização e repetir o teste",
      evidence: [
        {
          evidenceId,
          excerpt: '<script>alert(1)</script>\n<img src="https://evil.test/a">',
        },
      ],
    };
    assert.equal(
      (
        await store.update(projectId, {
          reportId,
          target: "finding",
          findingId,
          details: {
            ...details,
            evidence: [{ evidenceId: randomUUID(), excerpt: "Inventado" }],
          },
        })
      ).saved,
      false,
    );
    await store.update(projectId, {
      reportId,
      target: "finding",
      findingId,
      details,
    });
    evidenceAvailable = false;
    assert.equal(
      (await store.generate(projectId, { reportId, name: "relatorio.html" }))
        .saved,
      false,
    );
    evidenceAvailable = true;
    await assert.rejects(
      store.generate(projectId, { reportId, name: "../escape.html" }),
    );
    const generated = await store.generate(projectId, {
      reportId,
      name: "relatorio.html",
    });
    assert.equal(generated.saved, true);
    const html = await readFile(generated.path!, "utf8");
    const $ = load(html);
    assert.equal($("script,img,iframe,form").length, 0);
    assert.ok($("pre").text().includes("<script>alert(1)</script>"));
    assert.ok($("h3").text().includes("Exposição de perfil"));
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /@media print/);
    assert.equal($("tbody tr").first().find("td").text(), "1");
    assert.equal($("tbody tr").last().find("td").text(), "0");
    await store.update(projectId, {
      reportId,
      target: "section",
      section: "summary",
      content: "Resumo revisado",
    });
    await store.generate(projectId, { reportId, name: "relatorio.html" });
    const files = await readdir(join(directory, projectId));
    const backup = files.find((name) => name.endsWith(".bak"));
    assert.ok(backup);
    assert.equal(
      await readFile(join(directory, projectId, backup), "utf8"),
      html,
    );
    assert.match(await readFile(generated.path!, "utf8"), /Resumo revisado/);
    assert.ok(!files.some((name) => name.endsWith(".tmp")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("relatório sem achados exige narrativa completa e não declara segurança global", async () => {
  const directory = await mkdtemp(join(tmpdir(), "deepcheck-empty-report-"));
  const store = new ReportStore(directory, {
    findings: async () => [],
    evidenceExists: async () => true,
  });
  const projectId = randomUUID();
  try {
    const { reportId } = await store.create(projectId, {
      title: "Sem achados",
      findingIds: [],
    });
    for (const section of [
      "summary",
      "scope",
      "methodology",
      "limitations",
      "conclusion",
      "remediationPlan",
    ])
      await store.update(projectId, {
        reportId,
        target: "section",
        section,
        content: "Não se aplica; investigação não concluída.",
      });
    const result = await store.generate(projectId, {
      reportId,
      name: "vazio.html",
    });
    assert.match(
      await readFile(result.path!, "utf8"),
      /não comprova ausência de vulnerabilidades/,
    );
    const tool = reportTools.find((t) => t.name === "generate_report")!;
    assert.deepEqual(tool.parameters.required, ["reportId", "name"]);
    assert.ok(!("html" in tool.parameters.properties));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
