"""Nightly Eva exposure reconcile: regenerate the read policy of ha_states_read.

Runs as Root through the sudo helper smart-home-eva-exposure-reconcile, called by the
`eva-exposure` stage of the nightly updates (Node-RED tab atualizacoes_diarias). It reads
every live Home Assistant state once, applies the versioned rules (rules.json, described in
docs/EXPOSICAO_ENTIDADES_EVA.md) and writes the broker policy only when it changed.

Default is expose: every entity of a readable domain is exposed unless a rule keeps it
out (presence, personal content, identifiers, raw/noise, duplicates, long-dead entities).
The curated v1 policy (pinned.json) is always kept with its labels and attributes.

Fails closed: Home Assistant unreachable, a suspiciously short state list, an invalid
result or a mass removal keep the installed policy untouched. Prints one static line
(`exposed=... added=... removed=... excluded=... changed=...`); entity ids only go to the
Root-only report file, never to the line Node-RED reads.
"""
import argparse
import datetime
import hashlib
import importlib.util
import json
import os
import re
import sqlite3
import sys
import urllib.request

LIB = '/usr/local/lib/raspberry-eva-exposure'
DEFAULTS = {
    'rules': LIB + '/rules.json',
    'pinned': LIB + '/pinned.json',
    'broker': '/usr/local/lib/raspberry-ha-states/broker.py',
    'policy': '/usr/local/lib/raspberry-ha-states/policy.json',
    'state_dir': '/var/lib/raspberry-eva-exposure',
    'credential_file': '/mnt/data/docker/.local-secrets/ha-lights-token.txt',
    'ha_url': 'http://127.0.0.1:8123',
    'events': '/var/lib/raspberry-mcp-events/events.sqlite3',
}
CONTROL = re.compile(r'[\x00-\x1f\x7f]+')


class Stop(Exception):
    def __init__(self, reason, code):
        super().__init__(reason)
        self.reason, self.code = reason, code


def load_broker(path):
    spec = importlib.util.spec_from_file_location('eva_exposure_broker', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read_json(path):
    with open(path, 'rb') as handle:
        return json.loads(handle.read(4194305))


def fetch_states(url, credential_file):
    with open(credential_file, 'rb') as handle:
        token = handle.read(4097).strip().decode('ascii')
    request = urllib.request.Request(url + '/api/states', headers={'Authorization': 'Bearer ' + token})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read(16777217))


def label_for(entity_id, attributes):
    name = attributes.get('friendly_name')
    name = ' '.join(CONTROL.sub(' ', name).split())[:64] if type(name) is str else ''
    return name or entity_id[:64]


def age_days(value, now):
    try:
        parsed = datetime.datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return (now - parsed.timestamp()) / 86400 if parsed.tzinfo else None
    except ValueError:
        return None


def classify(states, rules, pinned, entity_pattern, now):
    """Pure: live states + rules -> (exposed entities, {entity_id: exclusion reason})."""
    by_id = {s['entity_id']: s for s in states if type(s) is dict and type(s.get('entity_id')) is str}
    read_domains = set(rules['read_domains'])
    deny = [(re.compile(d['pattern']), d['reason']) for d in rules['deny_patterns']]
    tracker_rule = rules['tracker_siblings']
    trackers = [e.split('.', 1)[1] for e in by_id if e.startswith('device_tracker.')]
    trackers = [t for t in trackers if not any(t == p or t.startswith(p + '_') for p in tracker_rule['exception_prefixes'])]
    exposed, excluded = {}, {}
    for entity_id in sorted(by_id):
        raw = by_id[entity_id]
        domain, object_id = entity_id.split('.', 1)
        attributes = raw.get('attributes') if type(raw.get('attributes')) is dict else {}
        reason = None
        if domain not in read_domains:
            reason = rules['excluded_domains'].get(domain) or (
                'controlled_by_ha_entities_read' if domain in rules['controlled_domains'] else 'domain_not_readable')
        elif not entity_pattern.fullmatch(entity_id):
            reason = 'invalid_entity_id'
        elif entity_id in pinned:
            exposed[entity_id] = dict(pinned[entity_id])
            continue
        elif domain in ('calendar', 'todo') and entity_id not in rules['content_allow']:
            reason = 'personal_content'
        if reason is None:
            reason = next((why for pattern, why in deny if pattern.search(object_id)), None)
        if reason is None and any(object_id == t or object_id.startswith(t + '_') for t in trackers):
            reason = tracker_rule['reason']
        if reason is None:
            for alias in rules['aliases']:
                if object_id.startswith(alias['from']) and \
                        domain + '.' + alias['to'] + object_id[len(alias['from']):] in by_id:
                    reason = alias['reason']
                    break
        if reason is None and raw.get('state') == 'unavailable':
            days = age_days(raw.get('last_changed'), now)
            if days is not None and days > rules['stale_unavailable_days']:
                reason = 'stale_unavailable'
        if reason:
            excluded[entity_id] = reason
            continue
        wanted = rules['attributes_by_domain'].get(domain, [])
        row = {'label': label_for(entity_id, attributes), 'attributes': [a for a in wanted if a in attributes][:12]}
        if entity_id in rules['content_allow']:
            row['content'] = rules['content_allow'][entity_id]
        exposed[entity_id] = row
    return exposed, excluded


