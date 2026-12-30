// `npm run dev:setup`: runs `tauri dev` for the installer (installer/src-tauri) instead of the app.
// The CLI would otherwise find src-tauri/tauri.conf.json first; TAURI_APP_PATH points it at ours.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const child = spawn("npx", ["tauri", "dev", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  shell: true,
  env: {
    ...process.env,
    TAURI_APP_PATH: path.join(root, "installer", "src-tauri"),
    TAURI_FRONTEND_PATH: root,
  },
});
child.on("exit", (code) => process.exit(code ?? 1));
