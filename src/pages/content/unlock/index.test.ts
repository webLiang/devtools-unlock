import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';

// Execute the production IIFE in its own browser realm, including boot and rollback.
const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const closeWindows: Array<() => void> = [];

function createPage(options: { url?: string; html?: string } = {}) {
  const dom = new JSDOM(options.html ?? '<title>Video player</title><body><main>Player</main></body>', {
    url: options.url ?? 'https://player.example.test/watch',
    runScripts: 'outside-only',
  });
  const window = dom.window;
  const close = window.close.bind(window);
  closeWindows.push(close);
  const timers = new Map<
    number,
    { callback: string | ((...args: unknown[]) => unknown); delay: number; args: unknown[]; interval: boolean }
  >();
  let nextId = 1;
  window.setInterval = ((callback, delay, ...args) => {
    const id = nextId++;
    timers.set(id, { callback, delay, args, interval: true });
    return id;
  }) as typeof window.setInterval;
  window.setTimeout = ((callback, delay, ...args) => {
    const id = nextId++;
    timers.set(id, { callback, delay, args, interval: false });
    return id;
  }) as typeof window.setTimeout;
  window.clearInterval = window.clearTimeout = id => {
    timers.delete(id);
  };
  return {
    window,
    timers,
    inject: () => window.eval(source),
    callback: (text: string) => window.eval(`(${text})`),
    tick(id: number) {
      const timer = timers.get(id);
      if (!timer) throw new Error(`Missing timer ${id}`);
      if (!timer.interval) timers.delete(id);
      if (typeof timer.callback === 'string') window.eval(timer.callback);
      else timer.callback.apply(window, timer.args);
    },
  };
}

afterEach(() => {
  for (const close of closeWindows.splice(0)) close();
});

