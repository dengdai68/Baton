// Boot the renderer with native ES module linking, including absolute browser imports.
import { createServer } from "node:net";
import { once } from "node:events";
import { provisionWorkspace } from "../server/workspace-config.mjs";
import { rendererStylePaths } from "./helpers/renderer-styles.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readdir, readFile } from "node:fs/promises";
import { startHttpService } from "./fixtures/http-service.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execute = promisify(execFile);
const fixture = fileURLToPath(new URL("./helpers/renderer-boot.mjs", import.meta.url));
for (const [name, flags] of [["loads the empty inbox", []], ["redirects an expired session", ["--expired"]]]) {
  test(`renderer entry ${name}`, async t => {
    const { stdout } = await execute(process.execPath, ["--experimental-vm-modules", fixture, ...flags]);
    t.diagnostic(stdout.trim());
  });
}

test("authenticated renderer requests receive the exact module bytes with JavaScript MIME", async t => {
  const { request } = await startHttpService(t);
  const web = new URL("../web/", import.meta.url);
  const pages = (await readdir(new URL("app/", web))).filter(name => name.endsWith(".mjs")).sort();
  for (const file of ["app.js", "html.mjs", ...pages.map(name => "app/" + name)]) {
    const response = await request("/" + file);
    assert.equal(response.status, 200, file);
    assert.match(response.headers.get("content-type"), /^text\/javascript\b/, file);
    assert.equal(await response.text(), await readFile(new URL(file, web), "utf8"), file);
  }
  const denied = await request("/app/state.mjs", { authenticated: false });
  assert.equal(denied.redirected, true);
  assert.equal(new URL(denied.url).pathname, "/login");
  t.diagnostic(`Authenticated entry and ${pages.length} page modules matched their source files; anonymous request redirected to login`);
});

/** Configure a desktop gateway on an ephemeral loopback port before starting the HTTP child. */
async function prepareGateway({ controlRoot }) {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  await chmod(controlRoot, 0o700);
  provisionWorkspace(controlRoot, { mode: "local", origin, port });
  return origin;
}

test("desktop and remote workspace serve every linked stylesheet in cascade order", async t => {
  const { request, credentials, fixture: origin } = await startHttpService(t, prepareGateway);
  const login = await fetch(origin + "/login", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name: credentials.username, password: credentials.password, device: "Mac" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const remote = path => fetch(origin + path, { headers: { Cookie: cookie } });
  const paths = await rendererStylePaths();
  const web = new URL("../web/", import.meta.url);
  const files = (await readdir(new URL("styles/", web))).filter(name => name.endsWith(".css"));
  assert.deepEqual(paths.toSorted(), files.map(name => "styles/" + name).sort(), "link every stylesheet exactly once");
  for (const get of [request, remote]) {
    const html = await (await get("/tasks")).text();
    assert.deepEqual(await rendererStylePaths(html), paths);
    const cascade = [...paths, "task-lanes.css", "vendor/highlight.css"].map(path => html.indexOf('href="/' + path + '"'));
    cascade.push(html.indexOf('<style id="baton-desktop-style">'));
    assert.ok(cascade.every((at, i) => at >= 0 && (!i || at > cascade[i - 1])));
    for (const file of paths) {
      const response = await get("/" + file);
      assert.equal(response.status, 200, file);
      assert.match(response.headers.get("content-type"), /^text\/css\b/, file);
      assert.equal(await response.text(), await readFile(new URL(file, web), "utf8"), file);
    }
  }
  assert.equal(new URL((await request("/" + paths[0], { authenticated: false })).url).pathname, "/login");
  assert.equal((await fetch(origin + "/" + paths[0])).status, 401);
  t.diagnostic(`Desktop and gateway each served ${paths.length} exact CSS files before lanes, highlighting and inline host styles. Anonymous access denied.`);
});
