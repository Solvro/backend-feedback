import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { shadowCssPlugin } from "../../packages/feedback/build/shadow-css.ts";

const source = (path: string) =>
  fileURLToPath(new URL(`../../packages/feedback/src/${path}`, import.meta.url));

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The playground runs on the sources, so a change to the widget shows at once.
export default defineConfig({
  plugins: [tailwindcss(), shadowCssPlugin()],
  resolve: {
    alias: {
      "@solvro/feedback/react": source("react.tsx"),
      "@solvro/feedback/mock": source("mock.ts"),
      "@solvro/feedback/route": source("route.ts"),
      "@solvro/feedback": source("index.ts"),
      // For the example of the guide, which is written for Next.js.
      "next/navigation": local("src/later/navigation.ts"),
      "@/lib/session": local("../next/lib/session.ts"),
    },
    dedupe: ["react", "react-dom"],
  },
  define: {
    "process.env.NEXT_PUBLIC_FEEDBACK_APP": '"00000000-0000-4000-8000-000000000000"',
    "process.env.NEXT_PUBLIC_RELEASE": '"2026.12.1"',
  },
  build: {
    sourcemap: true,
    rolldownOptions: {
      input: ["index.html", "later.html"].map(local),
    },
  },
});
