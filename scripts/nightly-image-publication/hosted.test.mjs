import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("image-only hosted publication and enrollment", () => {
  execFileSync("python3", ["-ISB", fileURLToPath(new URL("test_hosted.py", import.meta.url))],
    { timeout: 60000 });
});
