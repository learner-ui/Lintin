import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temporary = mkdtempSync(join(tmpdir(), "pnlab-openapi-types-"));
const output = join(temporary, "openapi.d.ts");
const expected = new URL("../lib/generated/openapi.d.ts", import.meta.url);

try {
  execFileSync(
    process.execPath,
    [
      new URL("../node_modules/openapi-typescript/bin/cli.js", import.meta.url).pathname,
      new URL("../../contracts/openapi.json", import.meta.url).pathname,
      "-o",
      output,
    ],
    { stdio: "inherit" },
  );
  if (readFileSync(output, "utf8") !== readFileSync(expected, "utf8")) {
    console.error("Generated OpenAPI types are stale. Run: npm run api:types");
    process.exitCode = 1;
  } else {
    console.log("Generated OpenAPI types are current.");
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
