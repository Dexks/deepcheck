import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  copyFile,
  rm,
} from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { db, dataDir } from "./db.js";
import { cleanReport, findingSchema } from "./records.js";

const text = z.string().trim().min(1);
const sections = [
  "summary",
  "scope",
  "methodology",
  "limitations",
  "conclusion",
  "remediationPlan",
] as const;
const sectionSchema = z.enum(sections);
export const reportInstructions = `Relatórios: não escreva HTML. Siga esta ordem:
1. Liste e revise os achados; selecione explicitamente os IDs pertinentes ao pedido.
2. Use create_report para salvar o rascunho e guardar o reportId. Ele contém uma cópia dos achados selecionados.
3. Use update_report para cada seção: summary (resumo executivo), scope (escopo efetivamente testado), methodology (procedimentos executados), limitations (lacunas), conclusion (conclusão), remediationPlan (ações priorizadas e critérios de reteste). Diferencie URLs autorizadas de alvos testados. Explicite quando algo não se aplica.
4. Atualize cada achado com target=finding: steps, observed, impact, recommendation e evidence [{evidenceId,excerpt}]. Consulte read_evidence antes de citar evidências; inclua trechos suficientes, sem segredos desnecessários. Diferencie impacto observado de hipótese. Seguro vale só para o teste descrito. Vulnerável exige trecho de evidência vinculada ao achado.
5. Revise com read_report (section ou findingId para consultas menores). Corrija somente as partes indicadas em issues/errors. Para retomar rascunho use o reportId, sem recriar tudo.
6. Use generate_report com reportId e name terminado em .html. Só anuncie o arquivo quando receber path. A geração valida estrutura e referências, não comprova conclusões técnicas. Alterações nos achados originais não atualizam a cópia do relatório; crie outro rascunho para selecionar achados atualizados.`;

const toolString = { type: "string" };
const toolObject = (
  properties: Record<string, unknown>,
  required: string[],
) => ({ type: "object", properties, required, additionalProperties: false });
export const reportTools = [
  {
    name: "create_report",
    description:
      "Cria rascunho persistente com cópia dos achados selecionados. Retorna reportId. findingIds pode ser vazio para relatório sem achados.",
    parameters: toolObject(
      { title: toolString, findingIds: { type: "array", items: toolString } },
      ["title", "findingIds"],
    ),
  },
  {
    name: "update_report",
    description:
      "Salva uma parte, substituindo seu conteúdo. target=section exige section e content; target=finding exige findingId e details completos. Não envie campos do outro target. Erros preservam o rascunho.",
    parameters: toolObject(
      {
        reportId: toolString,
        target: { type: "string", enum: ["section", "finding"] },
        section: { type: "string", enum: [...sections] },
        content: toolString,
        findingId: toolString,
        details: toolObject(
          {
            steps: toolString,
            observed: toolString,
            impact: toolString,
            recommendation: toolString,
            evidence: {
              type: "array",
              items: toolObject(
                { evidenceId: toolString, excerpt: toolString },
                ["evidenceId", "excerpt"],
              ),
            },
          },
          ["steps", "observed", "impact", "recommendation", "evidence"],
        ),
      },
      ["reportId", "target"],
    ),
  },
  {
    name: "read_report",
    description:
      "Consulta rascunho e pendências. Prefira section ou findingId para ler uma parte; omita ambos para documento inteiro.",
    parameters: toolObject(
      {
        reportId: toolString,
        section: { type: "string", enum: [...sections] },
        findingId: toolString,
      },
      ["reportId"],
    ),
  },
  {
    name: "generate_report",
    description:
      "Valida rascunho salvo e gera HTML local com template fixo. Retorna path ou errors; mantém backup do HTML anterior. Não recebe HTML.",
    parameters: toolObject({ reportId: toolString, name: toolString }, [
      "reportId",
      "name",
    ]),
  },
];
const detailsSchema = z
  .object({
    steps: text,
    observed: text,
    impact: text,
    recommendation: text,
    evidence: z.array(
      z.object({ evidenceId: z.string().uuid(), excerpt: text }).strict(),
    ),
  })
  .strict();
