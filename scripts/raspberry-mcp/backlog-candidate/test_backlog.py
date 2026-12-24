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
        self.assertEqual([t["name"] for t in b.TOOLS], ["backlog_read", "backlog_search", "backlog_get", "backlog_history", "backlog_update", "backlog_append"])
        for t in b.TOOLS:
            self.assertFalse(t["inputSchema"]["additionalProperties"])
            self.assertEqual(t["annotations"]["readOnlyHint"], t["name"] not in b.WRITES)
        self.assertIn("error", self.client.call("backlog_delete", READ))

    def test_in_process_mcp_roundtrip(self):
        def invoke(name, arguments):
            params = json.loads(json.dumps(dict(name=name, arguments=arguments)))
            response = self.client.dispatch("tools/call", params)
            result = json.loads(response["content"][0]["text"])
            self.assertEqual(result, response["structuredContent"])
            self.assertEqual(response["isError"], "error" in result)
            return result

        read, search, get, history, update, append = self.client.dispatch("tools/list", {})["tools"]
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

    def update(self, key, field, value, op, **overrides):
        return dict(host="raspberry", operation_id=op * 32, item_id=key, field=field,
                    value=value, reason="Reviewed evidence.",
                    expected_sha256=b.digest(self.content())) | overrides

    def test_update_confirmation_and_history(self):
        import broker
        self.append()
        args = self.update(WRITE["operation_id"], "state", "partial", "b")
        def invoke(now, **kw):
            request = dict(name="backlog_update", arguments=args | kw)
            return broker.handle(self.client, request, b"test", now)["structuredContent"]
        before = self.content()
        preview = invoke(10)
        self.assertEqual(preview["preview"]["before"]["state"], "open")
        self.assertEqual(preview["preview"]["after"]["state"], "partial")
        proof = preview["confirmation"]
        for now, change in [(1200, {}), (11, dict(value="done")), (11, dict(reason="Different"))]:
            with self.assertRaises(b.Refused):
                invoke(now, confirmation=proof, **change)
        self.assertEqual(self.content(), before)
        receipt = invoke(11, confirmation=proof)
        self.assertEqual(receipt["state"], "committed")
        self.assertEqual(self.content("b"*32 + ".bak"), before)
        self.assertTrue(invoke(12, confirmation=proof)["replay"])
        self.assertEqual(self.read()["items"][-1]["state"], "partial")
        query = dict(host="raspberry", item_id=args["item_id"], expected_sha256=receipt["after"])
        result = self.client.call("backlog_history", dict(query, offset=1, limit=1))
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["items"][0]["change"], preview["preview"])
        self.assertEqual(self.client.call("backlog_update", args | dict(operation_id="c"*32)),
                         {"error":"conflict"})

    def test_reviewed_legacy_and_redaction(self):
        key = self.read()["items"][0]["item_id"]
        args = self.update(key, "title", "New title", "b")
        call = lambda a: self.client.call("backlog_update", a)
        self.assertEqual(call(args)["error"], "review_required")
        self.client.reviewed[b.digest(SEED.splitlines()[1])] = "Reviewed"
        self.assertEqual(call(args | dict(value="secret"))["error"], "unsafe_text")
        receipt = call(args)
        self.assertNotIn(b"private sample", b.encode(receipt))
        self.assertIn(b"private sample", self.content())
        self.assertEqual(self.read()["items"][0]["item_id"], key)
        self.assertEqual(self.read()["items"][0]["title"], "New title")
        b.publish(self.root, b.TARGET, self.content().replace(b"private", b"changed"),
                  b.read_file(self.root, b.TARGET))
        self.assertTrue(self.read()["items"][0]["redacted"])

    def test_relations_reopen_and_cycles(self):
        self.append()
        self.append(operation_id="b"*32, title="Child", expected_sha256=b.digest(self.content()))
        def write(source, field, value, op):
            return self.client.call("backlog_update", self.update(source*32, field, value, op))
        self.assertEqual(write("b", "parent", "a"*32, "c")["state"], "committed")
        self.assertEqual(write("a", "parent", "b"*32, "d")["error"], "invalid_relation")
        self.assertEqual(write("b", "duplicate_of", "a"*32, "e")["state"], "committed")
        self.assertEqual(self.read()["items"][-1]["state"], "done")
        change = write("b", "state", "open", "f")["change"]
        self.assertNotIn("duplicate_of", change["after"])
        self.assertEqual(self.read()["total"], 5)

    def test_offline_staging_and_restore(self):
        import stage_queue
        import tempfile
        from contextlib import ExitStack
        with ExitStack() as stack:
            def directory():
                fd = os.open(stack.enter_context(tempfile.TemporaryDirectory()), os.O_DIRECTORY)
                stack.callback(os.close, fd)
                return fd
            src, dst, restore = directory(), directory(), directory()
            b.publish(src, b.TARGET, SEED, mode=0o644)
            info = os.fstat(src)
            policy = dict(identity=[info.st_dev, info.st_ino], summaries_hash=b.digest(b"{}"))
            def stage(expected):
                return stage_queue.stage(src, dst, self.root, policy, b"{}", expected)
            with self.assertRaisesRegex(b.Refused, "conflict"):
                stage("0"*64)
            publish = b.publish
            def interrupt(fd, *args, **kwargs):
                if fd == dst:
                    raise InterruptedError()
                publish(fd, *args, **kwargs)
            with patch.object(b, "publish", side_effect=interrupt):
                with self.assertRaises(InterruptedError):
                    stage(b.digest(SEED))
            name = "migration-" + b.digest(SEED) + ".bak"
            saved = b.read_file(self.root, name)
            self.assertEqual(os.listdir(dst), [])
            result = stage(b.digest(SEED))
            self.assertEqual(b.read_file(self.root, name), saved)
            self.assertEqual(result["states"], dict(open=1, partial=1, done=1))
            self.assertEqual(result["before"], result["after"])
            backup = self.content("migration-" + result["before"] + ".bak")
            b.publish(restore, b.TARGET, backup, mode=0o644)
            for fd in (src, dst, restore):
                self.assertEqual(b.read_file(fd, b.TARGET, mode=0o644)[0], SEED)
            with self.assertRaisesRegex(b.Refused, "destination"):
                stage(b.digest(SEED))

    def test_update_policy_and_summary_change(self):
        import broker
        self.append()
        args = self.update("a"*32, "priority", "P1", "b")
        req = dict(name="backlog_update", arguments=args)
        policy = dict(enabled=True, peer_uid=20, confirmation="conversation_preview_v1")
        with self.assertRaisesRegex(b.Refused, "policy_refused"):
            broker.gate(req, policy, 20)
        broker.gate(req, policy | dict(structured_updates=True), 20)
        preview = broker.handle(self.client, req, b"test", 100)["structuredContent"]
        args["confirmation"] = preview["confirmation"]
        self.client.reviewed["0"*64] = "New projection"
        with self.assertRaisesRegex(b.Refused, "preview_expired_or_changed"):
            broker.handle(self.client, req, b"test", 101)

    def test_structured_fields_and_receipt_recovery(self):
        import broker
        self.append()
        key = WRITE["operation_id"]
        values = dict(priority="P1", title="Changed", description="New description",
                      evidence="Validated", dependencies="Review", acceptance="Verified",
                      next_action="Observe", blockers="Waiting", resume="Ready")
        for n, (field, value) in enumerate(values.items(), 1):
            args = self.update(key, field, value, str(n))
            request = dict(name="backlog_update", arguments=args | dict(confirmation="0"*64))
            with self.assertRaisesRegex(b.Refused, "preview_expired_or_changed"):
                broker.handle(self.client, request, b"test", 100)
            result = self.client.call("backlog_update", args)
            self.assertEqual(result["state"], "committed")
            self.assertEqual(self.client.call("backlog_update", args)["replay"], True)
        item = self.client.call("backlog_get", dict(host="raspberry", item_id=key,
                                expected_sha256=b.digest(self.content())))["item"]
        self.assertEqual(item["fields"], values | dict(state="open"))
        self.assertEqual(self.client.call("backlog_search", READ | dict(query="Observe"))["total"], 1)
        self.assertEqual(self.content().count(b"[current]"), 1)

    def test_priority_filter_and_totals(self):
        self.append()
        self.append(operation_id="b"*32, title="Outra tarefa", priority="P4",
                    expected_sha256=b.digest(self.content()))
        page = self.read(state="open", limit=1)
        self.assertEqual(page["by_priority"], dict(P1=0, P2=1, P3=0, P4=1, unknown=1))
        self.assertEqual(page["by_state"], dict(open=3, partial=0, done=0))
        found = self.read(priority="P4")
        self.assertEqual([i["item_id"] for i in found["items"]], ["b"*32])
        self.assertEqual(found["total"], 1)
        # Items without approved metadata are counted, never guessed.
        self.assertTrue(all(i["redacted"] for i in self.read(priority="unknown")["items"]))
        self.assertEqual(self.client.call("backlog_search", READ | dict(query="tarefa", priority="P2"))["total"], 0)
        self.assertIn("error", self.read(priority="P5"))

    def test_priority_survives_a_title_edit(self):
        self.append()
        key = WRITE["operation_id"]
        self.client.call("backlog_update", self.update(key, "title", "P1 novo nome", "b"))
        item = self.read()["items"][-1]
        self.assertEqual(item["priority"], "P2")
        history = self.client.call("backlog_history", dict(host="raspberry", item_id=key, offset=0, limit=2,
                                                           expected_sha256=b.digest(self.content())))
        self.assertEqual(history["current_priority"], "P2")
        self.assertEqual(history["items"][1]["change"]["changed_fields"], ["title"])

    def test_pages_stay_inside_the_transport(self):
        for n in range(4):
            self.append(operation_id=str(n)*32, title="Item " + "abcd"[n], description="Texto longo. " * 30 + "Fim",
                        expected_sha256=b.digest(self.content()))
        seen, start = [], 0
        with patch.object(b, "PAGE_BUDGET", 2500):
            while start is not None:
                page = self.read(offset=start, expected_sha256=b.digest(self.content()))
                self.assertEqual(page["total"], 7)
                seen += [i["item_id"] for i in page["items"]]
                start = page["next_offset"]
        self.assertEqual(len(seen), 7)
        self.assertEqual(len(set(seen)), 7)

    def test_descriptors_match_the_engine(self):
        with open(os.path.join(os.path.dirname(b.__file__), "descriptors.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), b.public_tools())

    def test_snapshot_missing_acl_export_fails_closed(self):
        self.snapshot_roundtrip(missing_acl=True)

    def test_snapshot_roundtrip(self):
        self.snapshot_roundtrip(missing_acl=False)

    def snapshot_roundtrip(self, missing_acl):
        import snapshot
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            queue = root / "queue"
            queue.mkdir()
            doc = queue / b.TARGET
            doc.write_bytes(SEED)
            private = root / "private"
            private.mkdir()
            (private / "audit.json").write_text("[]")
            output = root / "snapshot"
            output.mkdir()
            with self.assertRaises(ValueError):
                snapshot.capture([doc, private], output, doc, "0"*64)
            # Keep tar, extraction, byte comparison, checksums and fsync real.
            # Minimal build images may lack the OS ACL utility installed on the host.
            command = snapshot.command
            acl_tool = Path("/usr/bin/getfacl")
            acl_sample = b"user::rw-\ngroup::---\nother::---\n"

            def run(*args, **kwargs):
                if args[0] == str(acl_tool):
                    self.assertEqual(args[1:], ("--absolute-names", str(queue), str(doc)))
                    if missing_acl:
                        raise FileNotFoundError(str(acl_tool))
                    if not acl_tool.exists():
                        return acl_sample
                return command(*args, **kwargs)

            with patch.object(snapshot, "command", side_effect=run):
                if missing_acl:
                    with self.assertRaises(FileNotFoundError):
                        snapshot.capture([doc, private], output, doc, b.digest(SEED))
                    self.assertFalse((output / "SHA256SUMS").exists())
                    return
                result = snapshot.capture([doc, private], output, doc, b.digest(SEED))
            expected_acl = command(str(acl_tool), "--absolute-names", str(queue), str(doc)) if acl_tool.exists() else acl_sample
            self.assertEqual((output / "queue.acl").read_bytes(), expected_acl)
            self.assertEqual(result["files"], 2)
            self.assertTrue(result["restore_verified"])
            self.assertEqual(result["archive_sha256"], b.digest((output / "recovery.tar").read_bytes()))
            self.assertIn("queue.acl", (output / "SHA256SUMS").read_text())
            (private / "link").symlink_to(doc)
            with self.assertRaises(ValueError):
                snapshot.inventory([private])

    def test_migration_never_overwrites_a_conflicting_backup(self):
        import stage_queue
        import tempfile
        from contextlib import ExitStack
        with ExitStack() as stack:
            def queue():
                fd = os.open(stack.enter_context(tempfile.TemporaryDirectory()), os.O_DIRECTORY)
                stack.callback(os.close, fd)
                return fd
            src, dst = queue(), queue()
            b.publish(src, b.TARGET, SEED, mode=0o644)
            info = os.fstat(src)
            policy = dict(identity=[info.st_dev, info.st_ino], summaries_hash=b.digest(b"{}"))
            name = "migration-" + b.digest(SEED) + ".bak"
            b.publish(self.root, name, b"other")
            with self.assertRaisesRegex(b.Refused, "backup_invalid"):
                stage_queue.stage(src, dst, self.root, policy, b"{}", b.digest(SEED))
            self.assertEqual(os.listdir(dst), [])
            self.assertEqual(self.content(name), b"other")