describe('Cloudflare compatibility', () => {
  it.each(['challenges.cloudflare.com', 'turnstile.challenges.cloudflare.com'])(
    'never touches APIs or schedules boot in an empty document on %s',
    host => {
      const page = createPage({ url: `https://${host}/` });
      page.window.document.documentElement.remove();
      const original = page.window.Function;
      page.inject();
      expect(page.window.Function).toBe(original);
      expect(page.window.__devtoolsUnlockInstalled).toBeUndefined();
      expect(page.window.__devtoolsUnlockPending).toBeUndefined();
      expect(page.timers.size).toBe(0);
    },
  );

  it('does not mistake a hostname suffix for the Cloudflare challenge origin', () => {
    const page = createPage({ url: 'https://challenges.cloudflare.com.example.test/' });
    page.inject();
    expect(page.window.__devtoolsUnlockInstalled).toBe(true);
  });

  it('installs normally on pages with Turnstile widgets and JavaScript Detections', () => {
    const page = createPage({
      html: `
      <title>Video player</title>
      <script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>
      <script src="/cdn-cgi/challenge-platform/h/g/jsd/oneshot"></script>
      <body><input name="cf-turnstile-response"><main>Player</main></body>
    `,
    });
    page.inject();
    expect(page.window.__devtoolsUnlockInstalled).toBe(true);
    expect(page.timers.size).toBe(0);
  });

  it('defers when only the challenge title has been parsed at document_start', async () => {
    const page = createPage();
    const window = page.window;
    const originalFunction = window.Function;
    window.document.documentElement.remove();
    page.inject();
    const html = window.document.createElement('html');
    const head = window.document.createElement('head');
    const title = window.document.createElement('title');
    title.textContent = 'Just a moment...';
    head.append(title);
    html.append(head);
    window.document.append(html);
    await Promise.resolve();
    expect(window.Function).toBe(originalFunction);
    expect(window.__devtoolsUnlockInstalled).toBeUndefined();
    expect(page.timers.size).toBe(1);
    window._cf_chl_opt = {};
    const body = window.document.createElement('body');
    body.innerHTML = '<form id="challenge-form"></form>';
    html.append(body);
    page.tick([...page.timers.keys()][0]);
    expect(window.Function).toBe(originalFunction);
    delete window._cf_chl_opt;
    title.textContent = 'Video player';
    body.replaceChildren();
    page.tick([...page.timers.keys()][0]);
    expect(window.__devtoolsUnlockInstalled).toBe(true);
  });

  it.each([
    '<title>Just a moment...</title><body><form id="challenge-form"></form></body>',
    '<title>Checking</title><script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script>',
  ])('defers on an actual interstitial and leaves hooks off after two minutes', html => {
    const page = createPage({ html });
    const originalFunction = page.window.Function;
    const originalTimeout = page.window.setTimeout;
    page.window.Date.now = () => 0;
    page.inject();
    page.inject();
    expect(page.timers.size).toBe(1);
    page.window.Date.now = () => 121000;
    page.tick([...page.timers.keys()][0]);
    expect(page.window.__devtoolsUnlockInstalled).toBeUndefined();
    expect(page.window.Function).toBe(originalFunction);
    expect(page.window.setTimeout).toBe(originalTimeout);
    expect(page.timers.size).toBe(1);
  });

  it('installs once when an in-document challenge ends', () => {
    const page = createPage();
    page.window._cf_chl_opt = {};
    page.inject();
    page.inject();
    expect(page.timers.size).toBe(1);
    delete page.window._cf_chl_opt;
    page.tick([...page.timers.keys()][0]);
    expect(page.window.__devtoolsUnlockInstalled).toBe(true);
    expect(page.window.__devtoolsUnlockPending).toBeUndefined();
    expect(page.timers.size).toBe(0);
  });

  it('cancels deferred installation when the user disables unlock during a challenge', () => {
    const page = createPage();
    page.window._cf_chl_opt = {};
    const originalFunction = page.window.Function;
    page.inject();
    expect(page.timers.size).toBe(1);
    page.window.__devtoolsUnlockOff();
    delete page.window._cf_chl_opt;
    expect(page.timers.size).toBe(0);
    expect(page.window.__devtoolsUnlockPending).toBeUndefined();
    expect(page.window.__devtoolsUnlockOff).toBeUndefined();
    expect(page.window.Function).toBe(originalFunction);
    page.inject();
    expect(page.window.__devtoolsUnlockInstalled).toBe(true);
  });

  it('deduplicates boot observers and fallback timers at document_start', () => {
    const page = createPage();
    page.window.document.documentElement.remove();
    page.inject();
    page.inject();
    expect(page.timers.size).toBe(1);
    page.tick([...page.timers.keys()][0]);
    expect(page.window.__devtoolsUnlockInstalled).toBe(true);
  });
});

