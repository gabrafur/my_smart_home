import fcntl
import json
import os
import unittest
from unittest.mock import patch

import backlog as b

SEED = b"## Synthetic\n- [ ] private sample\n- [x] done\n* [~] partial\n"
READ = dict(host="raspberry", state="all", offset=0, limit=10, expected_sha256="")
WRITE = dict(host="raspberry", operation_id="a" * 32, priority="P2",
             title="Revisar relatório", description="Validar com dados fictícios.",
             expected_sha256=b.digest(SEED))


class BacklogTests(unittest.TestCase):
    def setUp(self):
        self.client = self.enterContext(b.synthetic(SEED))
        self.root = self.client.root

    def content(self, name=b.TARGET):
        return b.read_file(self.root, name)[0]

    def read(self, **args):
        return self.client.call("backlog_read", READ | args)

    def append(self, **args):
        return self.client.call("backlog_append", WRITE | args)

    def test_contract(self):
        self.assertEqual([t["name"] for t in b.TOOLS], ["backlog_read", "backlog_search", "backlog_get", "backlog_append"])
        for t in b.TOOLS:
            self.assertFalse(t["inputSchema"]["additionalProperties"])
            self.assertEqual(t["annotations"]["readOnlyHint"], t["name"] != "backlog_append")
        self.assertIn("error", self.client.call("backlog_delete", READ))

    def test_in_process_mcp_roundtrip(self):
        def invoke(name, arguments):
            params = json.loads(json.dumps(dict(name=name, arguments=arguments)))
            response = self.client.dispatch("tools/call", params)
            result = json.loads(response["content"][0]["text"])
            self.assertEqual(result, response["structuredContent"])
            self.assertEqual(response["isError"], "error" in result)
            return result

        read, search, get, append = self.client.dispatch("tools/list", {})["tools"]
        before = invoke(read["name"], READ)
        receipt = invoke(append["name"], WRITE | dict(expected_sha256=before["sha256"]))
        after = invoke(read["name"], READ)
        self.assertEqual(after["sha256"], receipt["after"])
        self.assertEqual(after["items"][-1]["operation_id"], receipt["operation_id"])
        self.assertIn("error", invoke(append["name"], WRITE | dict(path="other")))

    def test_corrupt_audit(self):
        b.publish(self.root, b.LEDGER, b"[null]", b.read_file(self.root, b.LEDGER))
        self.assertEqual(self.append()["error"], "invalid_journal")
        self.assertEqual(self.content(), SEED)

    def test_lost_backup_refuses_replay(self):
        self.append()
        name = WRITE["operation_id"] + ".bak"
        b.publish(self.root, name, b"corrupt", b.read_file(self.root, name))
        self.assertEqual(self.append()["error"], "backup_invalid")
        self.assertEqual(self.content().count(b"[id:"), 1)

    def test_read(self):
        first = self.read(limit=1)
        self.assertEqual(first["total"], 3)
        self.assertEqual(first["next_offset"], 1)
        self.assertNotIn("private", str(first))
        second = self.read(offset=1, expected_sha256=first["sha256"])
        self.assertEqual([i["state"] for i in second["items"]], ["done", "partial"])
        self.assertIsNone(second["next_offset"])
        self.assertEqual(self.read(state="open")["total"], 1)
        self.assertEqual(self.content(), SEED)

    def test_validation(self):
        for args in [dict(limit=True), dict(limit=31), dict(offset=1), dict(state="wrong"),
                     dict(path="/tmp"), dict(host="other")]:
            self.assertIn("error", self.read(**args))
        for args in [dict(operation_id="../"), dict(priority="P0"), dict(expected_sha256=""),
                     dict(path="other"), dict(title="New\n- [x] injected"), dict(title=" "),
                     dict(description="A" * 401), dict(title="senha abc"), dict(title="a@b.c"),
                     dict(title="https://example.invalid"), dict(description="see [link]")]:
            self.assertIn("error", self.append(**args))
        self.assertEqual(self.content(), SEED)
        self.assertEqual(self.content(b.LEDGER), b"[]")

    def test_append_audit_backup_readback(self):
        receipt = self.append()
        self.assertEqual(receipt["state"], "committed")
        self.assertEqual(receipt["after"], b.digest(self.content()))
        self.assertTrue(self.content().startswith(SEED))
        self.assertEqual(self.content(WRITE["operation_id"] + ".bak"), SEED)
        item = self.read(state="open")["items"][-1]
        self.assertIn(WRITE["title"], item["text"])
        audit = json.loads(self.content(b.LEDGER))
        self.assertEqual([r["action"] for r in audit], ["backlog_append", "backlog_read"])
        self.assertNotIn("Revisar", str(audit))
        self.assertNotIn("private", str(audit))

    def test_replay_after_later_write(self):
        first = self.append()
        second = self.append(title="Outro pedido", operation_id="b"*32, expected_sha256=first["after"])
        replay = self.append()
        self.assertTrue(replay["replay"])
        self.assertEqual(replay["current_sha256"], second["after"])
        self.assertEqual(replay["after"], first["after"])
        self.assertEqual(self.append(title="Changed")["error"], "id_conflict")
        self.assertEqual(self.content().count(b"[id:"), 2)

    def test_stale_revision(self):
        self.append()
        self.assertEqual(self.append(operation_id="c"*32)["error"], "conflict")
        self.assertEqual(self.read(expected_sha256=b.digest(SEED))["error"], "conflict")
        self.assertEqual(self.content().count(b"[id:"), 1)

    def test_lock_contention(self):
        fcntl.flock(self.root, fcntl.LOCK_EX)
        try:
            self.assertEqual(self.append()["error"], "busy")
            self.assertEqual(self.read()["error"], "busy")
        finally:
            fcntl.flock(self.root, fcntl.LOCK_UN)
        self.assertEqual(self.content(), SEED)

    def test_symlink(self):
        os.rename(b.TARGET, "other", src_dir_fd=self.root, dst_dir_fd=self.root)
        os.symlink("other", b.TARGET, dir_fd=self.root)
        self.assertIn("error", self.append())
        self.assertIn("error", self.read())
        self.assertEqual(self.content("other"), SEED)

    def test_hardlink(self):
        os.link(b.TARGET, "other", src_dir_fd=self.root, dst_dir_fd=self.root)
        self.assertEqual(self.append()["error"], "unsafe_file")

    def test_external_change_before_replace(self):
        original = b.publish
        def intervene(root, name, *args):
            if name == b.TARGET:
                original(root, name, b"concurrent", b.read_file(root, name))
            original(root, name, *args)
        with patch.object(b, "publish", intervene):
            self.assertEqual(self.append()["error"], "conflict")
        self.assertEqual(self.content(), b"concurrent")
        self.assertEqual(self.append()["error"], "manual_reconciliation")
        self.assertEqual(self.append(operation_id="c"*32)["error"], "pending_operation")

    def test_lost_ack(self):
        with patch.object(b.Candidate, "_finish", side_effect=OSError("private")):
            self.assertEqual(self.append()["error"], "storage_error_reconcile_same_id")
        self.client = b.Candidate(self.root)
        self.assertEqual(self.append()["state"], "committed")
        self.assertTrue(self.append()["replay"])
        self.assertEqual(self.content().count(b"[id:"), 1)

    def test_backup_collision(self):
        name = WRITE["operation_id"] + ".bak"
        b.publish(self.root, name, b"prior")
        self.assertIn("error", self.append())
        self.assertEqual(self.content(name), b"prior")
        self.assertEqual(self.content(), SEED)

    def test_tampered_body(self):
        self.append()
        b.publish(self.root, b.TARGET, self.content().replace(b"Revisar", b"private"),
                  b.read_file(self.root, b.TARGET))
        result = self.read()
        self.assertTrue(result["items"][-1]["redacted"])
        self.assertNotIn("private", str(result))

    def test_size_and_encoding(self):
        for data in [b"x" * b.MAX_BYTES, b"\xff"]:
            with b.synthetic(data) as client:
                result = client.call("backlog_append", WRITE | dict(expected_sha256=b.digest(data)))
                self.assertIn("error", result)
                self.assertEqual(b.read_file(client.root, b.TARGET)[0], data)

    def test_search_get_after_reopen(self):
        receipt = self.append()
        reopened = b.Candidate(self.root)
        def invoke(name, **args):
            return reopened.dispatch("tools/call", dict(name=name, arguments=args))["structuredContent"]
        result = invoke("backlog_search", **READ, query="FICTICIOS relatorio")
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["sha256"], receipt["after"])
        args = dict(host="raspberry", item_id=result["items"][0]["item_id"],
                    expected_sha256=receipt["after"])
        self.assertEqual(invoke("backlog_get", **args)["item"], result["items"][0])
        self.assertEqual(invoke("backlog_get", **(args | dict(item_id="0"*32)))["error"], "not_found")
        self.assertEqual(invoke("backlog_get", **(args | dict(expected_sha256=b.digest(SEED))))["error"], "conflict")
        self.assertNotIn("ficticios", self.content(b.LEDGER).decode().lower())

    def test_duplicate_title_other_id(self):
        receipt = self.append()
        before = self.content()
        result = self.append(operation_id="b"*32, title="REVISAR  relatorio!",
                             expected_sha256=receipt["after"], priority="P1")
        self.assertEqual(result["error"], "duplicate")
        self.assertEqual(before, self.content())

    def test_legacy_projection(self):
        def search(query):
            return self.client.call("backlog_search", READ | dict(query=query))
        self.assertEqual(search("private")["total"], 0)
        self.client = b.Candidate(self.root, reviewed={b.digest(b"- [ ] private sample"): "Resumo aprovado"})
        self.assertEqual(search("resumo")["total"], 1)
        self.assertNotIn("private", str(self.read()))
        b.publish(self.root, b.TARGET, SEED.replace(b"sample", b"changed"), b.read_file(self.root, b.TARGET))
        self.assertEqual(search("resumo")["total"], 0)

    def test_duplicate_legacy_bold(self):
        data = "- [ ] **Revisar relatório** com dados fictícios".encode()
        with b.synthetic(data) as client:
            result = client.call("backlog_append", WRITE | dict(expected_sha256=b.digest(data)))
            self.assertEqual(result["error"], "duplicate")

    def test_search_validation(self):
        for query in ("", "   ", "token", "test\n", "../", "https", "a"*101):
            self.assertIn("error", self.client.call("backlog_search", READ | dict(query=query)))
        self.assertIn("error", self.client.call("backlog_get", dict(host="raspberry",
                      item_id="a"*32, expected_sha256="", path="other")))

    def test_duplicate_marker(self):
        self.append()
        data = self.content()
        b.publish(self.root, b.TARGET, data + data, b.read_file(self.root, b.TARGET))
        self.assertEqual(self.read()["error"], "id_conflict")

    def test_private_storage_and_mode(self):
        private = self.enterContext(b.synthetic(b""))
        os.chmod(b.TARGET, 0o644, dir_fd=self.root)
        self.assertEqual(self.append()["error"], "unsafe_file")
        bound = b.Candidate(self.root, private=private.root, target_mode=0o644)
        receipt = bound.call("backlog_append", WRITE)
        self.assertEqual(receipt["state"], "committed")
        self.assertTrue(b.read_file(self.root, b.TARGET, mode=0o644)[0].startswith(SEED))
        self.assertEqual(self.content(b.LEDGER), b"[]")
        self.assertEqual(b.read_file(private.root, WRITE["operation_id"]+".bak")[0], SEED)
        os.fchmod(private.root, 0o755)
        with self.assertRaises(b.Refused):
            b.Candidate(self.root, private=private.root)

    def test_broker_gate(self):
        import broker
        policy = dict(enabled=True, peer_uid=20, confirmation="conversation_preview_v1")
        request = dict(name="backlog_append", arguments=WRITE)
        broker.gate(request, policy, 20)
        for changed, peer in [(request,21), (request | dict(arguments=WRITE | dict(path="other")),20)]:
            with self.assertRaises(b.Refused):
                broker.gate(changed, policy, peer)
        with self.assertRaises(b.Refused):
            broker.gate(request, policy | dict(enabled=False), 20)

    def test_conversation_preview(self):
        import broker
        def invoke(now, **kw):
            request = dict(name="backlog_append", arguments=WRITE | kw)
            return broker.handle(self.client,request,b"synthetic",now)["structuredContent"]
        result = invoke(100, confirmation="")
        self.assertEqual(result["state"],"confirmation_required")
        self.assertEqual(result["preview"]["title"],WRITE["title"])
        proof = result["confirmation"]
        for now,change in [(1200,{}),(101,dict(description="Changed")),(101,dict(operation_id="e"*32))]:
            with self.assertRaises(b.Refused):
                invoke(now,confirmation=proof,**change)
        self.assertEqual(self.content(),SEED)
        self.assertEqual(self.content(b.LEDGER),b"[]")
        self.assertEqual(invoke(603,confirmation=proof)["state"],"committed")
        self.assertTrue(invoke(604,confirmation=proof)["replay"])
        self.assertEqual(self.content().count(b"[id:"),1)

    def test_private_tunnel_frames(self):
        import tunnel
        pending = set()
        listing = b.encode(dict(jsonrpc="2.0",id=1,method="tools/list"))
        self.assertEqual(tunnel.frame(listing,False,pending),(False,listing))
        response = b.encode(dict(jsonrpc="2.0",id=1,result=dict(tools=[dict(name="legacy")])))
        listed = json.loads(tunnel.frame(response,True,pending)[1])
        self.assertEqual(listed["result"]["tools"][1:],b.public_tools())
        self.assertEqual(tunnel.frame(response,True,pending),(False,response))
        def invoke(name,args):
            raw = b.encode(dict(jsonrpc="2.0",id=2,method="tools/call",params=dict(name=name,arguments=args)))
            local,reply = tunnel.frame(raw,False,pending,lambda p:self.client.dispatch("tools/call",p))
            self.assertTrue(local)
            return json.loads(reply)["result"]["structuredContent"]
        before = invoke("backlog_read",READ)
        self.assertEqual(before["sha256"],b.digest(SEED))
        receipt = invoke("backlog_append",WRITE)
        self.assertTrue(invoke("backlog_append",WRITE)["replay"])
        item = invoke("backlog_search",READ | dict(query="relatorio"))["items"][0]
        self.assertEqual(invoke("backlog_get",dict(host="raspberry",expected_sha256=receipt["after"],
                                                   item_id=item["item_id"]))["item"],item)
        self.assertEqual(self.content().count(b"[id:"),1)
        self.assertTrue(self.content().startswith(SEED))

    def test_local_writer_uses_same_lock_and_revision(self):
        import edit_local
        fcntl.flock(self.root, fcntl.LOCK_EX)
        try:
            with self.assertRaises(BlockingIOError):
                edit_local.save(self.root,b.digest(SEED),SEED+b"more",0o600)
        finally:
            fcntl.flock(self.root, fcntl.LOCK_UN)
        changed = SEED + b"more"
        self.assertEqual(edit_local.save(self.root,b.digest(SEED),changed,0o600),b.digest(changed))
        self.assertEqual(self.append()["error"],"conflict")
        with self.assertRaises(b.Refused):
            edit_local.save(self.root,b.digest(SEED),SEED,0o600)
        self.assertEqual(self.content(),changed)

    def test_read_rotation_chain(self):
        with patch.object(b,"READ_BATCH",2):
            for _ in range(5):
                self.assertEqual(self.read()["total"],3)
        tip, last = json.loads(self.content(b.LEDGER))
        self.assertEqual(tip["count"],4)
        self.assertEqual(last["action"],"backlog_read")
        sha = tip["sha256"]
        for _ in range(2):
            raw = b.unpack(self.content("reads-"+sha+".json.gz"),b.MAX_BYTES)
            self.assertEqual(b.digest(raw),sha)
            data = json.loads(raw)
            self.assertEqual(len(data["reads"]),2)
            sha = data["previous"]
        self.assertIsNone(sha)

    def test_backup_rotation_preserves_replay(self):
        with patch.object(b,"HOT_BACKUPS",2):
            first = self.append()
            second = self.append(operation_id="b"*32,title="Other",expected_sha256=first["after"])
            third = self.append(operation_id="c"*32,title="Third",expected_sha256=second["after"])
            self.assertEqual(third["state"],"committed")
            self.assertEqual(self.append()["replay"],True)
            self.assertEqual(b.unpack(self.content("a"*32+".bak.gz"),b.MAX_BYTES),SEED)
            self.assertEqual(len([f for f in os.listdir(self.root) if f.endswith(".bak")]),2)

    def test_archive_collision_keeps_backup_and_document(self):
        with patch.object(b,"HOT_BACKUPS",2):
            first = self.append()
            second = self.append(operation_id="b"*32,title="Other",expected_sha256=first["after"])
            b.publish(self.root,"a"*32+".bak.gz",b.gzip.compress(b"wrong"))
            self.assertEqual(self.append(operation_id="c"*32,title="Third",
                                         expected_sha256=second["after"])["error"],"archive_invalid")
            self.assertEqual(self.content("a"*32+".bak"),SEED)
            self.assertEqual(b.digest(self.content()),second["after"])

    def test_topic_only_reindex(self):
        data = b"- [x] Zigbee backup personal-detail\n"
        with b.synthetic(data) as c:
            def search(q):
                return c.call("backlog_search",READ | dict(query=q,state="done"))
            result = search("Zigbee backup")
            self.assertEqual(result["items"][0]["projection"],"topics_only")
            self.assertNotIn("personal",str(result))
            self.assertEqual(search("personal")["total"],0)
            b.publish(c.root,b.TARGET,b"- [x] MQTT backup private\n",b.read_file(c.root,b.TARGET))
            self.assertEqual(search("zigbee")["total"],0)
            self.assertEqual(search("mqtt")["total"],1)

    def test_local_save_cli_flush_and_stale_revision(self):
        import pathlib
        import subprocess
        import sys
        import tempfile
        script = pathlib.Path(__file__).resolve().with_name("edit_local.py")
        with tempfile.TemporaryDirectory() as directory:
            target = pathlib.Path(directory) / b.TARGET
            target.write_bytes(SEED)
            target.chmod(0o644)
            args = [sys.executable, "-B", str(script), b.digest(SEED)]
            new = SEED + b"updated\n"
            result = subprocess.run(args, cwd=directory, input=new, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.decode().strip(), b.digest(new))
            stale = subprocess.run(args, cwd=directory, input=SEED, capture_output=True, timeout=5)
            self.assertNotEqual(stale.returncode, 0)
            self.assertEqual(stale.stderr.strip(), b"conflict")
            self.assertEqual(target.read_bytes(), new)
