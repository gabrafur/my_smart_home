// Regression contract for the Segurança (CFTV) dashboard and its English copy.
// See docs/SEGURANCA_CAMERAS.md. Run: node --test homeassistant/tests/seguranca_dashboard.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../nodered/package.json', import.meta.url));
const yaml = require('js-yaml');

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SOURCES = {
  pt: { text: read('../dashboards/seguranca.yaml'), base: '/painel-seguranca' },
  en: { text: read('../dashboards/en/seguranca.yaml'), base: '/seguranca-en' },
};
const CHANNELS = ['01', '02', '03', '04', '05', '06', '07'];
const NAMES = {
  '01': 'Portões Frontais', '02': 'Rua Visão Esquerda', '03': 'Rua Visão Direita',
  '04': 'Fachada Interna', '05': 'Lateral Interna', '06': 'Fundos', '07': 'Garagem',
};

function cards(node, out = []) {
  if (Array.isArray(node)) node.forEach((item) => cards(item, out));
  else if (node && typeof node === 'object') {
    if (typeof node.type === 'string' && !node.path) out.push(node);
    Object.values(node).forEach((value) => cards(value, out));
  }
  return out;
}

for (const [language, { text, base }] of Object.entries(SOURCES)) {
  const dashboard = yaml.load(text);
  const views = dashboard.views;
  const byPath = new Map(views.map((view) => [view.path, view]));

  // A camera card names its stream in `entity` (picture-entity) or
  // `camera_image` (picture-glance).
  const cameraOf = (card) => card.entity ?? card.camera_image;
  const cameraCards = cards(views).filter((card) => cameraOf(card)?.startsWith('camera.'));
  const MOSAIC = [
    ['(min-width: 600px) and (min-height: 501px) and (max-aspect-ratio: 189/100)', 3],
    ['(min-width: 600px) and (max-height: 500px), (min-width: 600px) and (min-aspect-ratio: 19/10)', 4],
    ['(max-width: 599px)', 2],
  ];
  const layoutsOf = (view) => cards(view.cards).filter((card) => card.type === 'conditional')
    .map((layout) => ({ query: layout.conditions[0].media_query, columns: layout.card.columns,
      square: layout.card.square, channels: layout.card.cards.map(cameraOf).filter(Boolean) }));

  test(`${language}: every camera card is live video, never a still`, () => {
    assert.ok(cameraCards.length >= CHANNELS.length);
    for (const card of cameraCards) {
      assert.ok(['picture-entity', 'picture-glance'].includes(card.type), cameraOf(card));
      assert.equal(card.camera_view, 'live', cameraOf(card));
    }
  });

  test(`${language}: the mosaic shows all seven channels in every layout`, () => {
    const mosaic = byPath.get('cameras');
    assert.equal(mosaic.type, 'panel');
    const layouts = layoutsOf(mosaic);
    assert.deepEqual(layouts.map((l) => [l.query, l.columns]), MOSAIC);
    for (const layout of layouts) {
      assert.deepEqual(layout.channels, CHANNELS.map((ch) => `camera.cftv_${ch}`));
      assert.equal(layout.square, false);
    }
  });

  test(`${language}: mosaic tiles carry the channel name beside the NVR label`, () => {
    for (const card of cameraCards.filter((c) => c.type === 'picture-glance')) {
      const channel = cameraOf(card).slice(-2);
      assert.equal(card.title, `${channel} ${NAMES[channel]}`);
      assert.deepEqual(card.entities, []);
      assert.equal(card.aspect_ratio, '16:9');
    }
  });

  test(`${language}: each tile opens its own channel and each subview returns to the mosaic`, () => {
    for (const card of cameraCards.filter((c) => cameraOf(c).startsWith('camera.cftv_'))) {
      const channel = cameraOf(card).replace(/_hd$/, '').slice(-2);
      if (card.tap_action.action === 'navigate') {
        assert.equal(card.tap_action.navigation_path, `${base}/camera-${channel}`);
      }
      assert.equal(card.hold_action.action, 'more-info');
      // Holding a mosaic tile enlarges it in HD, with audio where the NVR sends it.
      if (card.type === 'picture-glance') assert.equal(card.hold_action.entity, `camera.cftv_${channel}_hd`);
    }
    for (const channel of CHANNELS) {
      const view = byPath.get(`camera-${channel}`);
      assert.ok(view, `subview camera-${channel}`);
      assert.equal(view.subview, true);
      assert.equal(view.back_path, `${base}/cameras`);
      assert.equal(view.title, `${channel} ${NAMES[channel]}`);
      assert.equal(view.cards[0].entity, `camera.cftv_${channel}_hd`);
      assert.equal(view.cards[0].show_name, false);
    }
  });

  test(`${language}: area views split street and lot in every layout`, () => {
    const outside = layoutsOf(byPath.get('externa'));
    const inside = layoutsOf(byPath.get('interna'));
    assert.deepEqual(outside.map((l) => [l.query, l.columns]), MOSAIC.map(([q], i) => [q, [2, 3, 1][i]]));
    assert.deepEqual(inside.map((l) => [l.query, l.columns]), MOSAIC.map(([q], i) => [q, [2, 4, 1][i]]));
    for (const layout of outside) assert.deepEqual(layout.channels, ['01', '02', '03'].map((ch) => `camera.cftv_${ch}`));
    for (const layout of inside) assert.deepEqual(layout.channels, ['04', '05', '06', '07'].map((ch) => `camera.cftv_${ch}`));
  });

  test(`${language}: no credential, address or stream URL reaches the dashboard`, () => {
    // The inline SVG placeholder carries only its XML namespace URL.
    const values = JSON.stringify(dashboard, (key, value) =>
      key === 'image' && typeof value === 'string' && value.startsWith('data:image/svg+xml,') ? 'data:' : value);
    assert.doesNotMatch(values, /rtsp:|https?:\/\/|192\.168\.|password|username|token|@/i);
  });
}

test('the English copy links only to English views', () => {
  assert.doesNotMatch(SOURCES.en.text, /\/painel-seguranca\b/);
  assert.match(SOURCES.en.text, /back_path: \/seguranca-en\/cameras/);
});
