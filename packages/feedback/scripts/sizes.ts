/** What a person downloads, gzipped, from the script-tag build. Fails over the 5 kB limit. */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const folder = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist/script");
const ENTRY = "solvro-feedback.js";
const LIMIT = 5000;

/** A file with everything it imports at once. */
function closure(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const code = readFileSync(join(folder, file), "utf8");
  for (const [, , name] of code.matchAll(/(?:from|import)\s*(["'])\.\/([^"']+)\1/g))
    closure(name!, seen);
  return seen;
}
const gzip = (files: Iterable<string>) =>
  [...files].reduce(
    (sum, file) =>
      sum +
      gzipSync(readFileSync(join(folder, file), "utf8").replace(/\n\/\/# source.*$/s, "")).length,
    0,
  );
/** Share of React in a set of files, estimated from the source maps. */
function withoutReact(files: string[]): number {
  let total = 0;
  for (const file of files) {
    const map = JSON.parse(readFileSync(join(folder, `${file}.map`), "utf8")) as {
      sources: string[];
      sourcesContent: string[];
    };
    const weigh = (wanted: (name: string) => boolean) =>
      map.sources.reduce(
        (sum, name, index) => sum + (wanted(name) ? (map.sourcesContent[index]?.length ?? 0) : 0),
        0,
      );
    const react = weigh((name) => /node_modules\/(react|react-dom|scheduler)\//.test(name));
    total +=
      gzip([file]) *
      (1 -
        react /
          Math.max(
            1,
            weigh(() => true),
          ));
  }
  return Math.round(total);
}

export function reportSizes() {
  const files = readdirSync(folder).filter((name) => name.endsWith(".js"));
  const before = closure(ENTRY);
  const find = (name: string) => files.find((file) => file.startsWith(name)) ?? "";
  const extra = (names: string[], known: Set<string>) =>
    [...new Set(names.filter(Boolean).flatMap((name) => [...closure(name)]))].filter(
      (name) => !known.has(name),
    );
  const form = extra([find("form")], before);
  const known = new Set([...before, ...form]);
  const tools = extra(["capture", "prepare", "picture-view", "point-layer"].map(find), known);
  const size = (value: number) => `${(value / 1000).toFixed(1)} kB`;
  const first = gzip(before);
  console.log(`Before opening: ${size(first)} gzip (limit ${size(LIMIT)})`);
  console.log(`Form: ${size(gzip(form))} gzip, about ${size(withoutReact(form))} without React`);
  console.log(`Picture tools: ${size(gzip(tools))} gzip`);
  if (first > LIMIT) {
    console.error("The part loaded before opening is over its limit");
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) reportSizes();
