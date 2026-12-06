// Boot the renderer with native ES module linking, including absolute browser imports.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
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
  for (const file of ["app.js", ...pages.map(name => "app/" + name)]) {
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
