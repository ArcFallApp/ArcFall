// `npm run build:setup`: builds the app, then the installer that carries it, and copies the result
// to target/release/setup/ArcFall-Setup-<version>.exe.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const release = path.join(root, "target", "release");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

function run(title, cmd, env = {}) {
  console.log(`\n== ${title}\n> ${cmd}`);
  execSync(cmd, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
}

// 1. The app (its beforeBuildCommand builds the renderer).
run("app", "npx tauri build --no-bundle");
const appExe = path.join(release, "app.exe");
if (!fs.existsSync(appExe)) throw new Error(`missing ${appExe}`);

// 2 + 3. The installer UI (beforeBuildCommand: build:setup-ui) and the installer, embedding app.exe.
// TAURI_APP_PATH selects the installer's tauri.conf.json (`-c` would merge into the app's).
run("installer", "npx tauri build --no-bundle", {
  TAURI_APP_PATH: path.join(root, "installer", "src-tauri"),
  TAURI_FRONTEND_PATH: root,
  ARCFALL_APP_EXE: appExe,
});
const setupExe = path.join(release, "arcfall-setup.exe");
if (!fs.existsSync(setupExe)) throw new Error(`missing ${setupExe}`);

// 4. The file users download.
const outDir = path.join(release, "setup");
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `ArcFall-Setup-${version}.exe`);
fs.copyFileSync(setupExe, out);

// 5. Size and SHA-256.
const bytes = fs.readFileSync(out);
const sha = createHash("sha256").update(bytes).digest("hex");
const mb = (n) => (n / 1024 / 1024).toFixed(1);
console.log(`\n${out}\n  size    ${mb(bytes.length)} MB (app.exe ${mb(fs.statSync(appExe).size)} MB)\n  sha256  ${sha}`);

// 6. What the app's update check reads from the release: the installer's SHA-256 and the notes.
fs.writeFileSync(`${out}.sha256`, `${sha}  ArcFall-Setup-${version}.exe\n`);
const notes = path.join(root, "releases", `${version}.json`);
if (!fs.existsSync(notes)) throw new Error(`missing ${notes}: write the release notes first`);
fs.copyFileSync(notes, path.join(outDir, `ArcFall-${version}.json`));
console.log(`  + ${path.basename(out)}.sha256, ArcFall-${version}.json`);
