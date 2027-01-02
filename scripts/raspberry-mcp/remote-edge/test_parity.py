"""Owner decision, 2026-12-31: Claude Duet has the same diagnostic tools as the ChatGPT Dots (Eva).

Every tool in the captured catalog of the Dots is either released to Duet or refused here with its reason, so
a new one cannot enter on one side only. Read-only evidence: scripts/raspberry-mcp-remote-edge.test.mjs.
"""
import importlib.util
import json
from pathlib import Path
import re
import sys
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
    'private backlog reads and edits are outside household diagnostics': {
        'backlog_read', 'backlog_search', 'backlog_get', 'backlog_history', 'backlog_update', 'backlog_append'},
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
    return set(re.findall(r'^\| `([a-z][a-z0-9_]*)` \| `host`', text, re.M))


def unique_names(names):
    if not isinstance(names, list) or not names or not all(
            isinstance(name, str) and re.fullmatch('[a-z][a-z0-9_]*', name) for name in names):
        raise ValueError('expected a nonempty JSON array of tool names')
    if len(set(names)) != len(names):
        raise ValueError('duplicate tool name')
    return set(names)


def captured_tools():
    # The dated 70-tool table predates these routes. Include changes to the actual backlog descriptors.
    descriptors = json.loads((HERE.parent / 'backlog-candidate' / 'descriptors.json').read_text())
    return catalog('tools.md') | unique_names([item['name'] for item in descriptors]) | {'collector_recovery'}


def compare_observation(names):
    actual, expected = unique_names(names), captured_tools()
    if actual != expected:
        raise ValueError(f'new tools: {sorted(actual - expected)}, missing tools: {sorted(expected - actual)}')


class ParityTests(unittest.TestCase):
    def test_every_tool_of_the_dots_has_a_decision_for_duet(self):
        dots, duet = captured_tools(), e.tools_for('duet')
        refused = set().union(*REFUSED.values())
        self.assertEqual(len(dots), 77)
        self.assertEqual(len(duet), 30)
        self.assertEqual(catalog('tools.md'), catalog('tools.en.md'))
        self.assertEqual(sorted(dots - duet - refused), [], 'release to Duet or refuse with a reason')
        self.assertEqual(sorted(duet - dots), [], 'the Dots do not have it')
        self.assertEqual(refused - dots, set())
        self.assertEqual(duet & refused, set())
        self.assertEqual(sum(map(len, REFUSED.values())), len(refused))

    def test_observed_catalog_must_match_even_when_the_count_is_unchanged(self):
        names = sorted(captured_tools())
        compare_observation(names[::-1])
        for invalid in (names[:-1], names + ['new_tool'], names + names[:1],
                        names[:-1] + ['new_tool'], [], [None], {'tools': names}):
            with self.subTest(size=len(invalid)), self.assertRaises(ValueError):
                compare_observation(invalid)

    def test_the_guides_name_every_released_tool(self):
        for name in ('remote-connector.md', 'remote-connector.en.md'):
            text = (HERE.parents[2] / 'docs' / 'raspberry-mcp' / name).read_text()
            self.assertEqual([t for t in sorted(e.tools_for('duet')) if '`%s`' % t not in text], [], name)


if __name__ == '__main__':
    if sys.argv[1:] == ['--dots-stdin']:
        compare_observation(json.load(sys.stdin))
        sys.argv.pop()
    unittest.main()
