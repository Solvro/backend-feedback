/** Look at the packed file as somebody who installs it: complete, readable and honest. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const problems: string[] = [];
const expect = (good: unknown, message: string) => {
  if (!good) problems.push(message);
};

export function pack(folder: string): string {
  execFileSync("pnpm", ["pack", "--pack-destination", folder], { cwd: root, stdio: "ignore" });
  return join(
    folder,
    readdirSync(folder).find((name) => name.endsWith(".tgz"))!,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = mkdtempSync(join(tmpdir(), "solvro-feedback-"));
  try {
    execFileSync("tar", ["xzf", pack(folder), "-C", folder]);
    const inside = join(folder, "package");
    const files = readdirSync(inside, { recursive: true, encoding: "utf8" });
    const has = (name: string) => files.includes(name);
    const read = (name: string) => readFileSync(join(inside, name), "utf8");
    const manifest = JSON.parse(read("package.json")) as {
      license?: string;
      exports: Record<string, string | { types: string; default: string }>;
      dependencies: Record<string, string>;
    };

    // The owner has not chosen a licence yet, so the package must not claim one.
    expect(!("license" in manifest), "package.json names a licence");
    expect(!files.some((name) => /^licen[cs]e/i.test(name)), "there is a licence file");
    for (const entry of Object.values(manifest.exports))
      for (const target of typeof entry === "string" ? [entry] : [entry.types, entry.default])
        if (!target.includes("*")) expect(has(target.slice(2)), `${target} is missing`);

    for (const name of ["README.md", "INTEGRATION.md"]) expect(has(name), `${name} is missing`);
    // They would be most of it. `pnpm build` leaves them beside the scripts.
    expect(!files.some((name) => name.endsWith(".map")), "source maps are packed");

    const scripts = files.filter((name) => /^dist\/.*\.js$/.test(name));
    for (const name of scripts) {
      // Only passes on another file, so there is no source to map.
      if (/^export \{[^}]*\} from "[^"]+";\s*$/.test(read(name))) continue;
      // A browser would look for a file that is not there.
      expect(!read(name).includes("//# sourceMappingURL="), `${name} asks for its source map`);
      const beside = join(root, `${name}.map`);
      expect(existsSync(beside), `${name} was built without a source map`);
      if (!existsSync(beside)) continue;
      const map = JSON.parse(readFileSync(beside, "utf8")) as {
        sources: string[];
        sourcesContent?: (string | null)[];
      };
      expect(
        map.sources.length > 0 &&
          map.sources.every((_, index) => typeof map.sourcesContent?.[index] === "string"),
        `${name}.map does not hold every source`,
      );
      expect(!/\/Users\/|\/home\//.test(map.sources.join()), `${name}.map names a local folder`);
    }
    expect(read("dist/react.js").startsWith('"use client"'), "the React entry misses “use client”");
    expect(read("dist/cli.js").startsWith("#!"), "the command cannot be run");
    const licences = read("dist/THIRD_PARTY_LICENSES.txt");
    for (const notice of ["Copyright (c) 2023 shadcn", "Copyright (c) Tailwind Labs, Inc."])
      expect(licences.includes(notice), `the notice "${notice}" is missing`);
    for (const name of [...Object.keys(manifest.dependencies), "react", "react-dom"])
      expect(licences.includes(`${name} `), `the licence of ${name} is not listed`);
    expect(!files.some((name) => /(^|\/)(test|e2e|scripts)\//.test(name)), "tests are packed");
    expect(
      !scripts.some((name) => name.startsWith("dist/script") && /process\.env/.test(read(name))),
      "the script-tag build needs a bundler",
    );
    if (problems.length) {
      console.error(problems.map((problem) => `- ${problem}`).join("\n"));
      process.exitCode = 1;
    } else {
      const size = statSync(
        join(
          folder,
          readdirSync(folder).find((name) => name.endsWith(".tgz"))!,
        ),
      );
      console.log(
        `The package is complete: ${files.length} files, ${scripts.length} scripts, ${Math.round(size.size / 1000)} kB`,
      );
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