def write_atomic(path, body, mode):
    tmp = path + '.eva-exposure-tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(body)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def run(options, now, states=None):
    rules = read_json(options['rules'])
    if rules.get('schema') != 'eva_exposure_rules_v1':
        raise Stop('rules_invalid', 70)
    broker = load_broker(options['broker'])
    pinned = read_json(options['pinned'])['entities']
    limits = rules['limits']
    if states is None:
        try:
            states = fetch_states(options['ha_url'], options['credential_file'])
        except Exception:
            raise Stop('home_assistant_unreachable', 69)
    if type(states) is not list or len(states) < limits['minimum_states']:
        raise Stop('home_assistant_states_incomplete', 69)
    exposed, excluded = classify(states, rules, pinned, broker.ENTITY, now)
    if not exposed or len(exposed) > limits['max_entities']:
        raise Stop('exposure_size_out_of_bounds', 70)
    try:
        current = read_json(options['policy'])
        before = set(current.get('entities') or {})
    except (OSError, ValueError):
        current, before = None, set()
    added, removed = sorted(set(exposed) - before), sorted(before - set(exposed))
    generated_before = current is not None and current.get('schema') == 'ha_states_policy_v2'
    if generated_before and len(removed) > max(limits['max_removed'], limits['max_removed_ratio'] * len(before)):
        raise Stop('mass_removal_guard', 65)
    rules_sha = hashlib.sha256(json.dumps(rules, sort_keys=True).encode()).hexdigest()[:12]
    policy = {
        'schema': 'ha_states_policy_v2', 'enabled': True if current is None else bool(current.get('enabled', True)),
        'revoked': False if current is None else bool(current.get('revoked', False)),
        'generated': {'by': 'eva_exposure_reconcile', 'rules_sha256': rules_sha, 'exposed': len(exposed),
                      'excluded': len(excluded)},
        'entities': exposed,
    }
    changed = current is None or current.get('entities') != exposed or current.get('schema') != policy['schema'] \
        or (current.get('generated') or {}).get('rules_sha256') != rules_sha
    body = (json.dumps(policy, ensure_ascii=False, indent=1, sort_keys=True) + '\n').encode()
    candidate = options['policy'] + '.candidate'
    write_atomic(candidate, body, 0o600)
    try:
        broker.load_policy(candidate)
    except Exception:
        raise Stop('generated_policy_invalid', 70)
    finally:
        os.unlink(candidate)
    reasons = {}
    for why in excluded.values():
        reasons[why] = reasons.get(why, 0) + 1
    domains = {}
    for entity_id in exposed:
        domains[entity_id.split('.')[0]] = domains.get(entity_id.split('.')[0], 0) + 1
    report = {'observed_at': now, 'dry_run': options['dry_run'], 'changed': changed, 'exposed': len(exposed),
              'by_domain': domains, 'excluded_by_reason': reasons, 'added': added, 'removed': removed,
              'rules_sha256': rules_sha}
    if not options['dry_run']:
        os.makedirs(options['state_dir'], mode=0o700, exist_ok=True)
        if changed:
            if current is not None:
                write_atomic(os.path.join(options['state_dir'], 'previous-policy.json'),
                             (json.dumps(current, ensure_ascii=False, indent=1) + '\n').encode(), 0o600)
            write_atomic(options['policy'], body, 0o644)
        write_atomic(os.path.join(options['state_dir'], 'last-run.json'),
                     (json.dumps(report, ensure_ascii=False, indent=1, sort_keys=True) + '\n').encode(), 0o600)
    return report


def lease(path, now):
    """Read-only facts of the Eva notice subscription: a count and an expiry, never ids or URLs.

    Node-RED cannot open this service-owned database, so the nightly line carries the two
    facts and the canvas decides. Valid means what the events server accepts: active and
    not expired. A failed read reports unknown and never changes the exposure result.
    """
    try:
        db = sqlite3.connect('file:%s?mode=ro' % path, uri=True, timeout=1)
        try:
            db.execute('PRAGMA query_only=ON')
            active, expires = db.execute(
                'SELECT count(*), min(expires) FROM subscriptions WHERE active=1 AND expires>?', (now,)).fetchone()
        finally:
            db.close()
        return 'subscriptions_active=%d subscription_expires=%s' % (active, 'none' if expires is None else int(expires))
    except (sqlite3.Error, TypeError, ValueError, OverflowError):
        return 'subscriptions_active=unknown subscription_expires=unknown'


def summary(report, subscription):
    reasons = ','.join('%s:%d' % item for item in sorted(report['excluded_by_reason'].items()))
    return ('exposed=%d added=%d removed=%d excluded=%d changed=%s rules=%s %s excluded_by_reason=%s' % (
        report['exposed'], len(report['added']), len(report['removed']), sum(report['excluded_by_reason'].values()),
        str(report['changed']).lower(), report['rules_sha256'], subscription, reasons or 'none'))


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--dry-run', action='store_true')
    for key in DEFAULTS:
        parser.add_argument('--' + key.replace('_', '-'), default=DEFAULTS[key])
    parsed = parser.parse_args(argv)
    options = dict(vars(parsed))
    now = datetime.datetime.now(datetime.timezone.utc).timestamp()
    subscription = lease(options['events'], now)
    try:
        report = run(options, now)
    except Stop as stop:
        print('exposed=unknown changed=false reason=%s %s' % (stop.reason, subscription))
        return stop.code
    print(summary(report, subscription))
    return 0


if __name__ == '__main__':
    sys.exit(main())