const snapshotSchema = findingSchema.extend({ id: z.string().uuid() });
const draftSchema = z.object({
  version: z.literal(1),
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  title: text,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  sections: z.object(
    Object.fromEntries(sections.map((s) => [s, z.string()])) as Record<
      (typeof sections)[number],
      z.ZodString
    >,
  ),
  findings: z.array(
    z.object({ snapshot: snapshotSchema, details: detailsSchema.nullable() }),
  ),
});
export type ReportDraft = z.infer<typeof draftSchema>;
export const createReportSchema = z
  .object({
    title: text,
    findingIds: z
      .array(z.string().uuid())
      .refine((ids) => new Set(ids).size === ids.length, "IDs duplicados"),
  })
  .strict();
export const updateReportSchema = z.discriminatedUnion("target", [
  z
    .object({
      reportId: z.string().uuid(),
      target: z.literal("section"),
      section: sectionSchema,
      content: text,
    })
    .strict(),
  z
    .object({
      reportId: z.string().uuid(),
      target: z.literal("finding"),
      findingId: z.string().uuid(),
      details: detailsSchema,
    })
    .strict(),
]);
export const readReportSchema = z
  .object({
    reportId: z.string().uuid(),
    section: sectionSchema.optional(),
    findingId: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) => !(v.section && v.findingId), "Escolha section ou findingId");
export const generateReportSchema = z
  .object({
    reportId: z.string().uuid(),
    name: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+\.html$/, "Use nome simples terminado em .html"),
  })
  .strict();

type Issue = { field: string; message: string };
export function reportIssues(draft: ReportDraft): Issue[] {
  const issues: Issue[] = [];
  for (const section of sections)
    if (!draft.sections[section].trim())
      issues.push({
        field: `sections.${section}`,
        message: "Preencha esta seção; explicite quando não se aplica.",
      });
  for (const { snapshot, details } of draft.findings) {
    if (!details)
      issues.push({
        field: `findings.${snapshot.id}.details`,
        message:
          "Preencha reprodução, resultado, impacto, recomendação e evidências.",
      });
    else if (snapshot.tag === "Vulnerável" && !details.evidence.length)
      issues.push({
        field: `findings.${snapshot.id}.evidence`,
        message: "Vulnerável exige trecho de evidência.",
      });
  }
  return issues;
}

