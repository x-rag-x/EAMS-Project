'use strict';

// The Production / Development toggle: one component, and a hover text for every side in every state.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const T = require('../../public/js/shared/envToggle.shared');

const read = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');
const DEV = 'development';
const PROD = 'production';

describe('Environment toggle hover text', () => {
  it('says Production is special in every state', () => {
    for (const mode of [DEV, PROD]) assert.match(T.describe(PROD, mode, {}).title, /^Production is special/);
    assert.match(T.describe(PROD, DEV, { production: 'Drafts only.' }).title, /^Production is special/);
  });

  it('Development has its own text while Production is selected', () => {
    const fromProduction = T.describe(DEV, PROD, {});
    const inDevelopment = T.describe(DEV, DEV, {});
    assert.equal(fromProduction.state, 'available');
    assert.equal(inDevelopment.state, 'current');
    assert.notEqual(fromProduction.title, inDevelopment.title);
    assert.notEqual(fromProduction.body, inDevelopment.body);
  });

  it('no two states share a text', () => {
    const seen = [
      T.describe(PROD, PROD, {}), T.describe(PROD, DEV, {}), T.describe(PROD, DEV, { production: 'A' }),
      T.describe(DEV, DEV, {}), T.describe(DEV, PROD, {}), T.describe(DEV, PROD, { development: 'B' })
    ].map((d) => [d.title, d.body, d.foot].join('|'));
    assert.equal(new Set(seen).size, seen.length);
  });

  it('a locked side shows its reason and no "click" hint', () => {
    const locked = T.describe(DEV, PROD, { development: 'Your account cannot open drafts.' });
    assert.equal(locked.state, 'locked');
    assert.equal(locked.body, 'Your account cannot open drafts.');
    assert.equal(locked.foot, '');
  });

  it('the side you are on is never shown as locked', () => {
    assert.equal(T.describe(PROD, PROD, { production: 'x' }).state, 'current');
    assert.equal(T.describe(DEV, DEV, { development: 'x' }).state, 'current');
  });
});

describe('Environment toggle is the only one', () => {
  it('both pages load the shared component', () => {
    for (const page of ['public/timetable.html', 'public/export.html']) {
      const html = read(page);
      assert.match(html, /\/js\/shared\/envToggle\.shared\.js/, page);
      assert.match(html, /\/css\/envToggle\.css/, page);
      assert.match(html, /class="env-toggle-wrapper"/, page);
    }
  });

  it('no page keeps its own copy or an older locked look', () => {
    assert.doesNotMatch(read('public/timetable.html'), /pill-label/);
    assert.doesNotMatch(read('public/export.html'), /tt-export-env-select/);
    assert.doesNotMatch(read('public/js/pages/export.page.js'), /tt-export-env-select/);
    for (const css of ['public/css/timetable.css', 'public/css/timetable.weft.css']) {
      assert.doesNotMatch(read(css), /env-toggle-wrapper|pill-toggle/, css);
    }
  });
});
