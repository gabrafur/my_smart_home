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
  pt: { text: read('../dashboards/seguranca.yaml'), base: '/house-cameras-pt' },
  en: { text: read('../dashboards/en/seguranca.yaml'), base: '/house-cameras' },
};
const CHANNELS = ['01', '02', '03', '04', '05', '06', '07', '08'];
const NAMES = {
  '01': 'Portões Frontais', '02': 'Rua Visão Esquerda', '03': 'Rua Visão Direita',
  '04': 'Fachada Interna', '05': 'Lateral Interna', '06': 'Fundos', '07': 'Garagem',
  '08': 'Área Gourmet',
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
  const Q3 = '(min-width: 600px) and (min-height: 501px) and (max-aspect-ratio: 18999/10000)';
  const Q4 = '(min-width: 600px) and (max-height: 500px), (min-width: 600px) and (min-aspect-ratio: 19/10)';
  const QD = '(min-width: 600px)';
  const QP = '(max-width: 599px)';
  const OUTSIDE = ['01', '02', '03'].map((ch) => `camera.cftv_${ch}`);
  const INSIDE = ['04', '05', '06', '07', '08'].map((ch) => `camera.cftv_${ch}`);
  // Mosaic tabs follow the Casa and Sistema style: a sections view with one
  // full-width section, heading cards with icons and grids chosen by screen.
  const sectionOf = (view) => {
    assert.equal(view.type, 'sections');
    assert.equal(view.max_columns, 3);
    // After the cameras only the places kept for the next ones may follow.
    for (const section of view.sections.slice(1))
      for (const card of section.cards) assert.equal(card.type, 'custom:reserved-place-card');
    assert.equal(view.sections[0].column_span, 3);
    for (const card of view.sections[0].cards) assert.equal(card.grid_options.columns, 'full');
    return view.sections[0].cards;
  };
  const gridsOf = (view) => sectionOf(view).filter((card) => card.type === 'grid')
    .map((grid) => ({ query: grid.visibility[0].media_query, columns: grid.columns,
      square: grid.square, channels: grid.cards.map(cameraOf) }));
  const headingsOf = (view) => sectionOf(view).filter((card) => card.type === 'heading')
    .map((card) => [card.heading, card.icon]);

  test(`${language}: every camera card is live video, never a still`, () => {
    assert.ok(cameraCards.length >= CHANNELS.length);
    for (const card of cameraCards) {
      // The still card wraps a native one and shows the last picture only until the video opens.
      const kind = card.type === 'custom:camera-still-card' ? card.card : card.type;
      assert.ok(['picture-entity', 'picture-glance'].includes(kind), cameraOf(card));
      assert.equal(card.camera_view, 'live', cameraOf(card));
    }
  });

  test(`${language}: the mosaic shows all eight channels, split by area`, () => {
    const mosaic = byPath.get('cameras');
    assert.equal(headingsOf(mosaic).length, 2);
    assert.deepEqual(headingsOf(mosaic).map(([, icon]) => icon), ['mdi:road-variant', 'mdi:home-outline']);
    assert.deepEqual(gridsOf(mosaic), [
      { query: QD, columns: 3, square: false, channels: OUTSIDE },
      { query: QP, columns: 1, square: false, channels: OUTSIDE },
      { query: QD, columns: 5, square: false, channels: INSIDE },
      { query: QP, columns: 2, square: false, channels: INSIDE },
    ]);
  });

  test(`${language}: mosaic tiles carry the channel name beside the NVR label`, () => {
    for (const card of cameraCards.filter((c) => (c.card ?? c.type) === 'picture-glance')) {
      const channel = cameraOf(card).slice(-2);
      assert.equal(card.title, `${channel} ${NAMES[channel]}`);
      assert.deepEqual(card.entities, []);
      assert.equal(card.aspect_ratio, '16:9');
    }
  });

  test(`${language}: each tile opens its own channel and each subview returns to the mosaic`, () => {
    for (const card of cameraCards.filter((c) => cameraOf(c).startsWith('camera.cftv_0'))) {
      const channel = cameraOf(card).replace(/_hd$/, '').slice(-2);
      if (card.tap_action.action === 'navigate') {
        assert.equal(card.tap_action.navigation_path, `${base}/camera-${channel}`);
      }
      assert.equal(card.hold_action.action, 'more-info');
      // Holding a mosaic tile enlarges it in HD, with audio where the NVR sends it.
      if ((card.card ?? card.type) === 'picture-glance') assert.equal(card.hold_action.entity, `camera.cftv_${channel}_hd`);
    }
    for (const channel of CHANNELS) {
      const view = byPath.get(`camera-${channel}`);
      assert.ok(view, `subview camera-${channel}`);
      assert.equal(view.subview, true);
      assert.equal(view.type, 'panel');
      assert.equal(view.back_path, `${base}/cameras`);
      assert.equal(view.title, `${channel} ${NAMES[channel]}`);
      // One HD card per screen proportion, so the video fits without scrolling.
      const tiers = view.cards[0].cards;
      assert.deepEqual(tiers.map((tier) => tier.card.aspect_ratio), ['16:9', '2:1', '5:2', '3:1', '8:3']);
      for (const tier of tiers) {
        assert.equal(tier.conditions[0].condition, 'screen');
        assert.equal(tier.card.entity, `camera.cftv_${channel}_hd`);
        assert.equal(tier.card.show_name, false);
        assert.equal(tier.card.fit_mode, 'contain');
      }
    }
  });

  test(`${language}: area views split street and lot in every layout`, () => {
    const outside = byPath.get('outside');
    const inside = byPath.get('inside');
    assert.deepEqual(headingsOf(outside).map(([, icon]) => icon), ['mdi:road-variant']);
    assert.deepEqual(headingsOf(inside).map(([, icon]) => icon), ['mdi:home-outline']);
    assert.deepEqual(gridsOf(outside).map((g) => [g.query, g.columns]), [[Q3, 2], [Q4, 3], [QP, 1]]);
    assert.deepEqual(gridsOf(inside).map((g) => [g.query, g.columns]), [[Q3, 3], [Q4, 5], [QP, 1]]);
    for (const grid of gridsOf(outside)) assert.deepEqual(grid.channels, OUTSIDE);
    for (const grid of gridsOf(inside)) assert.deepEqual(grid.channels, INSIDE);
  });

  test(`${language}: recordings play one NVR hour of the chosen camera`, () => {
    const view = byPath.get('recordings');
    assert.equal(view.type, 'panel');
    const stack = view.cards[0].cards;
    assert.equal(stack[0].type, 'heading');
    const tiles = stack[1].card.cards;
    assert.deepEqual(tiles.map((tile) => [tile.type, tile.entity]), [
      ['tile', 'input_select.cftv_reproducao_camera'],
      ['tile', 'input_datetime.cftv_reproducao_inicio'],
      ['tile', 'input_boolean.cftv_reproducao_assistir'],
    ]);
    assert.deepEqual(stack[2].card.cards, tiles);
    const tiers = stack.slice(3);
    assert.deepEqual(tiers.map((tier) => tier.card.cards[0].card.aspect_ratio), ['16:9', '2:1', '9:4', '3:1', '7:2', '4:1']);
    for (const tier of tiers) {
      const [idle, ...players] = tier.card.cards;
      assert.equal(idle.conditions[0].state, 'off');
      // One player per camera: changing the camera recreates the stream.
      assert.deepEqual(players.map((p) => p.conditions[1].state), CHANNELS.map((ch) => `${ch} ${NAMES[ch]}`));
      for (const player of players) {
        assert.equal(player.conditions[0].state, 'on');
        assert.equal(player.card.entity, 'camera.cftv_reproducao');
        assert.equal(player.card.camera_view, 'live');
      }
    }
  });

  test(`${language}: no credential, address or stream URL reaches the dashboard`, () => {
    // The inline SVG placeholder carries only its XML namespace URL.
    const values = JSON.stringify(dashboard, (key, value) =>
      key === 'image' && typeof value === 'string' && value.startsWith('data:image/svg+xml,') ? 'data:' : value);
    assert.doesNotMatch(values, /rtsp:|https?:\/\/|192\.168\.|password|username|token|@/i);
  });
}

test('the English copy links only to English views', () => {
  assert.doesNotMatch(SOURCES.en.text, /\/house-cameras-pt\b/);
  assert.match(SOURCES.en.text, /back_path: \/house-cameras\/cameras/);
});