describe('player timer compatibility', () => {
  it('preserves media checks, navigation, and obfuscated business callbacks at common delays', () => {
    const page = createPage();
    page.inject();
    const callbacks = [
      'function detectMediaSourceSupport() { return window.MediaSource; }',
      '() => u()',
      '() => { window.lastUrl = location.href; }',
      '() => { window.location.href = "/movie/next"; }',
      '() => window.location.reload()',
      '() => BB6R.qjOP(120)',
      '() => { r.v1i(); updatePlayer(); }',
      'function detector() { return detectCodec(); }',
      '() => { /* native code checkers */ clearLog(); }',
    ];
    for (const callback of callbacks) {
      const fn = page.callback(callback);
      const originalText = fn.toString();
      for (const delay of [1, 50, 100, 150, 200, 500, 1000]) {
        for (const method of ['setTimeout', 'setInterval']) {
          const id = page.window[method](fn, delay, 'player-argument');
          expect(id, `${method}(${callback}, ${delay})`).not.toBe(-1);
          expect(page.timers.get(id)?.args).toEqual(['player-argument']);
        }
      }
      expect(fn.toString()).toBe(originalText);
    }
  });

  it('still blocks explicit debugger probes and known detector loops', () => {
    const page = createPage();
    page.inject();
    const callbacks = [
      '() => { debugger; }',
      '() => { if (isDevToolOpened()) ondevtoolopen(); }',
      '() => this._detectLoop()',
      '() => { const timeLimit = 50; if (Date.now() > timeLimit) location.href = "https://www.baidu.com/"; }',
    ];
    for (const callback of callbacks) {
      expect(page.window.setInterval(page.callback(callback), 200)).toBe(-1);
      expect(page.window.setTimeout(page.callback(callback), 200)).toBe(-1);
    }
    expect(page.window.setTimeout('debugger', 7)).toBe(-1);
    expect(page.window.Function('debugger')()).toBeUndefined();
    expect(page.window.Function('return 6 * 7')()).toBe(42);
  });

  it('does not read Error.stack when a probe logs through console.debug', () => {
    const page = createPage();
    const originalDebug = page.window.console.debug;
    page.inject();
    let reads = 0;
    const error = new page.window.Error('probe');
    Object.defineProperty(error, 'stack', {
      configurable: true,
      get() {
        reads += 1;
        return 'stack';
      },
    });
    page.window.console.debug(error);
    page.window.console.log(error);
    page.window.console.debug = function readStack(value: { stack?: string }) {
      return value.stack;
    };
    page.window.console.debug(error);
    expect(reads).toBe(0);
    page.window.__devtoolsUnlockOff();
    expect(page.window.console.debug).toBe(originalDebug);
  });

  it('keeps the reported window size when a docked DevTools panel opens', () => {
    const page = createPage();
    const view = page.window;
    let innerW = 1200;
    const innerH = 800;
    let outerW = 1200;
    const outerH = 880;
    const define = (key: string, read: () => number) => {
      Object.defineProperty(view, key, { configurable: true, get: read });
    };
    define('innerWidth', () => innerW);
    define('innerHeight', () => innerH);
    define('outerWidth', () => outerW);
    define('outerHeight', () => outerH);
    page.inject();
    expect(view.innerWidth).toBe(1200);
    expect(view.outerWidth).toBe(1200);
    expect(view.innerHeight).toBe(800);
    expect(view.outerHeight).toBe(800);
    innerW = 1160;
    expect(view.innerWidth).toBe(1200);
    expect(view.outerWidth).toBe(1200);
    innerW = 780;
    expect(view.innerWidth).toBe(1200);
    expect(view.outerWidth).toBe(1200);
    innerW = 1000;
    outerW = 1000;
    expect(view.innerWidth).toBe(1000);
    expect(view.outerWidth).toBe(1000);
  });

  it('keeps focus while the tab is visible and hides the AV01 devtools latch', () => {
    const page = createPage();
    page.window.Document.prototype.hasFocus = () => false;
    page.window.document.cookie = '__v_m=1';
    page.window.sessionStorage.setItem('__v_rl', '123');
    page.inject();
    Object.defineProperty(page.window.Document.prototype, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    expect(page.window.document.hasFocus()).toBe(true);
    expect(page.window.document.cookie.includes('__v_m')).toBe(false);
    expect(page.window.sessionStorage.getItem('__v_rl')).toBeNull();
    page.window.sessionStorage.setItem('__v_rl', '456');
    page.window.document.cookie = '__v_m=again';
    page.window.document.cookie = 'preferredLanguage=ja';
    expect(page.window.sessionStorage.getItem('__v_rl')).toBeNull();
    expect(page.window.document.cookie.includes('__v_m')).toBe(false);
    expect(page.window.document.cookie).toContain('preferredLanguage=ja');
    page.window.__devtoolsUnlockOff();
    expect(page.window.document.hasFocus()).toBe(false);
  });

  it('removes the worker debugger timing probe and leaves other blobs unchanged', async () => {
    const page = createPage();
    const probe =
      "onmessage=()=>{const s=performance.now();debugger;postMessage(performance.now()-s)};postMessage('r')";
    const readBlob = (blob: Blob) =>
      new Promise<string>((resolve, reject) => {
        const reader = new page.window.FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
    page.inject();
    const rewritten = new page.window.Blob([probe]);
    const ordinary = new page.window.Blob(['keep debugger in notes']);
    expect(await readBlob(rewritten)).toBe(
      "onmessage=()=>{const s=performance.now();void 0;postMessage(performance.now()-s)};postMessage('r')",
    );
    expect(await readBlob(ordinary)).toBe('keep debugger in notes');
    page.window.__devtoolsUnlockOff();
    expect(await readBlob(new page.window.Blob([probe]))).toBe(probe);
  });

  it('retains the exact punishment callbacks in the checked-in site and e1-player fixtures', () => {
    const site = readFileSync(new URL('../../../../analysis/scripts-CbWe9mAN.js', import.meta.url), 'utf8');
    const player = readFileSync(new URL('../../../../analysis/anikai/e1-player.min.js', import.meta.url), 'utf8');
    const siteCallback = site.match(/J62V4f\((\(\)\s*=>\s*\{\s*r\.v1i\(\),\s*u\(\);\s*\}),\s*100\)/)?.[1];
    const playerCallback = player.match(
      /setTimeout\((\(\)=>\{window\[BB6R\.qjOP\(0\)\]\[BB6R\.qjOP\(8\)\]\(BB6R\.qjOP\(320\)\)\}),100\)/,
    )?.[1];
    expect(siteCallback).toBeTruthy();
    expect(playerCallback).toBeTruthy();
    const page = createPage();
    page.inject();
    expect(page.window.setTimeout(page.callback(siteCallback!), 100)).toBe(-1);
    expect(page.window.setTimeout(page.callback(playerCallback!), 100)).toBe(-1);
    expect(
      page.window.setTimeout(
        page.callback('() => { location.href = "https://theajack.github.io/disable-devtool/404.html"; }'),
        500,
      ),
    ).toBe(-1);
  });
});

describe('API and session storage compatibility', () => {
  it('provides a callable disable-devtool initializer without breaking page initialization', () => {
    const page = createPage();
    page.inject();
    expect(() =>
      page.window.eval(`
      DisableDevtool({ ondevtoolopen() { throw new Error('Must not run'); } });
      disableDevtool({ interval: 200 });
      window.playerInitialized = true;
    `),
    ).not.toThrow();
    expect(page.window.playerInitialized).toBe(true);
    expect(page.window.DisableDevtool.isDevToolOpened()).toBe(false);
    page.window.DisableDevtool = () => {
      throw new Error('Must not replace the trap');
    };
    expect(() => page.window.DisableDevtool({})).not.toThrow();
  });

  it('clears and blocks the session flag while preserving localStorage and borrowed method receivers', () => {
    const page = createPage();
    const window = page.window;
    const originalSetItem = window.Storage.prototype.setItem;
    window.sessionStorage.setItem('devtool', 'open');
    page.inject();
    expect(window.sessionStorage.getItem('devtool')).toBeNull();
    window.sessionStorage.setItem('devtool', 'open');
    expect(window.sessionStorage.getItem('devtool')).toBeNull();
    expect(window.sessionStorage.getItem('setItem')).toBeNull();
    window.sessionStorage.setItem('watch-position', '42');
    expect(window.sessionStorage.getItem('watch-position')).toBe('42');
    window.localStorage.setItem('devtool', 'open');
    expect(window.localStorage.getItem('devtool')).toBe('open');
    window.sessionStorage.setItem.call(window.localStorage, 'borrowed', 'ok');
    expect(window.localStorage.getItem('borrowed')).toBe('ok');
    expect(() => window.sessionStorage.setItem.call({}, 'key', 'value')).toThrow();
    window.__devtoolsUnlockOff();
    expect(window.Storage.prototype.setItem).toBe(originalSetItem);
    window.sessionStorage.setItem('devtool', 'open');
    expect(window.sessionStorage.getItem('devtool')).toBe('open');
  });

  it('continues installing in frames whose sessionStorage getter throws', () => {
    const page = createPage();
    Object.defineProperty(page.window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new page.window.DOMException('Storage is blocked', 'SecurityError');
      },
    });
    expect(page.inject).not.toThrow();
    expect(page.window.__devtoolsUnlockInstalled).toBe(true);
    expect(typeof page.window.DisableDevtool).toBe('function');
  });

  it('coerces storage arguments once in native order and preserves invalid-call errors', () => {
    const page = createPage();
    page.inject();
    const storage = page.window.sessionStorage;
    const conversions: string[] = [];
    const key = {
      toString() {
        conversions.push('key');
        return conversions.length === 1 ? 'first' : 'second';
      },
    };
    const value = {
      toString() {
        conversions.push('value');
        return 'position';
      },
    };
    storage.setItem(key, value);
    expect(conversions).toEqual(['key', 'value']);
    expect(storage.getItem('first')).toBe('position');
    expect(storage.getItem('second')).toBeNull();
    expect(() => storage.setItem(Symbol('key'), 'value')).toThrow();
    expect(() => storage.setItem('key', Symbol('value'))).toThrow();
    expect(() => storage.setItem('missing-value')).toThrow();
    storage.setItem({ toString: () => 'devtool' }, { toString: () => 'open' });
    expect(storage.getItem('devtool')).toBeNull();
    page.window.localStorage.setItem({ toString: () => 'devtool' }, { toString: () => 'open' });
    expect(page.window.localStorage.getItem('devtool')).toBe('open');
  });

  it('restores DOM setters and preexisting detector APIs when disabled', () => {
    const page = createPage();
    const window = page.window;
    const originalInnerHTML = Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML');
    const oldApi = () => 'original';
    const oldDetector = { launch: () => 'original' };
    const oldFormatters = [];
    window.DisableDevtool = oldApi;
    window.devtoolsDetector = oldDetector;
    window.devtoolsFormatters = oldFormatters;
    page.inject();
    window.__devtoolsUnlockOff();
    expect(Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML')).toEqual(originalInnerHTML);
    expect(window.DisableDevtool).toBe(oldApi);
    expect(window.devtoolsDetector).toBe(oldDetector);
    expect(window.devtoolsFormatters).toBe(oldFormatters);
    expect(Object.hasOwn(window, 'disableDevtool')).toBe(false);
    window.document.body.innerHTML = '';
    expect(window.document.body.innerHTML).toBe('');
    page.inject();
    expect(window.__devtoolsUnlockInstalled).toBe(true);
  });
});

describe('NEPU onload profile', () => {
  function assignFromScript(page: ReturnType<typeof createPage>, src: string, handler: () => void) {
    const script = page.window.document.createElement('script');
    script.src = src;
    Object.defineProperty(page.window.document, 'currentScript', { configurable: true, value: script });
    page.window.onload = handler;
    delete page.window.document.currentScript;
  }

  it('blocks only the audited same-origin bap.js assignment and restores native onload on disable', () => {
    const page = createPage({ url: 'https://nepu.xn--6frz82g/movie/example' });
    const originalDescriptor = Object.getOwnPropertyDescriptor(page.window, 'onload');
    const playerHandler = () => {};
    page.window.onload = playerHandler;
    page.inject();
    const antiDebugHandler = () => {
      throw new Error('The direct debugger probe must not run');
    };
    assignFromScript(page, 'https://nepu.xn--6frz82g/requirements/bap.js', antiDebugHandler);
    expect(page.window.onload).toBe(playerHandler);
    const nextPlayerHandler = () => {};
    assignFromScript(page, 'https://nepu.xn--6frz82g/requirements/player.js', nextPlayerHandler);
    expect(page.window.onload).toBe(nextPlayerHandler);
    const crossOriginHandler = () => {};
    assignFromScript(page, 'https://cdn.example.test/requirements/bap.js', crossOriginHandler);
    expect(page.window.onload).toBe(crossOriginHandler);
    const ordinaryHandler = () => {};
    page.window.onload = ordinaryHandler;
    expect(page.window.onload).toBe(ordinaryHandler);
    page.window.__devtoolsUnlockOff();
    expect(Object.getOwnPropertyDescriptor(page.window, 'onload')).toEqual(originalDescriptor);
    assignFromScript(page, 'https://nepu.xn--6frz82g/requirements/bap.js', antiDebugHandler);
    expect(page.window.onload).toBe(antiDebugHandler);
  });

  it('preserves the same script path on other sites', () => {
    const page = createPage();
    const originalDescriptor = Object.getOwnPropertyDescriptor(page.window, 'onload');
    page.inject();
    const handler = () => {};
    assignFromScript(page, 'https://player.example.test/requirements/bap.js', handler);
    expect(page.window.onload).toBe(handler);
    expect(Object.getOwnPropertyDescriptor(page.window, 'onload')).toEqual(originalDescriptor);
  });
});