// Text stays text: target HTML, URLs and evidence can never become markup.
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const labels: Record<(typeof sections)[number], string> = {
  summary: "Resumo executivo",
  scope: "Escopo testado",
  methodology: "Metodologia",
  limitations: "Limitações",
  conclusion: "Conclusão",
  remediationPlan: "Plano de correção e reteste",
};
export function renderReport(
  draft: ReportDraft,
  generatedAt = new Date().toISOString(),
) {
  const paragraph = (value: string) => `<p class="prose">${escape(value)}</p>`;
  const section = (key: (typeof sections)[number]) =>
    `<section id="${key}"><h2>${labels[key]}</h2>${paragraph(draft.sections[key])}</section>`;
  const counts = ["Vulnerável", "Investigar", "Seguro"]
    .map(
      (tag) =>
        `<tr><th>${tag}</th><td>${draft.findings.filter((f) => f.snapshot.tag === tag).length}</td></tr>`,
    )
    .join("");
  const findings = draft.findings
    .map(({ snapshot: f, details: d }, index) => {
      if (!d) throw new Error("Relatório incompleto");
      return `<article id="finding-${f.id}"><h3>${index + 1}. ${escape(f.title)}</h3>
      <p><strong>${escape(f.tag)}</strong> · Severidade: ${escape(f.severity || "Não informada")}</p>
      <p>Alvo: ${escape(f.url || "Não informado")}<br>Tipo: ${escape(f.type || "Não informado")}<br>ID: ${f.id}</p>
      <h4>Descrição</h4>${paragraph(f.description)}<h4>Reprodução / procedimento</h4>${paragraph(d.steps)}
      <h4>Resultado observado</h4>${paragraph(d.observed)}<h4>Impacto demonstrado e hipóteses</h4>${paragraph(d.impact)}
      <h4>Evidências</h4>${d.evidence.length ? d.evidence.map((e) => `<p>Referência: ${e.evidenceId}</p><pre>${escape(e.excerpt)}</pre>`).join("") : paragraph("Nenhum trecho incluído. Consulte as limitações do teste.")}
      <h4>Recomendação</h4>${paragraph(d.recommendation)}</article>`;
    })
    .join("");
  return cleanReport(`<style>
    body{margin:0;background:#edf1f5;color:#172337;font:16px/1.6 system-ui,sans-serif}
    main{max-width:1000px;margin:32px auto;padding:48px;background:white;border-top:6px solid #175b85}
    h1{font-size:34px;line-height:1.2}h2{color:#175b85;border-bottom:1px solid #ced8e2;padding-bottom:8px;margin-top:40px}
    h3{font-size:23px}h4{margin-bottom:6px}.prose{white-space:pre-wrap;overflow-wrap:anywhere}
    table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:10px;border:1px solid #ced8e2}
    pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f4f7;padding:16px;font:13px/1.5 monospace}
    article{border-top:2px solid #ced8e2;margin-top:32px}nav{padding:16px;background:#f1f4f7}a{color:#175b85}
    .meta{color:#526277;font-size:14px;overflow-wrap:anywhere}
    @media(max-width:700px){main{margin:0;padding:24px}h1{font-size:28px}}
    @media print{body{background:white;font-size:11pt}main{margin:0;padding:0;max-width:none}h2,h3,h4{break-after:avoid}tr,pre{break-inside:avoid}article{break-before:page}@page{margin:18mm}}
    </style><main><header><p>DEEPCHECK · RELATÓRIO DE SEGURANÇA</p><h1>${escape(draft.title)}</h1>
    <p class="meta">Projeto: ${draft.projectId}<br>Relatório: ${draft.id}<br>Rascunho criado: ${draft.createdAt}<br>Gerado: ${generatedAt}</p></header>
    <nav><strong>Sumário</strong><ol>${sections
      .slice(0, 4)
      .map((s) => `<li><a href="#${s}">${labels[s]}</a></li>`)
      .join(
        "",
      )}<li><a href="#overview">Visão geral</a></li><li><a href="#findings">Achados detalhados</a></li><li><a href="#conclusion">Conclusão</a></li><li><a href="#remediationPlan">Plano de correção e reteste</a></li></ol></nav>
    ${section("summary")}${section("scope")}${section("methodology")}${section("limitations")}
    <section id="overview"><h2>Visão geral</h2><table><thead><tr><th>Resultado</th><th>Quantidade</th></tr></thead><tbody>${counts}</tbody></table>
    <p>Seguro refere-se somente ao teste descrito. Resultados pendentes não constituem vulnerabilidades confirmadas. Este relatório não comprova cobertura completa.</p></section>
    <section id="findings"><h2>Achados detalhados</h2>${findings || paragraph("Nenhum achado selecionado; isso não comprova ausência de vulnerabilidades.")}</section>
    ${section("conclusion")}${section("remediationPlan")}</main>`);
}

type Sources = {
  findings: (projectId: string, ids: string[]) => Promise<unknown[]>;
  evidenceExists: (projectId: string, ids: string[]) => Promise<boolean>;
};

