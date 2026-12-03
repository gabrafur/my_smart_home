"""Synthetic runs of the Tailscale root helper: no apt, dpkg, systemctl or tailscale is called."""
import importlib.util
import json
from pathlib import Path
import subprocess
import unittest

spec = importlib.util.spec_from_file_location('tailscale_upgrade', Path(__file__).with_name('tailscale-upgrade-root.py'))
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class Host:
    """Fake package manager and daemon. `after` describes the daemon once the new version is installed."""

    def __init__(self, version='1.104.7', candidate='1.106.3', held=False, backend='Running', serve='{"TCP":{"8766":{}}}',
                 after=None, apt_update=0, install_ok=True):
        self.version, self.candidate, self.held, self.backend, self.serve = version, candidate, held, backend, serve
        self.after = after or {}
        self.apt_update, self.install_ok = apt_update, install_ok
        self.calls = []

    def __call__(self, command, timeout=120):
        self.calls.append(command)
        ok = lambda out='': subprocess.CompletedProcess(command, 0, out, '')
        fail = lambda code=1: subprocess.CompletedProcess(command, code, '', '')
        name = command[0].rsplit('/', 1)[-1]
        if name == 'dpkg-query':
            return ok(self.version)
        if name == 'apt-cache':
            return ok(f'tailscale:\n  Installed: {self.version}\n  Candidate: {self.candidate}\n')
        if name == 'dpkg':
            left, right = command[2], command[4]
            key = lambda v: tuple(int(p) for p in v.split('.'))
            return ok() if key(left) > key(right) else fail()
        if name == 'apt-mark':
            if command[1] == 'showhold':
                return ok('tailscale\n' if self.held else '')
            self.held = True
            return ok()
        if name == 'apt-get' and command[-1] == 'update':
            return subprocess.CompletedProcess(command, self.apt_update, '', '')
        if name == 'apt-get' and 'install' in command:
            if not self.install_ok:
                return fail(100)
            self.version = command[-1].split('=', 1)[1]
            state = self.after if self.version != '1.104.7' else {}
            self.backend = state.get('backend', 'Running')
            self.serve = state.get('serve', '{"TCP":{"8766":{}}}')
            return ok()
        if name == 'systemctl':
            return ok() if self.backend != 'inactive' else fail(3)
        if command[1:] == ['status', '--json']:
            return ok(json.dumps({'BackendState': self.backend, 'Peer': {'private': {'HostName': 'secret-host'}}}))
        if command[1:] == ['serve', 'status', '--json']:
            return ok(self.serve)
        raise AssertionError(command)


def drive(host):
    ticks = iter(range(0, 1000, 10))
    try:
        fields, status = helper.upgrade(host, clock=lambda: next(ticks), sleep=lambda s: None)
    except helper.Stop as stop:
        fields, status = {'tailscale': stop.state, 'reason': stop.reason, 'rollback': 'not_required', **stop.fields}, stop.status
    return helper.line(fields), status


class TailscaleUpgradeTest(unittest.TestCase):
    def test_current_version_holds_the_package_and_changes_nothing(self):
        host = Host(version='1.106.3')
        out, status = drive(host)
        self.assertEqual(status, 0)
        self.assertTrue(out.startswith('tailscale=current from=1.106.3 to=1.106.3 backend=running'))
        self.assertTrue(host.held)
        self.assertFalse(any('install' in c for c in host.calls))
        update = next(c for c in host.calls if c[-1] == 'update')
        self.assertIn('Dir::Etc::sourcelist=sources.list.d/tailscale.list', update)

    def test_newer_candidate_upgrades_and_verifies_backend_version_and_serve(self):
        host = Host()
        out, status = drive(host)
        self.assertEqual((out, status), ('tailscale=updated from=1.104.7 to=1.106.3 backend=running serve=preserved '
                                         'rollback=not_required reason=none', 0))
        install = next(c for c in host.calls if 'install' in c)
        self.assertIn('--only-upgrade', install)
        self.assertEqual(install[-1], 'tailscale=1.106.3')
        self.assertNotIn('secret', out)

    def test_backend_not_running_before_refuses_without_change(self):
        host = Host(backend='NeedsLogin')
        out, status = drive(host)
        self.assertEqual(status, 70)
        self.assertIn('reason=backend_not_running_before', out)
        self.assertFalse(any('install' in c for c in host.calls))

    def test_daemon_down_after_upgrade_rolls_back_and_verifies(self):
        host = Host(after={'backend': 'Stopped'})
        out, status = drive(host)
        self.assertEqual(status, 70)
        self.assertIn('reason=backend_stopped', out)
        self.assertIn('rollback=verified', out)
        self.assertEqual(host.version, '1.104.7')
        self.assertIn('--allow-downgrades', [c for c in host.calls if 'install' in c][-1])

    def test_lost_serve_configuration_rolls_back(self):
        out, status = drive(Host(after={'serve': '{}'}))
        self.assertEqual(status, 70)
        self.assertIn('reason=serve_changed', out)
        self.assertIn('rollback=verified', out)

    def test_failed_install_and_refresh_leave_the_version(self):
        out, status = drive(Host(install_ok=False))
        self.assertEqual((status, 'reason=install_failed' in out), (70, True))
        out, status = drive(Host(apt_update=100))
        self.assertEqual((status, 'reason=apt_update_failed' in out), (70, True))

    def test_unconfirmed_rollback_is_its_own_exit(self):
        host = Host(after={'backend': 'Stopped'})
        original = host.__call__

        def broken(command, timeout=120):
            result = original(command, timeout)
            if 'install' in command and '--allow-downgrades' in command:
                host.backend = 'Stopped'
            return result
        out, status = drive(broken)
        self.assertEqual(status, 71)
        self.assertIn('rollback=unconfirmed', out)


if __name__ == '__main__':
    unittest.main()
