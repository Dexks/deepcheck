import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
process.chdir(resolve(import.meta.dirname, ".."));
if (Number(process.versions.node.split(".")[0]) < 22)
  throw new Error("Instale Node.js 22 ou superior.");
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}
function run(command, args) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: process.env,
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `Falha em ${command} ${args.join(" ")}. Verifique o pré-requisito e tente novamente.`,
    );
}
run("pnpm", ["--version"]);
run("pnpm", ["install", "--frozen-lockfile"]);
if (!process.env.DATABASE_URL)
  run("docker", ["compose", "up", "-d", "--wait", "postgres"]);
run("pnpm", ["migrate"]);
run("pnpm", ["build"]);
run("pnpm", ["start"]);
