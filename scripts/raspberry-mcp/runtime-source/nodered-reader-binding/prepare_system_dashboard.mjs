import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const revision = '3d723cb92c24c2456822d8a69adbea1047952275';
const args = process.argv.slice(2);
const current = args.length === 4 && args[0] === '--reviewed-tree' && /^[a-f0-9]{40}$/.test(args[1]) &&
  args.slice(2).every(pin => /^[a-f0-9]{64}$/.test(pin));
if (args.length && !current) throw new Error('expected_reviewed_tree_base_and_two_sha256_pins');
const sources = [
  {
    role: 'portuguese_source', path: 'homeassistant/dashboards/sistema.yaml',
    git_blob: '17691ee6f8ff0767d35be860fb8755dc8b8b7dba',
    sha256: '9be0b7cc8da01a03e71340ff292a3df1666c954bc9425bd780576dd36978be3f',
  },
  {
    role: 'english_generated_derivative', path: 'homeassistant/dashboards/en/sistema.yaml',
    git_blob: '6b4f57533fddd439f5b3c68035ae872c30e3b0c4',
    sha256: '5596c06a24f68b62b8ee01ca6521277cc72d47e8d2ede94f12555c719999e0c1',
  },
];

function git(args) {
  return execFileSync('/usr/bin/git', [
    '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-C', root, ...args,
  ], {
    env: {
      PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: '/nonexistent',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
    },
    stdin: 'ignore', maxBuffer: 262144, timeout: 5000,
  });
}

function reviewedConfig(source) {
  if (current) {
    const raw = readFileSync(join(root, source.path));
    if (raw.length > 262144 || createHash('sha256').update(raw).digest('hex') !== source.sha256) {
      throw new Error('reviewed_dashboard_working_bytes_changed');
    }
    return yaml.load(raw.toString('utf8'), {schema: yaml.JSON_SCHEMA});
  }
  const object = `${revision}:${source.path}`;
  const raw = git(['cat-file', 'blob', object]);
  const blob = git(['rev-parse', '--verify', object]).toString().trim();
  if (blob !== source.git_blob || createHash('sha256').update(raw).digest('hex') !== source.sha256) {
    throw new Error('reviewed_dashboard_git_object_changed');
  }
  return yaml.load(raw.toString('utf8'), {schema: yaml.JSON_SCHEMA});
}

// Fixed by the reviewed bytes above. These fields refer to read-only observations;
// controllable entity IDs, raw states, device details and network addresses are omitted.
const statusAliases = new Map([
  ['input_boolean.nodered_runtime_incident', 'nodered_incident'],
  ['binary_sensor.nodered_runtime_incident', 'nodered_incident'],
  ['alarm_control_panel.alarme_moni_mobile', 'alarm_state'],
  ['switch.refletores_jardim', 'exterior_lighting_availability'],
  ['update.alexa_media_player_update', 'alexa_media_update'],
  ['update.kia_uvo_hyundai_bluelink_update', 'vehicle_integration_update'],
  ['update.moni_mobile_alarm_update', 'alarm_integration_update'],
  ['update.slzb_mrw10u_zigbee_firmware_2', 'zigbee_firmware_update'],
]);
const safeRawFields = new Set([
  'throttling_source', 'throttling_status', 'under_voltage_now', 'under_voltage_occurred',
  'throttled_now', 'soft_temperature_limit_now', 'network_operstate',
]);

// Network addresses never enter the projection.
const networkAddresses = new Set(['sensor.raspberry_pi_ip_address', 'sensor.external_ip_address']);

function field(row) {
  if (typeof row === 'string') row = {entity: row};
  // A conditional row only hides a null clock; project the row it shows.
  if (row.type === 'conditional' && row.row && typeof row.row === 'object') row = row.row;
  const {entity, attribute, name} = row;
  if (!entity || networkAddresses.has(entity)) return undefined;
  if (entity === 'binary_sensor.raspberry_pi_network_link' && attribute === 'interface') return undefined;
  if (entity === 'sensor.raspberry_pi_metrics_raw' && !safeRawFields.has(attribute)) return undefined;
  if (statusAliases.has(entity)) {
    const status_ref = statusAliases.get(entity);
    const readEntity = status_ref === 'zigbee_firmware_update' || entity === 'binary_sensor.nodered_runtime_incident';
    return {status_ref, ...(readEntity && {read_entity: entity}), ...(name && {label: name})};
  }
  if (!/^(?:binary_sensor|sensor)\.[a-z0-9_]+$/.test(entity)) return undefined;
  return {entity, ...(attribute && {attribute}), ...(name && {label: name})};
}

