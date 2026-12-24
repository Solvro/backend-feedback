import "@fontsource-variable/montserrat";
import { lazy } from "react";
import { createRoot } from "react-dom/client";
import { Demo } from "./demo.tsx";
import { Fields } from "./fields.tsx";
import { Long } from "./long.tsx";
import "./style.css";

// They use the picture tools directly, and the other pages must not load them.
const Ways = lazy(async () => ({ default: (await import("./ways-page.tsx")).Ways }));
const Lines = lazy(async () => ({ default: (await import("./lines-page.tsx")).Lines }));

const search = new URLSearchParams(location.search);
if (search.get("theme") === "dark") document.documentElement.classList.add("dark");
document.documentElement.lang = search.get("lang") === "en" ? "en" : "pl";

const pages = { demo: Demo, fields: Fields, long: Long, ways: Ways, lines: Lines };
const Page = pages[(search.get("page") ?? "demo") as keyof typeof pages] ?? Demo;
createRoot(document.getElementById("app")!).render(<Page />);
