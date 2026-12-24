/** Build the package: modules for bundlers, one script for a plain page, types and licences. */
import tailwindcss from "@tailwindcss/vite";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type InlineConfig, type Plugin } from "vite";
import { shadowCssPlugin } from "../build/shadow-css.ts";

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};
const dist = join(root, "dist");
const outside = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.peerDependencies)];
export const isOutside = (id: string) =>
  outside.some((name) => id === name || id.startsWith(`${name}/`));

// The maps stay in this folder, for checks and for reading a stack trace. They would be most of
// the packed file, so it has none, and `hidden` keeps the scripts from asking for them.
const shared: InlineConfig = {
  root,
  configFile: false,
  logLevel: "warn",
  plugins: [tailwindcss(), shadowCssPlugin()],
};

/** Packages whose code ends up in the script-tag build. */
const bundled = new Map<string, string>();
const collectPackages: Plugin = {
  name: "collect-packages",
  generateBundle(_, output) {
    for (const chunk of Object.values(output)) {
      if (chunk.type !== "chunk") continue;
      for (const id of Object.keys(chunk.modules)) {
        const found = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id.replace(/^\0/, ""));
        if (found) bundled.set(found[2]!, found[1]!);
      }
    }
  },
};

function licences(): string {
  const parts = [
    "Code from other projects, with their licences.",
    "",
    "In every build: the button, the dialog and the switch started from shadcn/ui, and the styles",
    "contain Tailwind CSS. In the script-tag build (dist/script) also the other packages below;",
    "the module build installs those as dependencies.",
    "",
  ];
  const add = (title: string, text: string) =>
    parts.push("=".repeat(80), title, "", text.trim(), "");
  add("shadcn/ui: MIT", readFileSync(join(root, "third-party/shadcn-ui.txt"), "utf8"));
  // Its styles are compiled into ours, so it is not among the bundled modules.
  bundled.set("tailwindcss", join(root, "node_modules/tailwindcss"));
  for (const [name, folder] of [...bundled].sort(([a], [b]) => a.localeCompare(b))) {
    const { version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
      version: string;
      license?: string;
    };
    const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
    if (!license && !file) throw Error(`${name} does not state its licence`);
    add(
      `${name} ${version}: ${license ?? "see below"}`,
      file ? readFileSync(join(folder, file), "utf8") : "(no licence file in the package)",
    );
  }
  return `${parts.join("\n")}\n`;
}

export async function buildPackage() {
  rmSync(dist, { recursive: true, force: true });
  await Promise.all([
    build({
      ...shared,
      build: {
        outDir: dist,
        emptyOutDir: false,
        target: "es2022",
        sourcemap: "hidden",
        minify: false,
        lib: {
          entry: Object.fromEntries(
            ["index", "react", "route", "mock"].map((name) => [
              name,
              join(root, `src/${name}.${name === "react" ? "tsx" : "ts"}`),
            ]),
          ),
          formats: ["es"],
        },
        rolldownOptions: {
          external: isOutside,
          output: {
            entryFileNames: "[name].js",
            chunkFileNames: "chunks/[name]-[hash].js",
            // Next.js needs to be told that this entry runs in the browser.
            banner: (chunk) => (chunk.name === "react" ? '"use client";' : ""),
          },
        },
      },
    }),
    build({
      ...shared,
      plugins: [...shared.plugins!, collectPackages],
      define: { "process.env.NODE_ENV": '"production"' },
      build: {
        outDir: join(dist, "script"),
        emptyOutDir: false,
        target: "es2022",
        sourcemap: "hidden",
        minify: true,
        lib: { entry: join(root, "src/script.ts"), formats: ["es"] },
        rolldownOptions: {
          output: {
            entryFileNames: "solvro-feedback.js",
            chunkFileNames: "[name]-[hash].js",
            // Vite keeps the whitespace of libraries; nobody bundles this one again.
            minify: { compress: true, mangle: true, codegen: true },
            // What the button shares with the form is one file, not several small ones.
            codeSplitting: {
              groups: [
                { name: "shared", test: /\/src\/(i18n|draft|add-styles|locales\/core)\.ts$/ },
              ],
            },
          },
        },
      },
    }),
    build({
      ...shared,
      plugins: [],
      build: {
        outDir: dist,
        emptyOutDir: false,
        target: "node20",
        sourcemap: "hidden",
        minify: false,
        lib: { entry: join(root, "src/cli.ts"), formats: ["es"] },
        rolldownOptions: { external: /^node:/, output: { entryFileNames: "cli.js" } },
      },
    }),
  ]);
  execFileSync(
    join(root, "../../node_modules/.bin/tsc"),
    ["-p", join(root, "tsconfig.build.json")],
    {
      stdio: "inherit",
    },
  );
  // Declarations point at each other by the names that exist in the package.
  for (const entry of readdirSync(join(dist, "types"), { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".d.ts")) continue;
    const file = join(dist, "types", entry);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(/(["'])(\.{1,2}\/[^"']+)\.tsx?\1/g, "$1$2.js$1"),
    );
  }
  writeFileSync(join(dist, "THIRD_PARTY_LICENSES.txt"), licences());
  if (!existsSync(join(dist, "cli.js"))) throw Error("The command is missing");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildPackage();
  const { reportSizes } = await import("./sizes.ts");
  reportSizes();
}
