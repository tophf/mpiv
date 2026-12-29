'use strict';

global.PREFIX = 'mpiv-';

const assert = require('node:assert/strict');
const {build} = require('esbuild');
const path = require('node:path');
const {before, test} = require('node:test');
const vm = require('node:vm');

let source;
before(async () => {
  source = (await build({
    absWorkingDir: path.resolve(__dirname, '..'),
    entryPoints: [__dirname + '/flickr.mock.mjs'],
    bundle: true, format: 'iife', globalName: 'api', write: false,
    define: {
      PREFIX: '"mpiv-"',
    },
  })).outputFiles[0].text;
});

const PHOTO = 'https://www.flickr.com/photos/pv9007/55679057618/';
const FILE = 'https://live.staticflickr.com/65535/55679057618_62de8fd693';
const THUMB = FILE + '_z.jpg';
const LARGE = FILE + '_b.jpg';

// Small DOM doubles keep the rule tests runnable without a browser or dependencies.
function element(tag, props = {}, children = []) {
  const el = {
    tagName: tag.toUpperCase(), children, dataset: {}, ...props,
    matches(selector) {
      return selector.split(',').some(part => {
        const [, t, cls, attr, incl, val] =
          part.trim().match(/^([a-z]*)?(?:\.([\w-]+))?(?:\[(\w+)(?:(\*)?="(.+)")?\])?$/i) || [];
        return (!!t || !!cls || !!attr) &&
          (!t || this.tagName === t.toUpperCase()) &&
          (!cls || (this.className || '').split(' ').includes(cls)) &&
          (!attr || (val ? (incl ? String(this[attr]).includes(val) : this[attr] === val) :
            this[attr]));
      });
    },
    closest(selector) {
      return this.matches(selector) ? this : this.parentElement?.closest(selector) || null;
    },
    querySelectorAll(selector) {
      return this.children.flatMap(child => [
        ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector),
      ]);
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getAttribute(name) { return props[name] ?? null; },
  };
  children.forEach(child => { child.parentElement = el; });
  return el;
}

function setup(hostname = 'www.flickr.com', path = '/') {
  const pageWindow = {};
  const context = vm.createContext({
    console, URL, URLSearchParams, performance,
    window: pageWindow, top: pageWindow,
    document: element('html'), CSS: {supports: () => false},
    GM: {
      info: {script: {}},
      getValue() {},
      setValue() {},
      openInTab() {},
      setClipboard() {},
      xmlHttpRequest() {},
    },
    location: new URL('https://' + hostname + path), isSecureContext: true,
  });
  vm.runInContext(source, context);
  const {api} = context;
  api.setAi({rule: {}});
  api.setCfg({hosts: [], xhr: true});
  api.setNonce('');
  api.Ruler.init();
  return api;
}

test('Flickr size candidates upgrade thumbnails but leave large sizes and avatars alone', () => {
  const {Rules} = setup();
  assert.deepEqual([...Rules.flickrLargerUrls(THUMB)], [LARGE, FILE + '_c.jpg', THUMB]);
  assert.deepEqual([...Rules.flickrLargerUrls(FILE + '.jpg')],
    [LARGE, FILE + '_c.jpg', FILE + '.jpg']);
  assert.equal(Rules.flickrLargerUrls(LARGE), false);
  assert.equal(Rules.flickrLargerUrls(FILE + '_o.jpg'), false);
  const buddy = 'https://live.staticflickr.com/1668/buddyicons/74399113@N07_r.jpg';
  assert.equal(Rules.flickrLargerUrls(buddy), false);
  assert.equal(Rules.flickrLargerUrls(''), false);
  assert.equal(Rules.flickrLargerUrls(undefined), false);
});

test('photo links normalize to the photo page and resolve its og:image', () => {
  const api = setup('example.org');
  const {RuleMatcher, Ruler} = api;
  for (const href of [PHOTO, PHOTO + 'sizes/l/', PHOTO + 'in/photostream/']) {
    const info = RuleMatcher.adaptiveFind(element('a', {href}));
    assert.equal(info.url, PHOTO, href);
    assert.equal(info.rule.q, 'meta[property="og:image"]');
  }
  const nsid = RuleMatcher.adaptiveFind(element('a', {
    href: 'https://www.flickr.com/photos/74399113@N07/55679057618/',
  }));
  assert.equal(nsid.url, 'https://www.flickr.com/photos/74399113@N07/55679057618/');
  assert.equal(RuleMatcher.adaptiveFind(element('a', {
    href: 'https://www.flickr.com/photos/pv9007/',
  })), undefined);
  api.setAi({rule: nsid.rule, node: element('a', {})});
  const doc = element('html', {}, [
    element('meta', {property: 'og:image', content: LARGE}),
  ]);
  assert.equal(Ruler.runQ('', doc, PHOTO), LARGE);
});

test('embedded Flickr images anywhere upgrade to the large size with fallbacks', () => {
  const {RuleMatcher} = setup('example.org');
  const info = RuleMatcher.adaptiveFind(element('img', {src: THUMB}));
  assert.equal(info.url, LARGE);
  assert.deepEqual([...info.urls], [FILE + '_c.jpg', THUMB]);
  for (const src of [LARGE, FILE + '_o.jpg']) {
    const plain = RuleMatcher.adaptiveFind(element('img', {src}));
    assert.equal(plain.url, src);
    assert.deepEqual({...plain.rule}, {});
  }
});

test('Flickr listing tiles resolve their image, including the hover overlay', () => {
  const {RuleMatcher} = setup();
  const img = element('img', {src: THUMB});
  element('div', {className: 'photo-list-photo-container'}, [img]);
  assert.equal(RuleMatcher.adaptiveFind(img).url, LARGE);
  const tileImg = element('img', {src: THUMB});
  const overlay = element('div', {className: 'interaction-view'});
  element('div', {className: 'photo-list-photo-container'}, [tileImg, overlay]);
  assert.equal(RuleMatcher.adaptiveFind(overlay).url, LARGE);
});

test('the photo page zoom overlay resolves the main photo', () => {
  const {RuleMatcher} = setup('www.flickr.com', '/photos/pv9007/55679057618/');
  const img = element('img', {className: 'main-photo', src: FILE + '.jpg'});
  const zoom = element('div', {className: 'view zoom-view'});
  const facade = element('span', {className: 'facade-of-protection-neue'}, [zoom]);
  element('div', {className: 'photo-well-media-scrappy-view'}, [facade, img]);
  assert.equal(RuleMatcher.adaptiveFind(zoom).url, LARGE);
  assert.equal(RuleMatcher.adaptiveFind(img).url, LARGE);
});

test('buddy icons on Flickr are not upgraded', () => {
  const {RuleMatcher} = setup();
  const src = 'https://live.staticflickr.com/1668/buddyicons/74399113@N07_r.jpg';
  assert.equal(RuleMatcher.adaptiveFind(element('img', {src})).url, src);
});
