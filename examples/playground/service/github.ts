import { createServer, type IncomingMessage, type Server } from "node:http";

/** Pull requests of the stand-in: 12 is open, 14 is closed, 13 breaks GitHub, others are unknown. */
const PULLS: Record<string, "open" | "closed"> = { 12: "open", 14: "closed" };
const OURS = 4242;

interface Text {
  id: number;
  number: number;
  title?: string;
  labels?: string[];
  body: string;
  state: string;
  user: { id: number };
  html_url: string;
}

async function bodyOf(request: IncomingMessage): Promise<Record<string, string>> {
  let text = "";
  for await (const part of request) text += String(part);
  return JSON.parse(text || "{}") as Record<string, string>;
}

/**
 * Just enough of GitHub's API to publish, to find and to remove a text. `GET /texts` tells the
 * test what is there. Nothing here reaches the real GitHub.
 */
export function startGitHub(port: number): Promise<Server> {
  const issues: Text[] = [];
  const comments: Text[] = [];
  let last = 100;
  const server = createServer((request, response) => {
    void (async () => {
      const answer = (status: number, body?: unknown) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(body === undefined ? undefined : JSON.stringify(body));
      };
      const { pathname } = new URL(request.url ?? "/", "http://github.test");
      const { method } = request;
      if (pathname === "/texts") return answer(200, { issues, comments });
      if (pathname === "/user") return answer(200, { id: OURS, login: "solvro-bot" });
      const path = /^\/repos\/Solvro\/example(\/.*)?$/.exec(pathname)?.[1] ?? "";
      if (!pathname.startsWith("/repos/Solvro/example")) return answer(404, {});
      if (!path) return answer(200, { has_issues: true });

      const pull = /^\/pulls\/(\d+)$/.exec(path)?.[1];
      if (pull === "13") return answer(500, {});
      if (pull)
        return PULLS[pull]
          ? answer(200, {
              number: Number(pull),
              title: "Wyniki quizu z podziałem na działy",
              state: PULLS[pull],
              html_url: `https://github.com/Solvro/example/pull/${pull}`,
            })
          : answer(404, {});

      const one = /^\/issues\/(comments\/)?(\d+)$/.exec(path);
      if (one) {
        const list = one[1] ? comments : issues;
        const text = list.find(({ id, number }) => Number(one[2]) === (one[1] ? id : number));
        if (!text) return answer(404, {});
        if (method === "DELETE") {
          list.splice(list.indexOf(text), 1);
          return answer(204);
        }
        if (method === "PATCH") Object.assign(text, await bodyOf(request));
        return answer(200, text);
      }
      const under = /^\/issues\/(\d+)\/comments$/.exec(path)?.[1];
      const list = under ? comments : issues;
      if (method !== "POST")
        return answer(200, under ? list.filter(({ number }) => number === Number(under)) : list);
      const id = ++last;
      const number = under ? Number(under) : id;
      const place = under ? `pull/${under}#issuecomment-${id}` : `issues/${id}`;
      const text: Text = {
        body: "",
        ...(await bodyOf(request)),
        id,
        number,
        state: "open",
        user: { id: OURS },
        html_url: `https://github.com/Solvro/example/${place}`,
      };
      list.push(text);
      return answer(201, text);
    })().catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
