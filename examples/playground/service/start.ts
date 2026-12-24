import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { backend } from "./backend.ts";
import { startGitHub } from "./github.ts";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const playground = dirname(here);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

/** The service's own environment, made on the first run. */
async function python(): Promise<string> {
  const venv = join(backend, ".venv");
  const found = join(venv, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (process.env.PYTHON) return process.env.PYTHON;
  if (!existsSync(found)) {
    console.log("Installing the service's requirements, only this once");
    await run(process.platform === "win32" ? "python" : "python3.13", ["-m", "venv", venv]);
    await run(found, ["-m", "pip", "install", "-q", "-r", join(backend, "requirements.txt")]);
  }
  return found;
}

async function answers(url: string, log: string): Promise<void> {
  for (const until = Date.now() + 30_000; Date.now() < until;) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  throw Error(`${url} does not answer.\n${readFileSync(log, "utf8").slice(-2000)}`);
}

/** Starts the real service with everything around it. Returns how to stop it. */
export default async function start(): Promise<() => Promise<void>> {
  if (!existsSync(join(backend, "manage.py")))
    throw Error(`There is no service in ${backend}. Set SERVICE_DIR to its folder.`);
  const folder = mkdtempSync(join(tmpdir(), "solvro-feedback-service-"));
  const children: ChildProcess[] = [];
  const command = await python();
  const [site, main, broken, full, hub] = await Promise.all(
    Array.from({ length: 5 }, () => freePort()),
  );
  const github = await startGitHub(hub!);
  const stop = async () => {
    github.close();
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((done) => {
            if (child.exitCode !== null || child.signalCode) return done();
            child.once("exit", () => done());
            child.kill();
          }),
      ),
    );
    rmSync(folder, { recursive: true, force: true });
  };
  const inBackground = (name: string, program: string, args: string[], options: object) => {
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
    const log = createWriteStream(join(folder, `${name}.log`));
    child.stdout?.pipe(log);
    child.stderr?.pipe(log);
    children.push(child);
  };

  try {
    const url = (port: number | undefined) => `http://127.0.0.1:${port}`;
    const password = randomBytes(12).toString("hex");
    // Everything that could lead outside is set here, so a developer's own .env has no say.
    const environment = {
      ...process.env,
      DEBUG: "True",
      SECRET_KEY: randomBytes(32).toString("hex"),
      ALLOWED_HOSTS: "127.0.0.1",
      DB_ENGINE: "django.db.backends.sqlite3",
      DB_NAME: join(folder, "db.sqlite3"),
      PRIVATE_MEDIA_ROOT: join(folder, "media"),
      PUBLIC_BASE_URL: url(main),
      NUM_PROXIES: "1",
      CACHE_BACKEND: "locmem",
      GITHUB_API_URL: url(hub),
      GITHUB_TOKEN: "test",
      GITHUB_APP_ID: "",
      GITHUB_APP_PRIVATE_KEY: "",
      GITHUB_WEBHOOK_SECRET: "",
      DISCORD_BOT_TOKEN: "",
      DISCORD_PUBLIC_KEY: "",
      DISCORD_API_URL: url(hub),
      SOLVRO_AUTH_CLIENT_ID: "",
      SOLVRO_AUTH_CLIENT_SECRET: "",
      WORKER_HEARTBEAT: "",
      PYTHONUNBUFFERED: "1",
      TEST_SITE: `http://localhost:${site}`,
      TEST_PASSWORD: password,
    };
    const manage = (...args: string[]) => ["manage.py", ...args];
    const prepare = async () => {
      const options = { cwd: backend, env: environment };
      await run(command, manage("migrate", "--noinput"), options);
      const { stdout } = await run(
        command,
        manage("shell", "-c", readFileSync(join(here, "setup.py"), "utf8")),
        options,
      );
      return /^APPS=(.*)$/m.exec(stdout)![1]!;
    };
    const buildSite = () =>
      run("pnpm", ["exec", "vite", "build", "--outDir", join(folder, "site"), "--emptyOutDir"], {
        cwd: playground,
        maxBuffer: 1 << 26,
      });
    const [apps] = await Promise.all([prepare(), buildSite()]);

    const serve = (name: string, port: number | undefined, changes: object = {}) =>
      inBackground(name, command, manage("runserver", "--noreload", `127.0.0.1:${port}`), {
        cwd: backend,
        env: { ...environment, ...changes },
      });
    serve("main", main);
    // A database without tables: what a restart or a lost database looks like.
    serve("broken", broken, { DB_NAME: join(folder, "empty.sqlite3") });
    // No room for files: an error nobody planned for.
    writeFileSync(join(folder, "not-a-folder"), "");
    serve("full", full, { PRIVATE_MEDIA_ROOT: join(folder, "not-a-folder/media") });
    inBackground("worker", command, manage("work"), { cwd: backend, env: environment });
    inBackground(
      "site",
      process.execPath,
      [
        join(playground, "node_modules/vite/bin/vite.js"),
        "preview",
        "--outDir",
        join(folder, "site"),
        "--port",
        String(site),
        "--strictPort",
      ],
      { cwd: playground },
    );
    await Promise.all([
      answers(`${url(main)}/health/`, join(folder, "main.log")),
      answers(`${url(broken)}/health/`, join(folder, "broken.log")),
      answers(`${url(full)}/health/`, join(folder, "full.log")),
      answers(`http://localhost:${site}`, join(folder, "site.log")),
    ]);
    // Read by the tests, which run in processes of their own.
    process.env.SERVICE_TEST = JSON.stringify({
      site,
      main: url(main),
      broken: url(broken),
      full: url(full),
      github: url(hub),
      database: join(folder, "db.sqlite3"),
      media: join(folder, "media"),
      apps: JSON.parse(apps) as unknown,
      password,
    });
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
