import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, it, expect } from "vitest";
function setup(invalid = false) {
  const handlers: Record<string, Function> = {};
  const items = new Map<string, Response>();
  let deleted = false;
  const scope = {
    self: {
      addEventListener: (n: string, fn: Function) => (handlers[n] = fn),
      location: { origin: "https://notes.test" },
      clients: { claim: async () => {} },
      skipWaiting: () => {},
    },
    caches: {
      open: async () => ({
        put: async (k: string, r: Response) => items.set(k, r),
        match: async (k: string) => items.get(k),
      }),
      keys: async () => [],
      delete: async () => {
        deleted = true;
      },
    },
    fetch: async (path: string) =>
      new Response(path === "/" ? "release-A" : path, {
        headers: {
          "Content-Type":
            invalid && path.endsWith(".js")
              ? "text/html"
              : path === "/"
                ? "text/html"
                : "application/javascript",
        },
      }),
    URL,
    Response,
    Error,
  };
  const code = readFileSync("public/sw.js", "utf8")
    .replace("__BUILD_ID__", "test")
    .replace("__ASSETS__", '["/assets/main.js"]');
  vm.runInNewContext(code, scope);
  return { handlers, items, deleted: () => deleted };
}
describe("versioned PWA shell", () => {
  it("preloads the complete bundle and serves the installed HTML during upgrade", async () => {
    const s = setup();
    let install: Promise<void>;
    s.handlers.install({ waitUntil: (p: Promise<void>) => (install = p) });
    await install!;
    expect(s.items.has("/assets/main.js")).toBe(true);
    let response: Promise<Response>;
    s.handlers.fetch({
      request: { url: "https://notes.test/", method: "GET", mode: "navigate" },
      respondWith: (r: Promise<Response>) => (response = r),
    });
    expect(await (await response!).text()).toBe("release-A");
  });
  it("rejects a release whose script is an HTML fallback", async () => {
    const s = setup(true);
    let install: Promise<void>;
    s.handlers.install({ waitUntil: (p: Promise<void>) => (install = p) });
    await expect(install!).rejects.toThrow("Incomplete application release");
    expect(s.deleted()).toBe(true);
  });
  it("never intercepts API data, uploads, or cache recovery", () => {
    const s = setup();
    for (const path of ["/api/me", "/api/assets/id", "/recover.html"]) {
      let intercepted = false;
      s.handlers.fetch({
        request: { url: "https://notes.test" + path, method: "GET" },
        respondWith: () => (intercepted = true),
      });
      expect(intercepted).toBe(false);
    }
  });
});
