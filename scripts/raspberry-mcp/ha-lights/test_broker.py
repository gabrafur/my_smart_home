import json
import os
import tempfile
import unittest

import broker as b

POLICY = b.load_policy(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'policy.json'))


class FakeHA:
    def __init__(self, states, follow=True, fail_call=False, fail_read=False):
        self.states, self.follow, self.fail_call, self.fail_read, self.calls = dict(states), follow, fail_call, fail_read, []

    def state(self, entity):
        if self.fail_read:
            raise OSError('down')
        return {'state': self.states.get(entity, 'missing'), 'last_changed': 't%d' % self.stamp}

    def call(self, domain, service, entity):
        self.calls.append((domain, service, entity))
        if self.fail_call:
            raise TimeoutError()
        if self.follow:
            if domain == 'switch':
                self.states[entity] = 'on' if service == 'turn_on' else 'off'
            else:
                self.stamp += 1

    stamp = 0

    def switch(self, entity, on):
        self.calls.append((entity, on))
        if self.follow:
            self.states[entity] = 'on' if on else 'off'
        if self.fail_call:
            raise TimeoutError()


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


def setreq(target='lampadas_garagem', state='on'):
    return {'name': 'ha_light_set', 'arguments': {'host': 'raspberry', 'target': target, 'state': state}}


class BrokerTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = b.Ledger(self.dir.name)
        self.clock = Clock()

    def run_req(self, req, ha, policy=POLICY):
        return b.handle(req, policy, ha, self.ledger, self.clock, self.clock.sleep)

    def test_turn_on_confirmed_by_readback_and_recorded(self):
        ha = FakeHA({'switch.lampadas_garagem': 'off'})
        r = self.run_req(setreq(), ha)
        self.assertEqual((r['state'], r['observed_state'], r['command_sent']), ('confirmed', 'on', True))
        self.assertEqual(ha.calls, [('switch.lampadas_garagem', True)])
        rows = json.load(open(os.path.join(self.dir.name, 'commands.json')))
        self.assertEqual(rows[0]['outcome'], 'confirmed')

    def test_already_on_sends_nothing(self):
        ha = FakeHA({'switch.lampadas_garagem': 'on'})
        r = self.run_req(setreq(), ha)
        self.assertEqual((r['state'], r['command_sent']), ('confirmed', False))
        self.assertEqual(ha.calls, [])

    def test_state_not_reached_is_unconfirmed_without_retry(self):
        ha = FakeHA({'switch.lampadas_garagem': 'off'}, follow=False)
        r = self.run_req(setreq(), ha)
        self.assertEqual(r['state'], 'unconfirmed')
        self.assertEqual(len(ha.calls), 1)

    def test_lost_response_is_uncertain_but_readback_can_confirm(self):
        ha = FakeHA({'switch.lampadas_garagem': 'off'}, follow=False, fail_call=True)
        self.assertEqual(self.run_req(setreq(), ha)['state'], 'uncertain')
        self.clock.t += 10
        ha2 = FakeHA({'switch.lampadas_garagem': 'off'}, follow=True, fail_call=True)
        self.assertEqual(self.run_req(setreq(), ha2)['state'], 'confirmed')

    def test_unregistered_targets_and_extra_fields_refused(self):
        ha = FakeHA({'switch.rele_acionador_portao': 'off'})
        for req in (setreq(target='rele_acionador_portao'), setreq(state='toggle'),
                    {'name': 'ha_light_set', 'arguments': {'host': 'raspberry', 'target': 'lampadas_garagem', 'state': 'on', 'entity_id': 'switch.rele_acionador_portao'}},
                    {'name': 'other', 'arguments': {'host': 'raspberry'}}):
            self.assertEqual(self.run_req(req, ha)['state'], 'refused')
        self.assertEqual(ha.calls, [])

    def test_unavailable_device_and_disabled_policy_refused(self):
        ha = FakeHA({'switch.lampadas_garagem': 'unavailable'})
        self.assertEqual(self.run_req(setreq(), ha)['reason'], 'device_unavailable')
        off = dict(POLICY, enabled=False)
        self.assertEqual(self.run_req(setreq(), FakeHA({'switch.lampadas_garagem': 'off'}), off)['reason'], 'lighting_control_disabled')
        self.assertEqual(self.run_req(setreq(), FakeHA({}, fail_read=True))['reason'], 'home_assistant_unreachable')

    def test_spacing_and_hourly_limit(self):
        ha = FakeHA({'switch.lampadas_garagem': 'off', 'switch.lampada_varanda': 'off'})
        self.assertEqual(self.run_req(setreq(), ha)['state'], 'confirmed')
        self.assertEqual(self.run_req(setreq('lampada_varanda'), ha)['reason'], 'minimum_spacing')
        for i in range(29):
            self.clock.t += 10
            self.run_req(setreq(state='off' if i % 2 == 0 else 'on'), ha)
        self.clock.t += 10
        self.assertEqual(self.run_req(setreq('lampada_varanda'), ha)['reason'], 'hourly_command_limit')

    def test_read_lists_all_registered_lights(self):
        ha = FakeHA({'switch.lampadas_garagem': 'on'})
        r = self.run_req({'name': 'ha_lights_read', 'arguments': {'host': 'raspberry'}}, ha)
        self.assertEqual(len(r['lights']), 5)
        garage = [x for x in r['lights'] if x['target'] == 'lampadas_garagem'][0]
        self.assertEqual((garage['state'], garage['available']), ('on', True))

    def test_policy_never_registers_the_gate_or_non_light_domains(self):
        ids = [row['entity_id'] for row in POLICY['targets'].values()]
        self.assertNotIn('switch.rele_acionador_portao', ids)
        self.assertTrue(all(i.split('.')[0] in ('switch', 'light') for i in ids))

    def test_policy_file_cannot_register_a_denied_entity(self):
        kinds = {row['domain']: kind for kind, row in b.ACTION_KINDS.items()}
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'policy.json')

            def refusal(section, row):
                with open(path, 'w', encoding='utf-8') as handle:
                    json.dump(dict(POLICY, **{section: {'x': dict(row, label='x')}}), handle)
                with self.assertRaises(b.Refused) as caught:
                    b.load_policy(path)
                return str(caught.exception)

            for entity in sorted(b.DENIED_ENTITIES):
                domain = entity.split('.')[0]
                if domain not in kinds:
                    continue  # No action kind takes this domain, so the policy cannot name it.
                with self.subTest(entity=entity):
                    self.assertEqual(refusal('actions', {'entity_id': entity, 'kind': kinds[domain]}), 'policy_action_denied')
                    if domain == 'switch':
                        self.assertEqual(refusal('targets', {'entity_id': entity}), 'policy_target_denied')