export class ReportStore {
  private locks = new Map<string, Promise<unknown>>();
  constructor(
    private directory: string,
    private sources: Sources,
  ) {}
  private path(projectId: string, reportId: string) {
    z.string().uuid().parse(projectId);
    z.string().uuid().parse(reportId);
    return resolve(this.directory, projectId, reportId + ".json");
  }
  private async locked<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }
  private async atomic(path: string, content: string) {
    const temporary = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, content, { flag: "wx" });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  private async load(projectId: string, reportId: string) {
    const draft = draftSchema.parse(
      JSON.parse(await readFile(this.path(projectId, reportId), "utf8")),
    );
    if (draft.projectId !== projectId || draft.id !== reportId)
      throw new Error("Rascunho não pertence ao projeto.");
    return draft;
  }
  async create(projectId: string, input: unknown) {
    const args = createReportSchema.parse(input);
    const snapshots = (
      await this.sources.findings(projectId, args.findingIds)
    ).map((f) => snapshotSchema.parse(f));
    if (
      snapshots.length !== args.findingIds.length ||
      args.findingIds.some((id) => !snapshots.some((f) => f.id === id))
    )
      throw new Error("Achado não pertence ao projeto ou não existe.");
    const ids = [...new Set(snapshots.flatMap((f) => f.evidenceIds))];
    if (!(await this.sources.evidenceExists(projectId, ids)))
      throw new Error("Evidência não pertence ao projeto ou não existe.");
    const now = new Date().toISOString();
    const draft: ReportDraft = {
      version: 1,
      id: randomUUID(),
      projectId,
      title: args.title,
      createdAt: now,
      updatedAt: now,
      sections: Object.fromEntries(
        sections.map((s) => [s, ""]),
      ) as ReportDraft["sections"],
      findings: args.findingIds.map((id) => ({
        snapshot: snapshots.find((f) => f.id === id)!,
        details: null,
      })),
    };
    const path = this.path(projectId, draft.id);
    await mkdir(resolve(this.directory, projectId), { recursive: true });
    await this.atomic(path, JSON.stringify(draft, null, 2));
    return {
      reportId: draft.id,
      saved: true,
      findings: draft.findings.map((f) => f.snapshot),
      issues: reportIssues(draft),
    };
  }
  async read(projectId: string, input: unknown) {
    const args = readReportSchema.parse(input);
    const draft = await this.load(projectId, args.reportId);
    const finding = args.findingId
      ? draft.findings.find((f) => f.snapshot.id === args.findingId)
      : undefined;
    if (args.findingId && !finding)
      throw new Error("Achado não está neste relatório.");
    return {
      reportId: draft.id,
      content: args.section ? draft.sections[args.section] : finding || draft,
      issues: reportIssues(draft),
    };
  }
  async update(projectId: string, input: unknown) {
    const parsed = updateReportSchema.safeParse(input);
    if (!parsed.success)
      return {
        reportId: (input as any)?.reportId,
        saved: false,
        errors: parsed.error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      };
    const args = parsed.data;
    return this.locked(this.path(projectId, args.reportId), async () => {
      const draft = await this.load(projectId, args.reportId);
      if (args.target === "section")
        draft.sections[args.section] = args.content;
      else {
        const finding = draft.findings.find(
          (f) => f.snapshot.id === args.findingId,
        );
        if (!finding) throw new Error("Achado não está neste relatório.");
        const ids = args.details.evidence.map((e) => e.evidenceId);
        if (
          ids.some((id) => !finding.snapshot.evidenceIds.includes(id)) ||
          !(await this.sources.evidenceExists(projectId, ids))
        )
          return {
            reportId: draft.id,
            saved: false,
            errors: [
              {
                field: `findings.${args.findingId}.evidence`,
                message:
                  "Use evidências do projeto vinculadas ao achado selecionado.",
              },
            ],
          };
        finding.details = args.details;
      }
      draft.updatedAt = new Date().toISOString();
      await this.atomic(
        this.path(projectId, draft.id),
        JSON.stringify(draft, null, 2),
      );
      return { reportId: draft.id, saved: true, issues: reportIssues(draft) };
    });
  }
  async generate(projectId: string, input: unknown) {
    const args = generateReportSchema.parse(input);
    // Lock by output too: different drafts may intentionally edit the same HTML.
    const path = resolve(
      this.directory,
      z.string().uuid().parse(projectId),
      args.name,
    );
    return this.locked(path, () =>
      this.locked(this.path(projectId, args.reportId), async () => {
        const draft = await this.load(projectId, args.reportId);
        const errors = reportIssues(draft);
        if (
          !(await this.sources.evidenceExists(projectId, [
            ...new Set(draft.findings.flatMap((f) => f.snapshot.evidenceIds)),
          ]))
        )
          errors.push({
            field: "findings.evidence",
            message: "Evidência não pertence ao projeto ou não existe.",
          });
        if (errors.length) return { reportId: draft.id, saved: false, errors };
        const html = renderReport(draft);
        try {
          await copyFile(path, path + "." + randomUUID() + ".bak");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await this.atomic(path, html);
        return { reportId: draft.id, saved: true, path };
      }),
    );
  }
}

export const reports = new ReportStore(resolve(dataDir, "reports"), {
  findings: async (projectId, ids) =>
    (
      await db.query(
        "SELECT id,data FROM findings WHERE project_id=$1 AND id=ANY($2::uuid[])",
        [projectId, ids],
      )
    ).rows.map((r) => ({ ...r.data, id: r.id })),
  evidenceExists: async (projectId, ids) =>
    !ids.length ||
    (
      await db.query(
        "SELECT id FROM evidence WHERE project_id=$1 AND id=ANY($2::uuid[])",
        [projectId, [...new Set(ids)]],
      )
    ).rowCount === new Set(ids).size,
});
