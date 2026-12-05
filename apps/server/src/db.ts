import pg from "pg";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { mkdir, readdir, readFile } from "node:fs/promises";
export const root = resolve(
  fileURLToPath(new URL("../../../", import.meta.url)),
);
export const dataDir = resolve(process.env.DATA_DIR || resolve(root, "data"));
const databaseUrl =
  process.env.DATABASE_URL ||
  "postgres://deepcheck:deepcheck@127.0.0.1:5432/deepcheck";
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)
)
  throw new Error("O PostgreSQL deve ser local.");
export const db = new pg.Pool({ connectionString: databaseUrl });
export async function migrate() {
  for (const dir of ["reports", "evidence", "sandbox"])
    await mkdir(resolve(dataDir, dir), { recursive: true });
  await db.query(
    "CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)",
  );
  for (const name of (await readdir(resolve(root, "migrations")))
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    if (
      (await db.query("SELECT name FROM migrations WHERE name=$1", [name]))
        .rowCount
    )
      continue;
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        await readFile(resolve(root, "migrations", name), "utf8"),
      );
      await client.query("INSERT INTO migrations VALUES ($1)", [name]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  await db.query(
    "UPDATE chats SET status='interrupted' WHERE status='running'",
  );
}
export async function project(id: string) {
  const row = (await db.query("SELECT data FROM projects WHERE id=$1", [id]))
    .rows[0];
  if (!row)
    throw Object.assign(new Error("Projeto não encontrado"), {
      statusCode: 404,
    });
  return row.data;
}
