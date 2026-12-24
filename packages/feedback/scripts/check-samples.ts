/** Type-check every ts and tsx sample of the guide, so that copying one always works. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = join(root, ".samples");
const guide = ["INTEGRATION.md", "README.md"]
  .map((name) => readFileSync(join(root, name), "utf8"))
  .join("\n");
const samples = [...guide.matchAll(/^```(tsx?)\n([\s\S]*?)^```/gm)];
if (samples.length < 5) throw Error("The samples of the guide were not found");

// The longest sample is also a file that the browser tests and the Next.js example run.
const later = readFileSync(join(root, "../../examples/next/app/later/feedback-later.tsx"), "utf8");
if (!samples.some(([, , code]) => code === later))
  throw Error("The guide and examples/next/app/later/feedback-later.tsx differ");

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
try {
  const files = samples.map(([, type, code], index) => {
    const line = guide.slice(0, guide.indexOf(code!)).split("\n").length;
    const name = `line-${line}-${index}.${type}`;
    writeFileSync(join(folder, name), `${code}\nexport {};\n`);
    return name;
  });
  writeFileSync(
    join(folder, "host.d.ts"),
    // What the samples expect from the application and from Next.js.
    `declare module "@/lib/session" {
  export function useSession(): { loading: boolean; user: { id: string; name: string; email: string } | null };
  export function signOut(): Promise<void>;
}
declare module "@/components/feedback-later" {
  export function openFeedback(kind?: string): boolean;
}
declare module "next/navigation" {
  export function usePathname(): string;
  export function useParams(): Record<string, string | string[] | undefined>;
}
`,
  );
  writeFileSync(
    join(folder, "tsconfig.json"),
    JSON.stringify({
      extends: "../../../tsconfig.base.json",
      compilerOptions: {
        types: ["node"],
        noUnusedLocals: false,
        paths: {
          "@solvro/feedback": ["../src/index.ts"],
          "@solvro/feedback/react": ["../src/react.tsx"],
          "@solvro/feedback/*": ["../src/*.ts"],
        },
      },
      files: [...files, "host.d.ts", "../src/css.d.ts"],
    }),
  );
  execFileSync(join(root, "../../node_modules/.bin/tsc"), ["-p", folder], { stdio: "inherit" });
  console.log(`${samples.length} samples are correct`);
} catch {
  process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
