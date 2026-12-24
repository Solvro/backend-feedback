#!/usr/bin/env node
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const PAGE = /^page\.(tsx?|jsx?|mdx?)$/;
const PAGES_FILE = /^(.+)\.(tsx?|jsx?|mdx?)$/;

/** An optional catch-all also matches without any segment, and then has no parameter. */
function forms(route: string): string[] {
  const optional = /^(.*)\/\[\[\.\.\.([\w-]+)\]\]$/.exec(route);
  return optional ? [optional[1] || "/", `${optional[1]}/[...${optional[2]}]`] : [route];
}

function appRoutes(folder: string, route = ""): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const { name } = entry;
    if (!entry.isDirectory()) return PAGE.test(name) ? forms(route || "/") : [];
    // Private folders, and intercepted routes, which show under their real address.
    if (name.startsWith("_") || /^\(\.+\)/.test(name)) return [];
    // Groups and parallel routes are not part of the address.
    const hidden = /^\(.+\)$/.test(name) || name.startsWith("@");
    return appRoutes(join(folder, name), hidden ? route : `${route}/${name}`);
  });
}

function pagesRoutes(folder: string, route = ""): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const { name } = entry;
    if (entry.isDirectory())
      return !route && name === "api" ? [] : pagesRoutes(join(folder, name), `${route}/${name}`);
    const page = PAGES_FILE.exec(name)?.[1];
    if (!page || page.endsWith(".d") || (!route && /^(_.*|404|500)$/.test(page))) return [];
    return forms(page === "index" ? route || "/" : `${route}/${page}`);
  });
}

/** Every page template of a Next.js application, in the form `routeTemplate` makes. */
export function listRoutes(project: string): string[] {
  const found = ["app", "src/app"].flatMap((name) => {
    const folder = join(project, name);
    return existsSync(folder) ? appRoutes(folder) : [];
  });
  for (const name of ["pages", "src/pages"]) {
    const folder = join(project, name);
    if (existsSync(folder)) found.push(...pagesRoutes(folder));
  }
  return [...new Set(found)].sort();
}

const [command, folder = "."] = process.argv.slice(2);
if (command === "routes") {
  const routes = listRoutes(resolve(folder));
  if (routes.length) console.log(routes.join("\n"));
  else {
    console.error(`No Next.js pages found in ${resolve(folder)}`);
    process.exitCode = 1;
  }
} else if (command) {
  console.error("Usage: solvro-feedback routes [folder of the Next.js application]");
  process.exitCode = 1;
}
