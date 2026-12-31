"""Owner decision, 2026-12-31: Claude Duet has the same diagnostic tools as the ChatGPT Dots (Eva).

Every tool in the captured catalog of the Dots is either released to Duet or refused here with its reason, so
a new one cannot enter on one side only. Read-only evidence: scripts/raspberry-mcp-remote-edge.test.mjs.
"""
import importlib.util
from pathlib import Path
import re
import unittest

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location('edge_parity', HERE / 'edge.py')
e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e)

REFUSED = {
    'acts on the house, the host or a plan': {
        'admin_action_apply', 'admin_action_reconcile', 'admin_action_revoke', 'change_apply', 'change_revert',
        'collector_recovery', 'ha_action_run', 'ha_light_set', 'ha_service_call', 'maintenance_apply',
        'maintenance_prepare', 'nodered_admin_apply', 'nodered_admin_preflight', 'nodered_admin_prepare',
        'nodered_admin_revoke', 'nodered_admin_rollback', 'nodered_admin_validate', 'operation_submit',
        'project_prepare_edit', 'router_action', 'service_prepare_restart'},
    'step of a change, useless without the tools that act': {'change_validate', 'nodered_admin_verify'},
    'reads project files, not the state of the house': {'project_files', 'project_read'},
    'conversations and tasks of the Codex, not a diagnosis of the house': {
        'codex_repair_capabilities', 'codex_repair_reconcile', 'codex_repair_result', 'codex_repair_revoke',
        'codex_repair_status', 'codex_repair_submit', 'codex_task_create', 'codex_task_find_incident',
        'codex_task_list', 'codex_task_reconcile', 'codex_task_revoke', 'codex_task_send', 'codex_task_status',
        'codex_thread_read', 'codex_thread_send', 'codex_thread_status'},
}


def catalog(name):
    text = (HERE.parents[2] / 'docs' / 'raspberry-mcp' / name).read_text()
    return set(re.findall(r'^\| `([a-z_]+)` \| `host`', text, re.M))


class ParityTests(unittest.TestCase):
    def test_every_tool_of_the_dots_has_a_decision_for_duet(self):
        dots, duet = catalog('tools.md'), e.tools_for('duet')
        refused = set().union(*REFUSED.values())
        self.assertGreater(len(dots), 60)
        self.assertEqual(dots, catalog('tools.en.md'))
        self.assertEqual(sorted(dots - duet - refused), [], 'release to Duet or refuse with a reason')
        self.assertEqual(sorted(duet - dots), [], 'the Dots do not have it')
        self.assertEqual(duet & refused, set())
        self.assertEqual(sum(map(len, REFUSED.values())), len(refused))

    def test_the_guides_name_every_released_tool(self):
        for name in ('remote-connector.md', 'remote-connector.en.md'):
            text = (HERE.parents[2] / 'docs' / 'raspberry-mcp' / name).read_text()
            self.assertEqual([t for t in sorted(e.tools_for('duet')) if '`%s`' % t not in text], [], name)


if __name__ == '__main__':
    unittest.main()
