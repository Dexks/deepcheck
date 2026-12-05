import { spawnSync } from "node:child_process";
const result = spawnSync(
  "pnpm",
  [
    "--filter",
    "@deepcheck/server",
    "exec",
    "tsx",
    "--test",
    "../../tests/browser.test.ts",
  ],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, BROWSER_TEST: "1" },
  },
);
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
