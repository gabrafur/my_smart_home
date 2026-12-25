// affected-by: scripts/flow_precheck.py scripts/codex_batch.py nodered/tools/validate-flows.mjs nodered/tools/validate-flow-layout.mjs nodered/tools/flow-layout-validator.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("projection checks reject bad inputs and reuse only exact static successes", () => {
  const result = spawnSync("python3", ["-B", "-c", `
import os, tempfile, unittest
from pathlib import Path
import flow_precheck as f

class Test(unittest.TestCase):
    def test_bounds(self):
        a = [{"id":"a","d":True}]
        b = [{"id":"a","d":1}]
        self.assertEqual(f.delta(a,b), {"a"})
        with self.assertRaises(ValueError):
            f.delta(a, [])
        with self.assertRaises(ValueError):
            f.delta(a, a + [{"id":str(i)} for i in range(129)])
        with tempfile.TemporaryDirectory() as root:
            file = Path(root)/"x"
            file.write_bytes(f.raw(a+a))
            with self.assertRaises(ValueError):
                f.read_graph(file)
    def test_recovery(self):
        base = [{"id":"a","type":"function","func":"old"}]
        first = [{"id":"a","type":"function","func":"new"},{"id":"b","type":"inject","z":"tab"}]
        inverse = base + [dict(first[1],d=True)]
        native, summary = f.recovery(base,first,inverse)
        self.assertEqual(native, inverse)
        self.assertTrue(summary["native_rollback_match"])
        for wrong in [base+first[1:], [first[0],inverse[1]]]:
            _, summary = f.recovery(base,first,wrong)
            self.assertFalse(summary["native_rollback_match"])
            self.assertEqual(summary["residual_nodes"],1)
        del first[1]["z"]
        with self.assertRaisesRegex(ValueError,"quarantine_unavailable"):
            f.recovery(base,first,inverse)
    def test_cache(self):
        with tempfile.TemporaryDirectory() as root:
            os.environ["HOME"] = root
            node = f.runtime()
            inputs = {key:(f.ROOT/"nodered"/key).read_bytes() for key in f.INPUTS}
            graph = f.raw([{"id":"a","type":"tab","label":"demo"}])
            def run(context=1, data=graph, reuse=True):
                return f.validate(data,inputs,node,context,reuse)
            self.assertEqual(run(), "checked")
            self.assertEqual(run(), "reused")
            self.assertEqual(run(reuse=False), "checked")
            self.assertEqual(run(2), "checked")
            self.assertEqual(run(data=graph+b" "), "checked")
            inputs["package-lock.json"] += b" "
            self.assertEqual(run(), "checked")
            inputs["tools/validate-flows.mjs"] = b"process.exit(1);"
            for _ in range(2):
                self.assertEqual(run(), "failed:validate-flows.mjs")
unittest.main()
`], {cwd: fileURLToPath(new URL(".", import.meta.url)), encoding:"utf8", timeout:30000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
