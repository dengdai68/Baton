// Boot the renderer with native ES module linking, including absolute browser imports.
import test from "node:test";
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
