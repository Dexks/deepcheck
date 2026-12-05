import { evidenceExcerpt } from "./tool-output.js";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import { db, dataDir } from "./db.js";
export const findingSchema = z.object({
  title: z.string().min(1),
  url: z.string().default(""),
  type: z.string().default(""),
  description: z.string().min(1),
  tag: z.enum(["Investigar", "Seguro", "Vulnerável"]),
  evidenceIds: z.array(z.string().uuid()).default([]),
  severity: z.string().default(""),
  recommendation: z.string().default(""),
});
export const boxSchema = z.object({
  nome: z.string().min(1),
  global: z.boolean(),
  texto: z.string(),
  chatId: z.string().uuid().nullish(),
});
export async function saveFinding(
  projectId: string,
  input: unknown,
  origin: string,
  id: string = randomUUID(),
) {
  const data = findingSchema.parse(input);
  if (data.tag === "Vulnerável" && !data.evidenceIds.length)
    throw new Error("Achado Vulnerável exige evidência registrada.");
  for (const eid of data.evidenceIds)
    if (
      !(
        await db.query(
          "SELECT id FROM evidence WHERE id=$1 AND project_id=$2",
          [eid, projectId],
        )
      ).rowCount
    )
      throw new Error("Evidência não pertence ao projeto.");
  const value = { ...data, id, origin, createdAt: new Date().toISOString() };
  await db.query(
    "INSERT INTO findings VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET data=$3 WHERE findings.project_id=$2",
    [id, projectId, value],
  );
  return value;
}
export async function boxes(projectId: string, chatId?: string) {
  return (
    await db.query(
      'SELECT id,chat_id AS "chatId",data FROM databoxes WHERE project_id=$1 AND (chat_id IS NULL OR chat_id=$2) ORDER BY id',
      [projectId, chatId || null],
    )
  ).rows.map((r) => ({ ...r.data, id: r.id, chatId: r.chatId }));
}
export async function saveBox(
  projectId: string,
  input: unknown,
  chatId?: string,
  id: string = randomUUID(),
) {
  const data = boxSchema.parse(input);
  const local = data.global ? null : chatId || data.chatId;
  if (!data.global && !local) throw new Error("Caixa local exige chat.");
  if (
    local &&
    !(
      await db.query("SELECT id FROM chats WHERE id=$1 AND project_id=$2", [
        local,
        projectId,
      ])
    ).rowCount
  )
    throw new Error("Chat não pertence ao projeto.");
  await db.query(
    "INSERT INTO databoxes VALUES($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET chat_id=$3,data=$4 WHERE databoxes.project_id=$2",
    [id, projectId, local, data],
  );
  return { ...data, id, chatId: local };
}
export async function saveEvidence(
  projectId: string,
  origin: string,
  value: unknown,
) {
  const id = randomUUID();
  const dir = resolve(dataDir, "evidence", projectId);
  await mkdir(dir, { recursive: true });
  const path = resolve(dir, id + ".json");
  await writeFile(path, JSON.stringify(value, null, 2));
  await db.query(
    "INSERT INTO evidence(id,project_id,origin,path) VALUES($1,$2,$3,$4)",
    [id, projectId, origin, path],
  );
  return id;
}
export function cleanReport(html: string) {
  return (
    '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; base-uri &#39;none&#39;; form-action &#39;none&#39;"></head><body>' +
    sanitizeHtml(html, {
      allowedTags: [...sanitizeHtml.defaults.allowedTags, "style", "img"],
      allowedAttributes: {
        "*": ["class", "id", "style"],
        a: ["href"],
        img: ["src", "alt"],
      },
      allowedSchemes: ["data"],
      allowVulnerableTags: true,
      transformTags: {
        a: (_tag, attributes): sanitizeHtml.Tag =>
          /^#[a-zA-Z0-9_-]+$/.test(attributes.href || "")
            ? { tagName: "a", attribs: { href: attributes.href } }
            : { tagName: "span", attribs: {} },
      },
    }) +
    "</body></html>"
  );
}

export async function saveScreenshot(
  projectId: string,
  origin: string,
  image: Buffer,
) {
  const id = randomUUID();
  const dir = resolve(dataDir, "evidence", projectId);
  await mkdir(dir, { recursive: true });
  const path = resolve(dir, id + ".png");
  await writeFile(path, image);
  await db.query(
    "INSERT INTO evidence(id,project_id,origin,path) VALUES($1,$2,$3,$4)",
    [id, projectId, origin, path],
  );
  return {
    evidenceId: id,
    url: `/api/projects/${projectId}/evidence/${id}?image=1`,
  };
}

export async function readEvidence(projectId: string, input: unknown) {
  const args = z
    .object({
      evidenceId: z.string().uuid(),
      field: z.string().min(1).max(200).optional(),
      offset: z.number().int().safe().min(0).default(0),
      limit: z.number().int().min(1).max(4000).default(2000),
      query: z.string().min(1).max(500).optional(),
    })
    .strict()
    .parse(input);
  const row = (
    await db.query("SELECT path FROM evidence WHERE id=$1 AND project_id=$2", [
      args.evidenceId,
      projectId,
    ])
  ).rows[0];
  if (!row) throw new Error("Evid?ncia n?o pertence ao projeto ou n?o existe.");
  const value = JSON.parse(await readFile(row.path, "utf8"));
  return { evidenceId: args.evidenceId, ...evidenceExcerpt(value, args) };
}
