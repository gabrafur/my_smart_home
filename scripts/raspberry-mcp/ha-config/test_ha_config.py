"""The allowed list and the baseline check, without Home Assistant."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('ha_config', Path(__file__).with_name('ha_config.py'))
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)

SCHEMA = [{'name': 'state', 'description': {'suggested_value': 'old'}},
          {'name': 'unit_of_measurement'},
          {'name': 'additional_options', 'type': 'expandable', 'schema': [{'name': 'device_id'}]}]


class Allowed(unittest.TestCase):
    def test_devices_and_other_paths_never_leave_the_program(self):
        with patch.object(h.OPENER, 'open', side_effect=AssertionError('left the program')):
            for method, path in (('POST', '/api/services/button/press'), ('POST', '/api/services/mqtt/publish'),
                                 ('POST', '/api/services/cover/open_cover'), ('POST', '/api/services/lock/unlock'),
                                 ('POST', '/api/services/script/turn_on'), ('POST', '/api/events/any'),
                                 ('POST', '/api/services/lovelace/reload_resources/../../lock/unlock'),
                                 ('POST', '/api/services/lovelace/reload_resources?x=1'), ('POST', '/api/template'),
                                 ('GET', '/api/states/lock.door'), ('GET', '/api/states/sensor.a\n'),
                                 ('GET', '/api/config/config_entries/entry'), ('POST', '/api/states/sensor.a'),
                                 ('POST', '/api/config/config_entries/options/flow/a/../b')):
                with self.assertRaisesRegex(ValueError, 'action_not_allowed'):
                    h.call(method, path, {}, 'token')


    def test_reload_has_no_arguments_and_requires_approved_phase(self):
        for phase in ("apply", "rollback", "precheck", "check", "other"):
            group = f"0::/system.slice/raspberry-admin-approval-0123456789ab-{phase}.service"
            with patch.object(Path, "read_text", return_value=group), patch.object(h, "call") as call, \
                    patch.object(h, "session", return_value="t") as session:
                if phase in ("apply", "rollback"):
                    self.assertEqual(h.reload_templates(), "reloaded")
                    call.assert_called_once_with("POST", "/api/services/homeassistant/reload_custom_templates", {}, "t")
                else:
                    with self.assertRaisesRegex(ValueError, "admin_plan_required"):
                        h.reload_templates()
                    session.assert_not_called()
                    call.assert_not_called()


class Template(unittest.TestCase):
    def run_change(self, before, stored='old', final='create_entry'):
        calls, state = [], {'value': stored}

        def call(method, path, body=None, token=None, form=False):
            calls.append((method, path))
            if path.endswith('domain=template'):
                return [{'title': 'Helper', 'entry_id': 'e', 'state': 'loaded', 'supports_options': True}]
            if path == h.FLOW:
                schema = json.loads(json.dumps(SCHEMA))
                schema[0]['description']['suggested_value'] = state['value']
                return {'type': 'form', 'step_id': 'sensor', 'flow_id': 'f', 'data_schema': schema}
            if method == 'POST':
                self.assertEqual(body, {'state': 'new', 'additional_options': {}})
                if final == 'create_entry':
                    state['value'] = body['state']
                return {'type': final}
        with tempfile.TemporaryDirectory() as folder, patch.object(h, 'call', call), \
                patch.object(h, 'session', lambda: 't'):
            source = Path(folder) / 'model'
            source.write_text('new\n')
            try:
                return h.set_template('Helper', before, str(source)), calls, state['value']
            except ValueError as error:
                return str(error), calls, state['value']

    def test_changes_only_the_reviewed_model(self):
        result, _, value = self.run_change(h.sha('old'))
        self.assertEqual((result, value), (h.sha('new'), 'new'))

    def test_another_baseline_is_left_alone_and_the_form_is_closed(self):
        result, calls, value = self.run_change(h.sha('other'))
        self.assertEqual((result, value, calls[-1][0]), ('baseline_changed', 'old', 'DELETE'))

    def test_a_refused_model_is_reported(self):
        result, calls, value = self.run_change(h.sha('old'), final='form')
        self.assertEqual((result, value, calls[-1][0]), ('model_refused', 'old', 'DELETE'))




class SecurityViews(unittest.TestCase):
    def test_only_the_reviewed_route_and_plan_stage_can_request_a_session(self):
        with patch.object(h, 'session', side_effect=AssertionError('unexpected session')), \
             patch.object(h.Path, 'read_text', return_value='0::/system.slice/raspberry-admin-approval-abcdef123456-check.service'):
            for stage, route in [('apply', 'painel-seguranca'), ('apply', 'seguranca-en'),
                                 ('check', 'another-dashboard'), ('delete', 'seguranca-en')]:
                with self.assertRaises(ValueError):
                    h.security_views(stage, route, 'a'*64, 'b'*64)

    def test_other_content_is_refused_before_authentication(self):
        with patch.object(h, 'session', side_effect=AssertionError('unexpected session')), \
             patch.object(h.Path, 'read_text', return_value='0::/system.slice/raspberry-admin-approval-abcdef123456-apply.service'), \
             patch.object(h.sys, 'stdin') as source:
            source.buffer.read.return_value = b'[]'
            with self.assertRaisesRegex(ValueError, 'views_refused'):
                h.security_views('apply', 'painel-seguranca', 'a'*64, 'b'*64)


class FrontPage(unittest.TestCase):
    CARD = '/local/house-usage-cards.js?v=0123456789ab'

    def ask(self, mode='apply', card=CARD, phase=None, code=0):
        group = f'0::/system.slice/raspberry-admin-approval-0123456789ab-{phase or mode}.service'
        with patch.object(h.Path, 'read_text', return_value=group), patch.object(h, 'session', return_value='segredo'), \
                patch.object(h.subprocess, 'run') as run:
            run.return_value.returncode = code
            return h.front_page(mode, card), run

    def test_only_the_fixed_page_in_the_matching_stage(self):
        for mode in ('precheck', 'apply', 'check', 'rollback'):
            answer, run = self.ask(mode)
            self.assertEqual(answer, 'verified')
            sent = json.loads(run.call_args.kwargs['input'])
            self.assertEqual((sent['old'], sent['page'], sent['card']), ('painel-casa', 'house-home-pt', self.CARD))
            self.assertNotIn('segredo', ' '.join(run.call_args.args[0]))
        for wrong in (dict(mode='delete'), dict(phase='check'), dict(card='/local/other.js?v=0123456789ab'),
                      dict(card=self.CARD + '&x'), dict(code=1)):
            with self.subTest(wrong), self.assertRaises(ValueError):
                self.ask(**wrong)


class CameraDashboards(unittest.TestCase):
    GROUP = '0::/system.slice/raspberry-admin-approval-abcdef123456-%s.service'

    def ask(self, mode, route, config, phase=None, expected=None, code=0):
        raw = json.dumps(config).encode()
        with patch.object(h.Path, 'read_text', return_value=self.GROUP % (phase or mode)), \
                patch.object(h.sys, 'stdin') as source, patch.object(h, 'session', return_value='t') as session, \
                patch.object(h.subprocess, 'run') as run:
            source.buffer.read.return_value = raw
            run.return_value.returncode = code
            try:
                return h.camera_dashboard(mode, route, expected or h.hashlib.sha256(raw).hexdigest()), run
            except ValueError:
                if code == 0:
                    session.assert_not_called()
                    run.assert_not_called()
                raise

    def test_only_fixed_routes_in_the_matching_plan_stage(self):
        good = {'title': 'Cameras', 'views': []}
        answer, run = self.ask('apply', 'house-cameras', good)
        self.assertEqual(answer, 'verified')
        sent = json.loads(run.call_args.kwargs['input'])
        self.assertTrue(sent['meta']['require_admin'])
        self.assertNotIn('"t"', ' '.join(run.call_args.args[0]))
        for args in (dict(route='map'), dict(mode='delete'), dict(phase='check'), dict(expected='a' * 64),
                     dict(config=[]), dict(config={'title': 'x', 'views': [], 'strategy': {}}), dict(code=1)):
            with self.subTest(args), self.assertRaises(ValueError):
                self.ask(**{**dict(mode='apply', route='house-cameras', config=good), **args})

    def test_state_reads_sensors_and_only_five_other_ids(self):
        allowed = lambda path: any(m == 'GET' and p.fullmatch(path) for m, p in h.ALLOWED)
        for entity in ('sensor.x', 'climate.ar_condicionado_quarto_principal', 'input_boolean.claude_alertas_iphone', 'button.acionar_portao_de_pedestres',
                       'switch.rele_acionador_portao', 'switch.rele_abertura_portao_pedestre'):
            self.assertTrue(allowed('/api/states/' + entity), entity)
        for entity in ('climate.ar_condicionado_escritorio', 'button.acionar_portao_da_garagem', 'person.resident_primary', 'button.acionar_portao_de_pedestres/x',
                       'switch.rele_acionador_portao_2', 'switch.refletor_portao_carros'):
            self.assertFalse(allowed('/api/states/' + entity), entity)
        self.assertFalse(any(m != 'GET' and p.match('/api/states/') for m, p in h.ALLOWED))

    def test_views_only_show(self):
        for node in ({'type': 'picture-entity', 'entity': 'camera.cftv_01', 'tap_action': {'action': 'more-info'}},
                     {'entity': 'input_boolean.cftv_play', 'tap_action': {'action': 'toggle'}}):
            self.assertTrue(h.only_shows([node]), node)
        for node in ({'tap_action': {'action': 'perform-action', 'perform_action': 'switch.turn_on'}},
                     {'tap_action': {'action': 'call-service'}}, {'service': 'button.press'},
                     {'entity': 'switch.relay'}, {'entities': ['light.room']}, {'entity': 'input_boolean.other'},
                     {'entity': 'camera.cftv_01', 'tap_action': {'action': 'toggle'}}, {'tap_action': {'action': 'toggle'}}):
            self.assertFalse(h.only_shows({'views': [{'cards': [node]}]}), node)

    def test_the_garage_button_only_with_its_question(self):
        gate = {**h.CAMERA_GATE, 'name': 'Car gate', 'text': 'Operate the car gate?'}
        card = {'type': 'custom:camera-still-card', 'entity': 'camera.cftv_01', 'gate': gate}
        self.assertTrue(h.only_shows(card))
        for bad in ({**card, 'type': 'tile'}, {**card, 'gate': {**gate, 'text': ''}}, {**card, 'gate': {**gate, 'button': 'switch.relay'}},
                    {**card, 'gate': {**gate, 'extra': 1}}, {**card, 'gate': None}, {'entity': gate['button']}):
            self.assertFalse(h.only_shows(bad), bad)


if __name__ == '__main__':
    unittest.main()
