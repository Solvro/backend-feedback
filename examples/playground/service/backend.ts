import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The service of this repository, or another copy of its `backend` folder. */
export const backend = resolve(
  process.env.SERVICE_DIR ?? fileURLToPath(new URL("../../../backend", import.meta.url)),
);