def actreq(target, action):
    return {'name': 'ha_action_run', 'arguments': {'host': 'raspberry', 'target': target, 'action': action}}


class ActionTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = b.Ledger(self.dir.name)
        self.clock = Clock()

    def run_req(self, req, ha, policy=POLICY):
        return b.handle(req, policy, ha, self.ledger, self.clock, self.clock.sleep)

    def test_air_conditioner_switch_only_reports_ha_state(self):
        ha = FakeHA({'switch.ar_condicionado_escritorio_power': 'on'})
        r = self.run_req(actreq('ar_condicionado_escritorio', 'off'), ha)
        self.assertEqual((r['state'], r['observed_state']), ('unconfirmed', 'off'))
        self.assertEqual(r['physical_confirmation'], 'not_confirmed')
        self.assertEqual(ha.calls, [('switch', 'turn_off', 'switch.ar_condicionado_escritorio_power')])
        again = self.run_req(actreq('ar_condicionado_escritorio', 'off'), ha)
        self.assertEqual((again['command_sent'], again['state']), (False, 'unconfirmed'))
        self.assertEqual(again['physical_confirmation'], 'not_confirmed')

    def test_pc_poweroff_runs_only_the_registered_script_once(self):
        ha = FakeHA({'script.pc_desligar': 'off'})
        r = self.run_req(actreq('workstation_primary', 'poweroff'), ha)
        self.assertEqual((r['state'], r['command_sent']), ('confirmed', True))
        self.assertEqual(ha.calls, [('script', 'turn_on', 'script.pc_desligar')])
        self.assertIn('effect_unverified', r)
        self.assertEqual(self.run_req(actreq('workstation_primary', 'poweroff'), ha)['reason'], 'minimum_spacing')

    def test_gate_pulse_is_one_press_with_spacing_and_hourly_limit(self):
        ha = FakeHA({'button.acionar_portao_da_garagem': 'unknown'})
        r = self.run_req(actreq('portao_garagem', 'pulse'), ha)
        self.assertEqual((r['state'], len(ha.calls)), ('confirmed', 1))
        self.assertEqual(ha.calls[0], ('button', 'press', 'button.acionar_portao_da_garagem'))
        self.assertIn('position_unknown', r)
        self.clock.t += 5
        self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), ha)['reason'], 'minimum_spacing')
        for _ in range(5):
            self.clock.t += 25
            self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), ha)['state'], 'confirmed')
        self.clock.t += 25
        self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), ha)['reason'], 'hourly_command_limit')
        self.assertEqual(len(ha.calls), 6)

    def test_gate_press_never_resent_when_unconfirmed_or_lost(self):
        ha = FakeHA({'button.acionar_portao_da_garagem': 'unknown'}, follow=False)
        self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), ha)['state'], 'unconfirmed')
        lost = FakeHA({'button.acionar_portao_da_garagem': 'unknown'}, follow=False, fail_call=True)
        self.clock.t += 40
        self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), lost)['state'], 'uncertain')
        self.assertEqual(len(ha.calls) + len(lost.calls), 2)

    def test_actions_are_closed_to_other_verbs_targets_and_fields(self):
        ha = FakeHA({'button.acionar_portao_da_garagem': 'unknown', 'switch.rele_acionador_portao': 'off'})
        for req in (actreq('portao_garagem', 'open'), actreq('portao_garagem', 'on'), actreq('workstation_primary', 'reboot'),
                    actreq('rele_acionador_portao', 'pulse'), actreq('ar_condicionado_escritorio', 'pulse'),
                    {'name': 'ha_action_run', 'arguments': {'host': 'raspberry', 'target': 'portao_garagem', 'action': 'pulse', 'entity_id': 'x.y'}}):
            self.assertEqual(self.run_req(req, ha)['state'], 'refused')
        self.assertEqual(ha.calls, [])

    def test_disabled_policy_and_unavailable_gate_refuse_without_sending(self):
        ha = FakeHA({'button.acionar_portao_da_garagem': 'unavailable'})
        self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), ha)['reason'], 'device_unavailable')
        off = dict(POLICY, enabled=False)
        self.assertEqual(self.run_req(actreq('portao_garagem', 'pulse'), FakeHA({'button.acionar_portao_da_garagem': 'unknown'}), off)['reason'], 'control_disabled')
        self.assertEqual(ha.calls, [])

    def test_actions_do_not_consume_the_lighting_budget_and_read_lists_three(self):
        ha = FakeHA({'button.acionar_portao_da_garagem': 'unknown', 'switch.lampadas_garagem': 'off'})
        self.run_req(actreq('portao_garagem', 'pulse'), ha)
        self.clock.t += 5
        self.assertEqual(self.run_req(setreq(), ha)['state'], 'confirmed')
        read = self.run_req({'name': 'ha_actions_read', 'arguments': {'host': 'raspberry'}}, FakeHA({'button.acionar_portao_da_garagem': 'unknown', 'script.pc_desligar': 'off', 'switch.ar_condicionado_escritorio_power': 'on'}))
        self.assertEqual([x['target'] for x in read['actions']], ['ar_condicionado_escritorio', 'portao_garagem', 'workstation_primary'])
        self.assertTrue(all(x['available'] for x in read['actions']))