function card(node) {
  if (node.type === 'grid') {
    const cards = node.cards.map(card).filter(Boolean);
    return cards.length ? {kind: 'group', label: node.title, cards} : undefined;
  }
  if (!['entity', 'tile', 'gauge', 'entities', 'history-graph'].includes(node.type)) return undefined;
  const rows = node.entity ? [node.entity] : node.entities;
  const fields = rows.map(field).filter(Boolean);
  // On the overview the trusted backup producer supplies both the last result and its freshness.
  if (/^sensor\.backup_result_(?:git|offsite|restore)$/.test(node.entity ?? '') &&
      Array.isArray(node.state_content) && node.state_content.includes('freshness')) {
    fields.push({entity: node.entity, attribute: 'freshness'});
  }
  if (!fields.length) return undefined;
  return {
    kind: node.type, ...(node.name || node.title ? {label: node.name || node.title} : {}),
    ...(node.type === 'history-graph' ? {display_window_hours: node.hours_to_show} : {}),
    fields,
  };
}

function view(node, path) {
  return {
    view: path,
    label: node.title,
    ...(node.badges ? {badges: node.badges.map(card).filter(Boolean)} : {}),
    sections: node.sections.map(section => {
      const cards = [];
      for (const candidate of section.cards) {
        const projected = card(candidate);
        if (projected) cards.push(projected);
        // The fixed disk Markdown card depends on these already-sanitized facts.
        // Its template, raw model and device path do not enter the projection.
        if (path === 'servidor' && candidate.type === 'markdown' &&
            candidate.content?.includes('sensor.raspberry_pi_system_disk')) cards.push({
          kind: 'summary', label: 'Mídia do sistema',
          fields: [{entity: 'sensor.raspberry_pi_system_disk'},
            {entity: 'sensor.raspberry_pi_system_disk', attribute: 'reason'}],
        });
        if (path === 'saude' && candidate.type === 'markdown' &&
            candidate.entity_id === 'sensor.tuya_devices_state') {
          const entity = 'sensor.tuya_devices_state';
          cards.push({
            kind: 'summary', label: 'Tuya',
            fields: [{entity}, ...['monitored_device_count', 'confirmed_offline_device_count']
              .map(attribute => ({entity, attribute}))],
          });
        }
      }
      return {label: section.cards[0].heading, cards};
    }),
  };
}

const reviewedSources = current ? sources.map(({role, path}, index) => ({role, path, git_blob: null, sha256: args[index + 2]})) : sources;
if (current && git(['cat-file', '-t', args[1]]).toString().trim() !== 'commit') throw new Error('reviewed_base_revision_unavailable');
const [source, derivative] = reviewedSources.map(reviewedConfig);
const views = {};
for (const path of ['saude', 'servidor']) {
  const matching = source.views.filter(node => node.path === path);
  const generatedMatching = derivative.views.filter(node => node.path === path);
  if (matching.length !== 1 || generatedMatching.length !== 1) {
    throw new Error('fixed_dashboard_view_missing');
  }
  const projected = view(matching[0], path);
  const byFields = (_key, value) => _key === 'label' ? undefined : value;
  if (JSON.stringify(projected, byFields) !== JSON.stringify(view(generatedMatching[0], path), byFields)) {
    throw new Error('reviewed_dashboard_derivative_fields_differ');
  }
  views[path] = projected;
}
const provenance = current ? {source_revision: null, base_revision: args[1], source_kind: 'reviewed_local_yaml'}
  : {source_revision: revision};
process.stdout.write(JSON.stringify({version: 1, ...provenance, sources: reviewedSources, views}, null, 2) + '\n');
