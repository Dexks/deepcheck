import { spawnSync } from "node:child_process";
const result = spawnSync("pnpm", ["test"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, TEST_AJAX: "1", TEST_DOCKER: "1" },
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