class HouseHA(FakeHA):
    def all_states(self):
        extra = getattr(self, 'attributes', {})
        return [{'entity_id': e, 'state': st, 'attributes': dict({'friendly_name': e.split('.')[1].replace('_', ' ')}, **extra.get(e, {}))} for e, st in self.states.items()]

    def call(self, domain, service, entity, data=None):
        self.calls.append((domain, service, entity, data))
        if self.follow and domain in ('light', 'switch', 'fan', 'media_player'):
            self.states[entity] = 'on' if service == 'turn_on' else 'off'
        if self.follow and domain == 'climate' and service == 'set_hvac_mode':
            self.states[entity] = data['hvac_mode']


def hreq(domain, service, entity, data=None, **extra):
    args = {'host': 'raspberry', 'domain': domain, 'service': service, 'entity_id': entity}
    if data is not None:
        args['data'] = data
    return {'name': 'ha_service_call', 'arguments': dict(args, **extra)}


class HouseTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = b.Ledger(self.dir.name)
        self.clock = Clock()
        self.ha = HouseHA({'media_player.example_living_room_tv': 'idle', 'light.sala': 'off', 'lock.porta': 'locked',
                           'switch.rele_acionador_portao': 'off', 'switch.rele_abertura_portao_pedestre': 'off',
                           'button.acionar_portao_de_pedestres': 'unknown',
                           'script.raspberry_desligar': 'off',
                           'button.zigbee2mqtt_bridge_restart': 'unknown', 'switch.zigbee2mqtt_bridge_permit_join': 'off', 'sensor.temp': '20',
                           'climate.ar_condicionado_quarto_principal': 'cool'})

    def run_req(self, req, policy=POLICY):
        return b.handle(req, policy, self.ha, self.ledger, self.clock, self.clock.sleep)

    def test_bedroom_buttons_cover_every_command_and_never_confirm_ir(self):
        from pathlib import Path
        import re
        config = json.loads(Path(__file__).with_name('bedroom-ac.json').read_text())
        buttons = list(config['components'].values())
        payloads = [str(t) for t in range(17, 31)] + ['light', 'off']
        self.assertCountEqual([x['payload_press'] for x in buttons], payloads)
        dashboard = (Path(__file__).resolve().parents[3] / 'homeassistant/dashboards/casa.yaml').read_text()
        # The panel shows the thermostat; of the buttons, it repeats only the light of the unit.
        self.assertEqual(re.findall(r'home/bedroom/ac/intent\s+payload: "([^"]+)"\s+retain: false', dashboard), ['light'])
        for button in buttons:
            self.assertEqual(button['command_topic'], 'home/bedroom/ac/intent')
            self.assertFalse(button['retain'])
            self.assertEqual(button['qos'], 0)
            self.assertEqual(button['platform'], 'button')
            self.assertEqual(button['default_entity_id'], 'button.' + button['unique_id'])
            self.ha.states[button['default_entity_id']] = 'unknown'
        args = {'host': 'raspberry', 'domain': 'climate', 'search': 'quarto'}
        req = {'name': 'ha_entities_read', 'arguments': args}
        climate = self.run_req(req)
        self.assertEqual(climate['total'], 0)
        self.assertEqual(len(climate['related_controls']['entity_ids']), 16)
        args.update(domain='button', search='ar do quarto')
        rows = self.run_req(req)['entities']
        self.assertEqual(len(rows), 16)
        self.assertFalse(self.ha.calls)
        for row in rows:
            self.assertTrue(row['available'])
            eid = row['entity_id']
            self.assertEqual(row['physical_confirmation'], 'not_confirmed')
            self.assertEqual(self.run_req(hreq('button', 'press', eid, {'temperature': 22}))['state'], 'refused')
            result = self.run_req(hreq('button', 'press', eid))
            self.assertEqual(result['state'], 'unconfirmed')
            self.assertEqual(result['physical_confirmation'], 'not_confirmed')
            self.assertFalse(result['automatic_retry'])
            self.assertEqual(self.ha.calls.pop(), ('button', 'press', eid, {}))
            self.assertFalse(self.ha.calls)

    def test_tv_service_call_with_data_and_readback_for_lights(self):
        r = self.run_req(hreq('media_player', 'volume_set', 'media_player.example_living_room_tv', {'volume_level': 0.2}))
        self.assertEqual((r['state'], r['command_sent']), ('accepted', True))
        self.assertEqual(self.ha.calls[0], ('media_player', 'volume_set', 'media_player.example_living_room_tv', {'volume_level': 0.2}))
        self.clock.t += 2
        self.assertEqual(self.run_req(hreq('light', 'turn_on', 'light.sala'))['state'], 'confirmed')

    def test_tv_power_is_confirmed_by_readback_and_a_silent_tv_is_unconfirmed(self):
        tv = 'media_player.example_living_room_tv'
        self.ha.states[tv] = 'off'
        on = self.run_req(hreq('media_player', 'turn_on', tv))
        self.assertEqual((on['state'], on['observed_state']), ('confirmed', 'on'))
        self.clock.t += 2
        off = self.run_req(hreq('media_player', 'turn_off', tv))
        self.assertEqual((off['state'], off['observed_state']), ('confirmed', 'off'))
        self.ha.follow = False
        self.clock.t += 2
        started = self.clock.t
        silent = self.run_req(hreq('media_player', 'turn_on', tv))
        self.assertEqual((silent['state'], silent['observed_state']), ('unconfirmed', 'off'))
        self.assertGreaterEqual(self.clock.t - started, 20, 'a TV waking over the network gets 20 s')
        self.assertEqual(len(self.ha.calls), 3, 'never resent')

    def test_climate_mode_match_is_not_physical_confirmation(self):
        self.ha.states['climate.escritorio'] = 'off'
        r = self.run_req(hreq('climate', 'set_hvac_mode', 'climate.escritorio', {'hvac_mode': 'cool'}))
        self.assertEqual((r['state'], r['observed_state']), ('unconfirmed', 'cool'))
        self.assertTrue(r['requested_mode_matches'])
        self.assertEqual(r['physical_confirmation'], 'not_confirmed')

    def test_setpoint_readback_with_no_physical_receipt(self):
        # Exercise the real state projection and service wrapper without a network connection.
        entity = 'climate.example'
        for prior, after, offset, expected in (
            (24, 22.5, 1, 'changed_to_requested_in_ha'),
            (22.5, 22.5, 1, 'matches_without_change_proof'),
            (None, 22.5, 1, 'matches_without_change_proof'),
            (24, 22.5, 0, 'matches_without_change_proof'),
            (24, 22.5, 60, 'matches_without_change_proof'),
            (24, 22.5, None, 'matches_without_change_proof'),
            (24, 22, 1, 'reported_different'),
            (24, None, 1, 'unknown'),
            (24, '22.5', 1, 'unknown'),
            (24, True, 1, 'unknown'),
        ):
            with self.subTest(prior=prior, after=after, offset=offset):
                self.clock.t += 60
                start = self.clock()
                calls = []

                def request(method, path, body=None):
                    if method == 'POST':
                        calls.append(body)
                        return []
                    changed = self.clock() >= start + 1
                    updated = offset if changed else -10
                    return {'state': 'cool', 'last_updated': b.iso(start + updated) if updated is not None else None,
                            'last_reported': b.iso(self.clock()),
                            'attributes': {'temperature': after if changed else prior, 'current_temperature': 29}}

                self.ha = b.HomeAssistant('unused')
                self.ha._request = request
                data = {'temperature': 22.5, 'hvac_mode': 'cool'}
                r = self.run_req(hreq('climate', 'set_temperature', entity, data))
                self.assertEqual(calls, [dict(data, entity_id=entity)])
                self.assertEqual((r['service_call'], r['state']), ('accepted', 'unconfirmed'))
                self.assertEqual(r['temperature_comparison'], expected)
                self.assertEqual(r['physical_confirmation'], 'not_confirmed')
                self.assertFalse(r['automatic_retry'])
                self.assertTrue(r['command_sent'])
                self.assertEqual(self.clock() - start, 1 if expected == 'changed_to_requested_in_ha' else 10)

    def test_failed_service_and_missing_readback_never_resend(self):
        entity = 'climate.example'
        self.ha.states[entity] = 'cool'

        def lost(*args):
            self.ha.calls.append(args)
            self.ha.fail_read = True
            raise TimeoutError()

        self.ha.call = lost
        r = self.run_req(hreq('climate', 'set_temperature', entity, {'temperature': 22.5}))
        self.assertEqual(len(self.ha.calls), 1)
        self.assertEqual((r['state'], r['service_call']), ('uncertain', 'uncertain'))
        self.assertEqual((r['temperature_comparison'], r['physical_confirmation']), ('unknown', 'not_confirmed'))
        self.assertIsNone(r['observed_temperature'])

    def test_generic_switch_cannot_confirm_physical_power(self):
        entity = 'switch.ar_condicionado_escritorio_power'
        self.ha.states[entity] = 'off'
        r = self.run_req(hreq('switch', 'turn_on', entity))
        self.assertEqual((r['observed_state'], r['state'], r['physical_confirmation']), ('on', 'unconfirmed', 'not_confirmed'))

    def test_denied_entities_unknown_services_domains_and_data_refused(self):
        for req in (hreq('switch', 'turn_on', 'switch.rele_acionador_portao'),
                    hreq('switch', 'turn_on', 'switch.rele_abertura_portao_pedestre'),
                    hreq('button', 'press', 'button.acionar_portao_de_pedestres'),
                    hreq('switch', 'toggle', 'switch.rele_abertura_portao_pedestre'), hreq('script', 'turn_on', 'script.raspberry_desligar'),
                    hreq('switch', 'turn_on', 'switch.zigbee2mqtt_bridge_permit_join'),
                    *(hreq('climate', service, 'climate.ar_condicionado_quarto_principal') for service in POLICY['generic']['domains']['climate']),
                    hreq('script', 'turn_on', 'script.rede_convidados'), hreq('script', 'turn_on', 'script.roteador_rede_convidados'),
                    hreq('button', 'press', 'button.zigbee2mqtt_bridge_restart'), hreq('light', 'reload', 'light.sala'),
                    hreq('sensor', 'turn_on', 'sensor.temp'), hreq('light', 'turn_on', 'switch.x'),
                    hreq('light', 'turn_on', 'light.sala', {'entity_id': 'x'}), hreq('light', 'turn_on', 'light.sala', {'brightness': {'a': 1}}),
                    hreq('light', 'turn_on', 'light.sala', extra=1)):
            self.assertEqual(self.run_req(req)['state'], 'refused', req)
        self.assertEqual(self.ha.calls, [])

    def test_only_the_main_switch_of_the_house_meter_is_refused(self):
        for service in ('turn_off', 'turn_on', 'toggle'):
            answer = self.run_req(hreq('switch', service, 'switch.kws_306wf_t1'))
            self.assertEqual((answer['state'], answer['reason']), ('refused', 'main_switch_read_only'), service)
        self.assertEqual(self.ha.calls, [])
        for domain, service, entity, data in (('button', 'press', 'button.kws_306wf_t1_clear_energy', {}),
                                              ('number', 'set_value', 'number.kws_306wf_t1_over_power', {'value': 18})):
            b.check_args('ha_service_call', dict(host='raspberry', domain=domain, service=service, entity_id=entity, data=data), POLICY)

    def test_lock_has_a_stricter_limit_and_spacing_and_unknown_entity_refused(self):
        self.assertEqual(self.run_req(hreq('lock', 'unlock', 'lock.porta'))['state'], 'unconfirmed')
        self.clock.t += 3
        self.assertEqual(self.run_req(hreq('lock', 'lock', 'lock.porta'))['reason'], 'minimum_spacing')
        self.assertEqual(self.run_req(hreq('light', 'turn_on', 'light.nao_existe'))['reason'], 'entity_not_found')

    def test_entities_read_filters_and_hides_denied(self):
        r = self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry', 'search': 'tv'}})
        self.assertEqual([x['entity_id'] for x in r['entities']], ['media_player.example_living_room_tv'])
        every = self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry'}})
        ids = [x['entity_id'] for x in every['entities']]
        self.assertNotIn('switch.rele_acionador_portao', ids)
        self.assertNotIn('sensor.temp', ids)
        self.assertNotIn('button.zigbee2mqtt_bridge_restart', ids)
        self.assertNotIn('switch.zigbee2mqtt_bridge_permit_join', ids)
        self.assertNotIn('climate.ar_condicionado_quarto_principal', ids)
        self.assertNotIn('switch.rele_abertura_portao_pedestre', ids)
        self.assertNotIn('button.acionar_portao_de_pedestres', ids)

    def test_entities_read_reports_the_measured_temperature_of_every_thermostat(self):
        self.ha.states.update({'climate.escritorio': 'cool', 'climate.quarto': 'off'})
        self.ha.attributes = {'climate.escritorio': {'current_temperature': 23, 'temperature': 23.0, 'hvac_action': 'cooling',
                                                     'fan_mode': 'auto', 'hvac_modes': ['off', 'cool'], 'notes': 'x' * 200},
                              'climate.quarto': {'current_temperature': 21.5, 'target_temp_low': 19, 'target_temp_high': 24,
                                                 'temperature': None, 'temperature_unit': '°C'}}
        rows = {x['entity_id']: x for x in self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry', 'domain': 'climate'}})['entities']}
        self.assertEqual(rows['climate.escritorio']['current_temperature'], 23)
        self.assertEqual(rows['climate.escritorio']['temperature'], 23.0)
        self.assertEqual(rows['climate.escritorio']['hvac_action'], 'cooling')
        self.assertNotIn('notes', rows['climate.escritorio'])
        self.assertNotIn('hvac_modes', rows['climate.escritorio'])
        self.assertEqual(rows['climate.quarto']['current_temperature'], 21.5)
        self.assertEqual((rows['climate.quarto']['target_temp_low'], rows['climate.quarto']['target_temp_high']), (19, 24))
        self.assertIsNone(rows['climate.quarto']['temperature'])
        self.assertEqual(rows['climate.quarto']['temperature_unit'], '°C')
        light = self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry', 'domain': 'light'}})['entities'][0]
        self.assertNotIn('current_temperature', light)

    def test_entities_read_remembers_the_last_set_temperature_while_off(self):
        self.ha.states.update({'climate.escritorio': 'off', 'climate.quarto': 'heat', 'climate.novo': 'off',
                               'sensor.termostatos_ultima_temperatura_ajustada': '3'})
        self.ha.attributes = {
            'climate.escritorio': {'current_temperature': 26.5, 'temperature': None},
            'climate.quarto': {'current_temperature': 20, 'temperature': 21},
            'sensor.termostatos_ultima_temperatura_ajustada': {'temperatures': {
                'climate.escritorio': {'temperature': 23, 'set_at': '2026-11-28T23:00:00+00:00'},
                'climate.quarto': {'temperature': 21, 'set_at': 'not a time <script>'},
                'climate.novo': {'temperature': True},
                'light.sala': {'temperature': 5},
            }}}
        rows = {x['entity_id']: x for x in self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry', 'domain': 'climate'}})['entities']}
        self.assertIsNone(rows['climate.escritorio']['temperature'])
        self.assertEqual(rows['climate.escritorio']['last_set_temperature'], 23)
        self.assertEqual(rows['climate.escritorio']['last_set_at'], '2026-11-28T23:00:00+00:00')
        self.assertEqual(rows['climate.quarto']['last_set_temperature'], 21)
        self.assertIsNone(rows['climate.quarto']['last_set_at'])
        self.assertIsNone(rows['climate.novo']['last_set_temperature'])
        every = self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry'}})
        self.assertNotIn('sensor.termostatos_ultima_temperatura_ajustada', [x['entity_id'] for x in every['entities']])

    def test_entities_read_without_the_helper_reports_unknown_last_set(self):
        self.ha.states.update({'climate.escritorio': 'off'})
        row = self.run_req({'name': 'ha_entities_read', 'arguments': {'host': 'raspberry', 'domain': 'climate'}})['entities'][0]
        self.assertIsNone(row['last_set_temperature'])
        self.assertIsNone(row['last_set_at'])


T0 = 1_800_000_000.0


def at(seconds_before):
    return b.iso(T0 - seconds_before)


class TimedHA(HouseHA):
    """Home Assistant rows with real timestamps and a recorder history for climate entities."""

    def __init__(self, rows, history=None):
        super().__init__({e: r['state'] for e, r in rows.items()})
        self.rows, self.hist = rows, history or {}

    def all_states(self):
        return [dict(r, entity_id=e, attributes=dict({'friendly_name': e}, **r.get('attributes', {}))) for e, r in self.rows.items()]

    def state(self, entity):
        r = self.rows.get(entity, {'state': 'missing'})
        return {k: r.get(k) for k in ('state', 'last_changed', 'last_updated', 'last_reported')}

    def history(self, entity, start, end):
        return self.hist.get(entity, [])


class FreshnessV8Tests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.ledger = b.Ledger(self.dir.name)
        self.clock = Clock(T0)

    def read(self, ha, **args):
        return b.handle({'name': 'ha_entities_read', 'arguments': dict(host='raspberry', **args)}, POLICY, ha, self.ledger,
                        self.clock, self.clock.sleep)

    def test_mode_change_does_not_reset_the_temperature_age(self):
        def row(ago, mode, temp):
            return {'state': mode, 'last_updated': at(ago), 'attributes': {'current_temperature': temp, 'hvac_mode': mode}}
        history = {'climate.escritorio': [row(7200, 'cool', 26), row(3600, 'cool', 27), row(600, 'dry', 27), row(60, 'cool', 27)]}
        ha = TimedHA({'climate.escritorio': {'state': 'cool', 'last_changed': at(60), 'last_updated': at(60), 'last_reported': at(30),
                                            'attributes': {'current_temperature': 27, 'temperature': 22}}}, history)
        row0 = self.read(ha, domain='climate')['entities'][0]
        self.assertIsNone(row0['current_temperature_measured_at'])
        self.assertEqual(row0['current_temperature_age_basis'], 'integration_reports_no_attribute_time')
        self.assertEqual(row0['current_temperature_value_since'], at(3600))  # not the 60 s mode change
        self.assertEqual(row0['current_temperature_value_since_basis'], 'recorder_value_change')
        self.assertEqual((row0['reported_at'], row0['report_age_seconds']), (at(30), 30))
        self.assertEqual(row0['current_temperature_value_age_seconds'], 3600)
        self.assertEqual(row0['physical_confirmation'], 'not_confirmed')
        for key in ('measured_at', 'age_seconds', 'current_temperature_age_seconds'):
            self.assertIsNone(row0[key])

    def test_independent_target_and_ambient_history(self):
        entity = 'climate.example'

        def row(age, target, room):
            return {'state': 'cool', 'last_updated': at(age),
                    'attributes': {'current_temperature': room, 'temperature': target}}

        hist = [row(32000, 24, 28), row(29000, 24, 29), row(330, 22.5, 29)]
        ha = TimedHA({entity: hist[-1]}, {entity: hist})
        item = self.read(ha, domain='climate')['entities'][0]
        self.assertEqual(item['temperature_value_since'], at(330))
        self.assertEqual(item['current_temperature_value_age_seconds'], 29000)
        self.assertIsNone(item['current_temperature_age_seconds'])
        self.assertEqual(item['current_temperature_link']['certainty'], 'low')
        hist.append(row(-10, 22.5, 29))
        item = self.read(ha, domain='climate')['entities'][0]
        self.assertIsNone(item['current_temperature_value_age_seconds'])
        self.assertEqual(item['temperature_value_since_basis'], 'invalid_history')
        ha.rows[entity] = dict(hist[2], state='unavailable')
        item = self.read(ha, domain='climate')['entities'][0]
        self.assertIsNone(item['temperature'])
        self.assertIsNone(item['current_temperature'])

    def test_value_older_than_history_window_and_missing_history(self):
        flat = [{'state': 'cool', 'last_updated': at(80000), 'attributes': {'current_temperature': 25}}]
        ha = TimedHA({'climate.escritorio': {'state': 'cool', 'last_updated': at(10), 'attributes': {'current_temperature': 25}}},
                     {'climate.escritorio': flat})
        row0 = self.read(ha, domain='climate')['entities'][0]
        self.assertTrue(row0['current_temperature_value_since_basis'].startswith('unchanged_for_whole_history_window'))
        ha.hist = {}
        row0 = self.read(ha, domain='climate')['entities'][0]
        self.assertEqual((row0['current_temperature_value_since'], row0['current_temperature_value_since_basis']),
                         (None, 'history_without_this_value'))

    def test_temperature_link_never_infers_freshness_from_recorder_cadence(self):
        def row(ago, temp):
            return {'state': 'cool', 'last_updated': at(ago), 'attributes': {'current_temperature': temp}}
        live = {'state': 'cool', 'last_updated': at(5400), 'attributes': {'current_temperature': 27}}
        # Writes every ~30 min with one 2 h gap; quiet for 90 min: inside the largest observed gap.
        hist = [row(30000, 24), row(28200, 24.5), row(21000, 25), row(19200, 25.5), row(17400, 26), row(5400, 27)]
        link = self.read(TimedHA({'climate.escritorio': live}, {'climate.escritorio': hist}), domain='climate')['entities'][0]['current_temperature_link']
        self.assertEqual((link['classification'], link['certainty'], link['basis']),
                         ('unknown', 'low', 'no_sample_timestamp'))
        self.assertEqual((link['quiet_seconds'], link['observed_cadence']['max_interval_seconds'], link['observed_cadence']['records_in_window']),
                         (5400, 12000, 6))
        recent = dict(live, last_updated=at(600))
        link = self.read(TimedHA({'climate.escritorio': recent}, {'climate.escritorio': hist + [row(600, 27)]}), domain='climate')['entities'][0]['current_temperature_link']
        self.assertEqual((link['classification'], link['certainty']), ('unknown', 'low'))
        quiet = [row(80000, 24), row(79000, 24.5), row(78000, 25)]
        link = self.read(TimedHA({'climate.escritorio': dict(live, last_updated=at(78000))}, {'climate.escritorio': quiet}), domain='climate')['entities'][0]['current_temperature_link']
        self.assertEqual((link['classification'], link['basis']), ('unknown', 'no_sample_timestamp'))
        down = {'state': 'unavailable', 'last_updated': at(100), 'attributes': {}}
        link = self.read(TimedHA({'climate.escritorio': down}, {'climate.escritorio': hist}), domain='climate')['entities'][0]['current_temperature_link']
        self.assertEqual((link['classification'], link['certainty']), ('stale_link', 'high'))
        link = self.read(TimedHA({'climate.escritorio': live}, {}), domain='climate')['entities'][0]['current_temperature_link']
        self.assertEqual((link['classification'], link['basis']), ('unknown', 'no_sample_timestamp'))
        silent = {'state': 'off', 'last_updated': at(600), 'attributes': {'current_temperature': None}}
        link = self.read(TimedHA({'climate.escritorio': silent}, {'climate.escritorio': hist + [row(600, None)]}), domain='climate')['entities'][0]['current_temperature_link']
        self.assertEqual((link['classification'], link['basis']), ('unknown', 'no_current_temperature'))

    def test_unavailable_entity_has_report_time_but_no_measurement_age(self):
        ha = TimedHA({'light.sala': {'state': 'unavailable', 'last_updated': at(120), 'last_reported': at(100)},
                      'light.cozinha': {'state': 'on', 'last_changed': at(5000), 'last_reported': at(20)}})
        rows = {r['entity_id']: r for r in self.read(ha, domain='light')['entities']}
        self.assertEqual((rows['light.sala']['reported_at'], rows['light.sala']['measured_at'], rows['light.sala']['age_seconds']),
                         (at(100), None, None))
        self.assertEqual(rows['light.sala']['age_basis'], 'no_valid_value')
        self.assertEqual((rows['light.cozinha']['age_seconds'], rows['light.cozinha']['last_changed']), (20, at(5000)))

    def test_entities_paging(self):
        ha = TimedHA({'light.l%03d' % n: {'state': 'off', 'last_reported': at(1)} for n in range(130)})
        first = self.read(ha)
        self.assertEqual((len(first['entities']), first['next_offset'], first['truncated']), (100, 100, True))
        rest = self.read(ha, offset=100)
        self.assertEqual((len(rest['entities']), rest['next_offset']), (30, None))
        self.assertEqual(self.read(ha, page_size=200)['truncated'], False)
        self.assertEqual(self.read(ha, page_size=201)['state'], 'refused')

    def test_actions_separate_state_availability_permission_and_position(self):
        ha = TimedHA({'button.acionar_portao_da_garagem': {'state': '2026-01-01T00:00:00+00:00', 'last_reported': at(50)},
                      'switch.ar_condicionado_escritorio_power': {'state': 'on', 'last_reported': at(5)},
                      'script.pc_desligar': {'state': 'unavailable', 'last_reported': at(9)}})
        out = b.handle({'name': 'ha_actions_read', 'arguments': {'host': 'raspberry'}}, POLICY, ha, self.ledger, self.clock, self.clock.sleep)
        rows = {r['kind']: r for r in out['actions']}
        gate, ac, pc = rows['pulse'], rows['power'], rows['poweroff']
        self.assertEqual((gate['state'], gate['position_known'], gate['command_allowed_now']), ('ready', False, True))
        self.assertEqual(gate['effect_readback'], 'none_pulse_without_position_sensor')
        self.assertEqual((ac['observed_state'], ac['position_known'], ac['effect_readback']), ('on', True, 'on_off_state'))
        self.assertEqual((pc['available'], pc['command_allowed_now'], pc['command_blocked_reason']), (False, False, 'device_unavailable'))
        with self.ledger as book:
            book.rows.append({'at': T0 - 5, 'scope': 'action', 'kind': 'pulse', 'outcome': 'confirmed'})
            book.save(T0)
        out = b.handle({'name': 'ha_actions_read', 'arguments': {'host': 'raspberry'}}, POLICY, ha, self.ledger, self.clock, self.clock.sleep)
        gate = {r['kind']: r for r in out['actions']}['pulse']
        self.assertEqual((gate['command_allowed_now'], gate['command_blocked_reason']), (False, 'minimum_spacing'))


if __name__ == '__main__':
    unittest.main()
