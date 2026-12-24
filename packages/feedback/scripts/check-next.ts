/** Install the packed file in an empty Next.js application and build it. */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pack } from "./check-package.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), "solvro-feedback-next-"));
const app = join(folder, "app");
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, {
    cwd: app,
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", CI: "1", NEXT_PUBLIC_FEEDBACK_APP: "key" },
  });
try {
  cpSync(join(root, "../../examples/next"), app, {
    recursive: true,
    filter: (path) => !/node_modules|\.next/.test(path),
  });
  const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  };
  manifest.dependencies["@solvro/feedback"] = `file:${pack(folder)}`;
  writeFileSync(join(app, "package.json"), JSON.stringify(manifest, null, 2));
  run("pnpm", "install", "--ignore-workspace", "--no-frozen-lockfile", "--prefer-offline");
  run("pnpm", "exec", "next", "build");
  const routes = execFileSync("pnpm", ["exec", "solvro-feedback", "routes"], {
    cwd: app,
    encoding: "utf8",
  });
  if (routes.trim() !== "/\n/later\n/quiz/[quizId]") throw Error(`Unexpected routes:\n${routes}`);
  // The form must not be part of what every visitor downloads.
  const pages = readdirSync(join(app, ".next/server/app"), { recursive: true, encoding: "utf8" });
  const page = pages.find((name) => name.endsWith("index.html"));
  if (page) {
    const html = readFileSync(join(app, ".next/server/app", page), "utf8");
    for (const [, script] of html.matchAll(/src="\/_next\/([^"?]+\.js)/g)) {
      const code = readFileSync(join(app, ".next", script!), "utf8");
      if (code.includes("Co warto zmienić")) throw Error("The form is loaded with the page");
    }
  }
  // Beside the application it is not in the first download at all.
  const later = pages.find((name) => name.endsWith("later.html"));
  if (!later) throw Error("The page that loads the widget later was not built");
  const html = readFileSync(join(app, ".next/server/app", later), "utf8");
  for (const [, script] of html.matchAll(/src="\/_next\/([^"?]+\.js)/g))
    if (readFileSync(join(app, ".next", script!), "utf8").includes("solvro-feedback"))
      throw Error("The widget is loaded with the page that wanted it later");
  console.log("The packed file installs and builds in an empty Next.js application");
} finally {
  if (!process.env.KEEP) rmSync(folder, { recursive: true, force: true });
  else console.log(folder);
}
