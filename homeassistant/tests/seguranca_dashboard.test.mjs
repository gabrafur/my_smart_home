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

  test(`${language}: every camera card is live video, never a still`, () => {
    const cameraCards = cards(views).filter((card) => card.entity?.startsWith('camera.'));
    assert.ok(cameraCards.length >= CHANNELS.length);
    for (const card of cameraCards) {
      assert.equal(card.type, 'picture-entity', card.entity);
      assert.equal(card.camera_view, 'live', card.entity);
    }
  });

  test(`${language}: the mosaic shows all seven channels in every layout`, () => {
    const mosaic = byPath.get('cameras');
    assert.equal(mosaic.type, 'panel');
    const layouts = cards(mosaic.cards).filter((card) => card.type === 'conditional');
    assert.deepEqual(
      layouts.map((layout) => [layout.conditions[0].media_query, layout.card.columns]),
      [
        ['(min-width: 600px) and (min-height: 501px)', 3],
        ['(min-width: 600px) and (max-height: 500px)', 4],
        ['(max-width: 599px)', 2],
      ],
    );
    for (const layout of layouts) {
      const entities = layout.card.cards.map((card) => card.entity).filter(Boolean);
      assert.deepEqual(entities, CHANNELS.map((ch) => `camera.cftv_${ch}`));
      assert.equal(layout.card.square, false);
    }
  });

  test(`${language}: each tile opens its own channel and each subview returns to the mosaic`, () => {
    for (const card of cards(views).filter((c) => c.entity?.startsWith('camera.cftv_'))) {
      const channel = card.entity.slice(-2);
      if (card.tap_action.action === 'navigate') {
        assert.equal(card.tap_action.navigation_path, `${base}/camera-${channel}`);
      }
      assert.equal(card.hold_action.action, 'more-info');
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

  test(`${language}: area views split street and lot without losing a channel`, () => {
    const outside = cards(byPath.get('externa').cards).map((c) => c.entity).filter(Boolean);
    const inside = cards(byPath.get('interna').cards).map((c) => c.entity).filter(Boolean);
    assert.deepEqual([...outside, ...inside], CHANNELS.map((ch) => `camera.cftv_${ch}`));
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
