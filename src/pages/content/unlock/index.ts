// @ts-nocheck — MAIN-world unlock: patches page globals; keep as a single IIFE with no imports.
/**
 * DevTools Unlock — MAIN world injection
 *
 * Targets critical paths in scripts-CbWe9mAN.js / core.bundle.js:
 * 1. Startup check: setInterval/setTimeout/addEventListener.toString() without native code → ca()
 * 2. ca() → sa() clears body/documentElement.innerHTML → location.reload() after 100ms
 * 3. disable-devtool poll interval=200ms (not only 500)
 * 4. ondevtoolopen → same wipe + history.back / 404 redirect
 * 5. core.bundle: Function('debugger') timing + devtoolsFormatters + sessionStorage.devtool
 * 6. MacCMS / 短视: setInterval(loop, 1) + literal debugger → dump to baidu.com/
 *
 * Cloudflare note: Managed Challenge / Turnstile integrity checks fail if we patch
 * Function/console/navigation on the interstitial, or inject into challenges.cloudflare.com.
 * Skip install while a CF challenge is active; allow reload/navigation during challenge.
 */
(function devtoolsUnlock() {
  'use strict';

  const TAG = '[devtools-unlock]';
  // executeScript({ allFrames: true }) does not apply registered excludeMatches.
  // Check the origin before reading DOM or touching any page APIs.
  if (/(^|\.)challenges\.cloudflare\.com\.?$/i.test(location.hostname)) {
    return;
  }
  if (window.__devtoolsUnlockInstalled || window.__devtoolsUnlockPending) {
    return;
  }
  const pending = { timer: undefined, observer: undefined, cancelled: false };
  window.__devtoolsUnlockPending = pending;

  function stopBootResources() {
    if (pending.timer !== undefined) {
      clearInterval(pending.timer);
      pending.timer = undefined;
    }
    if (pending.observer) {
      pending.observer.disconnect();
      pending.observer = undefined;
    }
  }

  function clearPendingBoot() {
    stopBootResources();
    if (window.__devtoolsUnlockPending === pending) {
      delete window.__devtoolsUnlockPending;
    }
    if (window.__devtoolsUnlockOff === cancelPendingUnlock) {
      delete window.__devtoolsUnlockOff;
    }
  }

  function cancelPendingUnlock() {
    pending.cancelled = true;
    clearPendingBoot();
  }

  // Disabling the extension must also cancel hooks deferred by a challenge.
  window.__devtoolsUnlockOff = cancelPendingUnlock;

  /** CF interstitial title patterns (multi-locale). */
  const CF_TITLE_RE =
    /^\s*(?:just a moment|请稍候|checking your browser|um momento|un momento|bitte warten|veuillez patienter|대기|少々お待ち|ожидание)(?:\.{1,3}|…)?\s*$/i;

  /** Whether this document looks like an active Cloudflare challenge page. */
  function isCloudflareChallengePage() {
    try {
      if (typeof window._cf_chl_opt === 'object' && window._cf_chl_opt) {
        return true;
      }
      // The title is parsed before the challenge script and body at document_start.
      if (CF_TITLE_RE.test(document.title || '')) {
        return true;
      }
      if (/\/cdn-cgi\/challenge-platform\//i.test(location.pathname || '')) {
        return true;
      }
      const scripts = document.getElementsByTagName('script');
      for (let i = 0; i < scripts.length; i++) {
        const src = scripts[i].src || '';
        // Turnstile widgets and /jsd scripts also appear on normal application pages.
        if (/\/cdn-cgi\/challenge-platform\/[^?#]*\/orchestrate\/(?:chl_page|managed|jsch)(?:[/?#]|$)/i.test(src)) {
          return true;
        }
      }
      if (
        document.getElementById('challenge-form') ||
        document.getElementById('challenge-running') ||
        document.querySelector('.cf-browser-verification, #cf-challenge-running')
      ) {
        return true;
      }
    } catch (e) {
      // ignore
    }
    return false;
  }

  /**
   * Boot: never hook during CF challenge (page usually full-reloads after pass).
   * On normal pages install immediately so anti-devtools cannot win the race.
   */
  function boot() {
    if (isCloudflareChallengePage()) {
      console.warn(TAG, 'Cloudflare challenge detected — deferring unlock hooks');
      waitForChallengeEndThenInstall();
      return;
    }
    installUnlock();
  }

  /** Poll until the interstitial is gone. A slow challenge must never force hooks on. */
  function waitForChallengeEndThenInstall() {
    pending.timer = setInterval(function unlockCfWaitTick() {
      if (!isCloudflareChallengePage()) {
        installUnlock();
        return;
      }
    }, 300);
  }

  /**
   * Decide when to boot. Prefer earliest install on normal pages.
   * Only wait for head markers when the document is still empty (true document_start).
   * Do not key off document.head — Chromium often creates an empty <head> before title/scripts.
   */
  function scheduleBoot() {
    if (isCloudflareChallengePage()) {
      boot();
      return;
    }
    // Enough distinctive DOM to decide this is not a blank document_start shell.
    if (document.title || document.getElementsByTagName('script').length || document.body) {
      boot();
      return;
    }

    let booted = false;
    const mo = new MutationObserver(function unlockCfEarlyObserve() {
      if (
        isCloudflareChallengePage() ||
        document.title ||
        document.getElementsByTagName('script').length ||
        document.body
      ) {
        tryBootOnce();
      }
    });
    pending.observer = mo;

    function tryBootOnce() {
      if (booted || pending.cancelled || window.__devtoolsUnlockInstalled) {
        return;
      }
      booted = true;
      stopBootResources();
      try {
        mo.disconnect();
      } catch (e) {
        // ignore
      }
      boot();
    }

    try {
      mo.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
      });
    } catch (e) {
      boot();
      return;
    }
    // Do NOT install in queueMicrotask: it often runs before <title>/CF markers are parsed
    // and would hook the interstitial. Fallback only after a short delay.
    pending.timer = setTimeout(function unlockCfBootFallback() {
      if (!booted) {
        tryBootOnce();
      }
    }, 50);
  }

  /** Install all anti-devtools hooks (idempotent via __devtoolsUnlockInstalled). */
  function installUnlock() {
    if (pending.cancelled || window.__devtoolsUnlockInstalled) {
      return;
    }
    clearPendingBoot();
    window.__devtoolsUnlockInstalled = true;

    let sessionStore;
    try {
      sessionStore = window.sessionStorage;
    } catch (e) {
      // Sandboxed frames and blocked storage must not prevent the other hooks.
    }
    const storageProto = window.Storage && window.Storage.prototype;

    /**
     * Window size accessors live on the prototype in Chromium.
     * @param {string} key
     */
    function sizeDescriptor(key) {
      let obj = window;
      while (obj) {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (desc) {
          return desc;
        }
        obj = Object.getPrototypeOf(obj);
      }
      return undefined;
    }

    /**
     * Read a size through the descriptor captured before our own getters.
     * @param {PropertyDescriptor|undefined} desc
     * @param {number} fallback
     */
    function readSize(desc, fallback) {
      try {
        if (desc && typeof desc.get === 'function') {
          return desc.get.call(window);
        }
        if (desc && 'value' in desc && typeof desc.value === 'number') {
          return desc.value;
        }
      } catch (e) {
        // A cross-origin frame can throw when the native getter runs.
      }
      return fallback;
    }

    const saved = {
      innerWDesc: sizeDescriptor('innerWidth'),
      innerHDesc: sizeDescriptor('innerHeight'),
      outerWDesc: sizeDescriptor('outerWidth'),
      outerHDesc: sizeDescriptor('outerHeight'),
      innerWOwn: Object.prototype.hasOwnProperty.call(window, 'innerWidth'),
      innerHOwn: Object.prototype.hasOwnProperty.call(window, 'innerHeight'),
      outerWOwn: Object.prototype.hasOwnProperty.call(window, 'outerWidth'),
      outerHOwn: Object.prototype.hasOwnProperty.call(window, 'outerHeight'),
      fnToString: Function.prototype.toString,
      dateToString: Date.prototype.toString,
      regToString: RegExp.prototype.toString,
      Function: window.Function,
      fnConstructor: Function.prototype.constructor,
      setInterval: window.setInterval,
      setTimeout: window.setTimeout,
      addEventListener: window.EventTarget.prototype.addEventListener,
      locationHrefDesc: Object.getOwnPropertyDescriptor(window.Location.prototype, 'href'),
      locationAssign: window.Location.prototype.assign,
      locationReplace: window.Location.prototype.replace,
      locationReload: window.Location.prototype.reload,
      historyBack: window.history.back,
      historyGo: window.history.go,
      windowOpen: window.open,
      windowClose: window.close,
      windowStop: window.stop,
      Blob: window.Blob,
      consoleLog: console.log,
      consoleDebug: console.debug,
      consoleTable: console.table,
      consoleClear: console.clear,
      storageSetItemDesc: storageProto && Object.getOwnPropertyDescriptor(storageProto, 'setItem'),
      sessionGetItem: storageProto && storageProto.getItem,
      sessionRemoveItem: storageProto && storageProto.removeItem,
      docInnerHTMLDesc: Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'),
      docInnerTextDesc: Object.getOwnPropertyDescriptor(Element.prototype, 'innerText'),
      devtoolsFormattersDesc: Object.getOwnPropertyDescriptor(window, 'devtoolsFormatters'),
      disableDevtoolDesc: Object.getOwnPropertyDescriptor(window, 'disableDevtool'),
      DisableDevtoolDesc: Object.getOwnPropertyDescriptor(window, 'DisableDevtool'),
      devtoolsDetectorDesc: Object.getOwnPropertyDescriptor(window, 'devtoolsDetector'),
      windowOnloadDesc: Object.getOwnPropertyDescriptor(window, 'onload'),
    };

    const snap = {
      innerW: window.innerWidth,
      innerH: window.innerHeight,
    };
    // Browser chrome (toolbar, scrollbar) is part of the gap before DevTools docks.
    const baseGap = {
      w: readSize(saved.outerWDesc, window.outerWidth) - readSize(saved.innerWDesc, window.innerWidth),
      h: readSize(saved.outerHDesc, window.outerHeight) - readSize(saved.innerHDesc, window.innerHeight),
    };

    const BLOCK_URL_RE = /theajack\.github\.io\/disable-devtool|disable-devtool\/404\.html/i;

    /**
     * JS-assigned dumps used by MacCMS / 太乙播放器 security.js.
     * Only homepage paths so search/share URLs still work.
     */
    const PUNISH_DUMP_HOST_RE = /(^|\.)(baidu\.com|google\.com)$/i;

    const NATIVE_MARK = 'native code';

    /** Make wrapped functions look native via toString to avoid startup tamper checks calling ca(). */
    function mimicNative(fn, ref) {
      const refFn = ref || fn;
      fn.toString = function mimicNativeToString() {
        try {
          return saved.fnToString.call(refFn);
        } catch (e) {
          return 'function () { [' + NATIVE_MARK + '] }';
        }
      };
      return fn;
    }

    /** Whether CF challenge is active — navigation/reload must stay unblocked. */
    function allowCloudflareNavigation() {
      return isCloudflareChallengePage();
    }

    /**
     * Read timer callback source. String timers (setInterval("debugger", 1)) are included.
     * @param {Function|string|*} fn
     * @returns {string}
     */
    function getTimerCallbackText(fn) {
      if (typeof fn === 'string') {
        return fn;
      }
      if (typeof fn !== 'function') {
        return '';
      }
      try {
        return saved.fnToString.call(fn);
      } catch (e) {
        return '';
      }
    }

    /**
     * Whether this timer looks like a disable-devtool / anti-debug poll.
     * Must catch MacCMS / 短视 theme loops: setInterval(loop, 1) + literal debugger
     * then $(location).attr('href', 'https://www.baidu.com/'). Delay is often 1ms,
     * which the old 100/150/200/500/1000 allow-list missed.
     */
    function isDevToolTimer(fn, delay) {
      const fnText = getTimerCallbackText(fn);
      if (!fnText) {
        return false;
      }
      // Literal debugger timing: any delay. CDP/DevTools makes this exceed timeLimit.
      if (/\bdebugger\b/i.test(fnText)) {
        return true;
      }
      // MacCMS dump-to-baidu detector even if debugger is hidden behind another call.
      if (/timeLimit/i.test(fnText) && /baidu\.com/i.test(fnText)) {
        return true;
      }
      if (
        delay !== 1 &&
        delay !== 50 &&
        delay !== 100 &&
        delay !== 150 &&
        delay !== 200 &&
        delay !== 500 &&
        delay !== 1000
      ) {
        return false;
      }
      // Match anti-devtools APIs, not generic media feature detection or obfuscator names.
      return /\b(?:isDevToolOpened|ondevtoolopen|DevToolOpen|clearDevTool|markDevTool|f3w5S8C|_detectLoop|devtoolsFormatters|devtoolsDetector|WJwgqCmf)\b/i.test(
        fnText,
      );
    }

    /**
     * Intercept Function('debugger') / fn.constructor('debugger') timing probes.
     * core.bundle debuggerChecker and _0x4b3633() use this path:
     * with DevTools open, debugger pauses and elapsed ≥100ms means "open".
     */
    function installDebuggerMask() {
      const NativeFunction = saved.Function;

      function PatchedFunction() {
        const args = Array.prototype.slice.call(arguments);
        try {
          const body = args.length ? String(args[args.length - 1]) : '';
          // Also catch Function('debugger;//'+Date.now()) used to defeat "Never pause here"
          // (each unique source is a new VM file; ignore-once never sticks).
          if (/^\s*debugger\b/.test(body) && body.length < 120) {
            return function unlockNoopDebugger() {};
          }
        } catch (e) {
          // ignore
        }
        return NativeFunction.apply(this, args);
      }

      PatchedFunction.prototype = NativeFunction.prototype;
      try {
        Object.defineProperty(PatchedFunction, 'prototype', {
          configurable: false,
          writable: false,
          value: NativeFunction.prototype,
        });
      } catch (e) {
        // ignore
      }
      mimicNative(PatchedFunction, NativeFunction);

      try {
        window.Function = PatchedFunction;
      } catch (e) {
        // ignore
      }
      try {
        Function.prototype.constructor = PatchedFunction;
      } catch (e) {
        // ignore
      }
    }

    /**
     * Clear sessionStorage.devtool=open written by core.bundle,
     * and block writing it again so one hit does not punish every reload.
     */
    function installSessionDevtoolGuard() {
      if (!sessionStore || !saved.storageSetItemDesc) {
        return;
      }
      try {
        if (saved.sessionGetItem.call(sessionStore, 'devtool') === 'open') {
          saved.sessionRemoveItem.call(sessionStore, 'devtool');
          console.warn(TAG, 'cleared sessionStorage.devtool');
        }
        // AV01 stores a timestamp here for a few seconds after a hit.
        if (saved.sessionGetItem.call(sessionStore, '__v_rl') != null) {
          saved.sessionRemoveItem.call(sessionStore, '__v_rl');
          console.warn(TAG, 'cleared sessionStorage devtools latch');
        }
      } catch (e) {
        // ignore
      }

      try {
        // Assigning sessionStorage.setItem writes a storage entry in some browsers.
        // Patch the shared method while keeping localStorage and borrowed calls intact.
        const original = saved.storageSetItemDesc.value;
        Object.defineProperty(storageProto, 'setItem', {
          ...saved.storageSetItemDesc,
          value: mimicNative(function unlockSessionSetItem(key, value) {
            if (this !== sessionStore || arguments.length < 2 || typeof key === 'symbol' || typeof value === 'symbol') {
              return original.apply(this, arguments);
            }
            // Coerce once, in native argument order; conversion can have side effects.
            const storageKey = String(key);
            const storageValue = String(value);
            if (storageKey === 'devtool' && storageValue === 'open') {
              console.warn(TAG, 'blocked sessionStorage.devtool=open');
              return;
            }
            if (storageKey === '__v_rl') {
              console.warn(TAG, 'blocked sessionStorage devtools latch');
              return;
            }
            return original.call(this, storageKey, storageValue);
          }, original),
        });
      } catch (e) {
        // ignore
      }
    }

    /**
     * Guard window.devtoolsFormatters: with DevTools + Custom Formatters on,
     * header() runs and core.bundle's DevtoolsFormatters checker latches on that.
     * Sites may assign an array or push onto an existing one; neutralize header in both cases.
     */
    function installDevtoolsFormattersGuard() {
      const store = [];

      /** Null out formatter.header to remove probe side effects. */
      function neutralizeFormatters(list) {
        if (!Array.isArray(list)) {
          return;
        }
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (item && typeof item.header === 'function') {
            item.header = function unlockFormatterHeader() {
              return null;
            };
          }
        }
      }

      store.push = function unlockFormattersPush() {
        const items = Array.prototype.slice.call(arguments);
        neutralizeFormatters(items);
        return Array.prototype.push.apply(store, items);
      };

      try {
        Object.defineProperty(window, 'devtoolsFormatters', {
          configurable: true,
          enumerable: true,
          get() {
            return store;
          },
          set(value) {
            store.length = 0;
            if (Array.isArray(value)) {
              neutralizeFormatters(value);
              Array.prototype.push.apply(store, value);
            }
          },
        });
      } catch (e) {
        // ignore
      }
    }

    /** Whether this short-delay timer looks like a ca() / e1-player penalty navigation. */
    function isReloadTimer(fn, delay) {
      const fnText = getTimerCallbackText(fn);
      if (!fnText) {
        return false;
      }
      if (/\bdebugger\b/i.test(fnText)) {
        return true;
      }
      if (delay !== 1 && delay !== 50 && delay !== 100 && delay !== 500) {
        return false;
      }
      if (BLOCK_URL_RE.test(fnText)) {
        return true;
      }
      // These exact punishment callbacks are preserved in analysis/ fixtures.
      // BB6R/qjOP also name ordinary player code, so those names alone are insufficient.
      return (
        (fnText.length < 160 && /\b\w+\.(?:v1i|A7u)\s*\(\s*\)\s*[,;]\s*u\s*\(\s*\)/.test(fnText)) ||
        /\bwindow\s*\[\s*BB6R\.qjOP\s*\(\s*0\s*\)\s*\]\s*\[\s*BB6R\.qjOP\s*\(\s*8\s*\)\s*\]\s*\(\s*BB6R\.qjOP\s*\(\s*320\s*\)\s*\)/.test(
          fnText,
        )
      );
    }

    /**
     * Whether a JS navigation is an anti-debug punishment
     * (disable-devtool 404, or baidu/google homepage dump).
     * User-clicked search/share links are not affected.
     */
    function isBlockedNavigation(url) {
      if (!url) {
        return false;
      }
      const raw = String(url);
      if (BLOCK_URL_RE.test(raw)) {
        return true;
      }
      try {
        const dest = new URL(raw, location.href);
        if (!PUNISH_DUMP_HOST_RE.test(dest.hostname)) {
          return false;
        }
        if (PUNISH_DUMP_HOST_RE.test(location.hostname)) {
          return false;
        }
        const path = dest.pathname || '/';
        return path === '/' || path === '';
      } catch (e) {
        return false;
      }
    }

    function isRootNode(el) {
      return (
        el === document.documentElement ||
        el === document.body ||
        (el && (el.tagName === 'HTML' || el.tagName === 'BODY'))
      );
    }

    /**
     * Docked DevTools shrinks innerWidth/innerHeight while outer stays put.
     * AV01 stores the first outer size and treats a later shrink of inner
     * size as DevTools. Report the content box with that extra gap removed,
     * and keep outer equal to the reported inner size.
     * @returns {{w: number, h: number}}
     */
    function reportedViewport() {
      const outerW = readSize(saved.outerWDesc, snap.innerW);
      const outerH = readSize(saved.outerHDesc, snap.innerH);
      const innerW = readSize(saved.innerWDesc, snap.innerW);
      const innerH = readSize(saved.innerHDesc, snap.innerH);
      // AV01 treats an extra gap above 16px as a docked panel. Mask from that point.
      const DOCKED_GAP = 16;
      const extraW = outerW - innerW - baseGap.w;
      const extraH = outerH - innerH - baseGap.h;
      return {
        w: extraW > DOCKED_GAP ? outerW - baseGap.w : innerW,
        h: extraH > DOCKED_GAP ? outerH - baseGap.h : innerH,
      };
    }

    /** Hide a docked DevTools panel from both inner and outer window size. */
    function installViewportMask() {
      const size = reportedViewport();
      snap.innerW = size.w;
      snap.innerH = size.h;

      function defineSize(key, axis) {
        try {
          Object.defineProperty(window, key, {
            configurable: true,
            get() {
              const next = reportedViewport();
              snap.innerW = next.w;
              snap.innerH = next.h;
              return axis === 'w' ? next.w : next.h;
            },
          });
        } catch (e) {
          // A non-configurable size property has to stay native.
        }
      }

      defineSize('innerWidth', 'w');
      defineSize('innerHeight', 'h');
      defineSize('outerWidth', 'w');
      defineSize('outerHeight', 'h');
    }

    function installConsoleMask() {
      const names = [
        'log',
        'warn',
        'error',
        'info',
        'debug',
        'trace',
        'table',
        'clear',
        'dir',
        'dirxml',
        'group',
        'groupCollapsed',
        'groupEnd',
        'time',
        'timeEnd',
        'count',
        'assert',
        'profile',
        'profileEnd',
      ];

      for (let i = 0; i < names.length; i++) {
        const key = names[i];
        if (typeof console[key] !== 'function') {
          console[key] = function noop() {};
        }
        try {
          Object.defineProperty(console, key, {
            configurable: true,
            enumerable: true,
            writable: true,
            value: console[key],
          });
        } catch (e) {
          // ignore
        }
      }
    }

    function installNativeToStringMask() {
      const origFnToString = saved.fnToString;

      /**
       * Only disguise hooked APIs themselves (mimicNative covers instances).
       * Do not rewrite arbitrary page functions' toString to [native code]:
       * client.js / e1-player use function.toString() source as a decrypt key (vhpi(sEpq.toString()));
       * wrong key → bootstrap marks tampered → YppH / qjOP undefined → slPz errors.
       */
      Function.prototype.toString = function patchedFnToString() {
        if (this === patchedFnToString) {
          return 'function toString() { [' + NATIVE_MARK + '] }';
        }
        try {
          return origFnToString.call(this);
        } catch (e) {
          return 'function () { [' + NATIVE_MARK + '] }';
        }
      };

      Date.prototype.toString = function patchedDateToString() {
        try {
          return saved.dateToString.call(this);
        } catch (e) {
          return '[object Date]';
        }
      };

      RegExp.prototype.toString = function patchedRegToString() {
        try {
          return saved.regToString.call(this);
        } catch (e) {
          return '/./';
        }
      };
    }

    /**
     * Silence console methods that anti-debug probes use as side channels.
     * AV01 calls console.debug with an Error whose stack getter counts reads.
     * Opening DevTools can assign a wrapper back onto these methods; a setter
     * keeps the noop in place. The noop must not touch its arguments.
     */
    function installConsoleTimingMask() {
      const methods = [
        ['log', function unlockConsoleLog() {}],
        ['debug', function unlockConsoleDebug() {}],
        ['table', function unlockConsoleTable() {}],
        ['clear', function unlockConsoleClear() {}],
      ];
      for (let i = 0; i < methods.length; i++) {
        const key = methods[i][0];
        const noop = methods[i][1];
        try {
          Object.defineProperty(console, key, {
            configurable: true,
            enumerable: true,
            get() {
              return noop;
            },
            set() {
              // DevTools reassigns console.debug when it attaches. Keep the noop.
            },
          });
        } catch (e) {
          console[key] = noop;
        }
      }
    }

    /** Put a console method back. Assignment would hit the setter installed above. */
    function restoreConsoleMethod(key, original) {
      try {
        Object.defineProperty(console, key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: original,
        });
      } catch (e) {
        console[key] = original;
      }
    }

    function installNavigationGuard() {
      const locProto = window.Location.prototype;

      if (saved.locationHrefDesc && saved.locationHrefDesc.set) {
        Object.defineProperty(locProto, 'href', {
          configurable: true,
          enumerable: true,
          get: saved.locationHrefDesc.get,
          set(value) {
            if (isBlockedNavigation(value)) {
              console.warn(TAG, 'blocked location.href =', value);
              return;
            }
            return saved.locationHrefDesc.set.call(this, value);
          },
        });
      }

      locProto.assign = mimicNative(function unlockAssign(url) {
        if (isBlockedNavigation(url)) {
          console.warn(TAG, 'blocked location.assign', url);
          return;
        }
        return saved.locationAssign.call(this, url);
      }, saved.locationAssign);

      locProto.replace = mimicNative(function unlockReplace(url) {
        if (isBlockedNavigation(url)) {
          console.warn(TAG, 'blocked location.replace', url);
          return;
        }
        return saved.locationReplace.call(this, url);
      }, saved.locationReplace);

      locProto.reload = mimicNative(function unlockReload() {
        // CF Managed Challenge finishes via reload; never block during challenge.
        if (allowCloudflareNavigation()) {
          return saved.locationReload.apply(this, arguments);
        }
        console.warn(TAG, 'blocked location.reload()');
      }, saved.locationReload);

      try {
        window.location.reload = locProto.reload;
      } catch (e) {
        // ignore
      }

      window.history.back = mimicNative(function unlockBack() {
        if (allowCloudflareNavigation()) {
          return saved.historyBack.apply(this, arguments);
        }
        console.warn(TAG, 'blocked history.back()');
      }, saved.historyBack);

      window.history.go = mimicNative(function unlockGo(delta) {
        if (allowCloudflareNavigation()) {
          return saved.historyGo.call(window.history, delta);
        }
        if (delta === 0 || delta === undefined) {
          console.warn(TAG, 'blocked history.go(0) reload');
          return;
        }
        return saved.historyGo.call(window.history, delta);
      }, saved.historyGo);

      window.open = mimicNative(function unlockOpen(url, target) {
        if (target === '_self' && (!url || url === '')) {
          if (allowCloudflareNavigation()) {
            return saved.windowOpen.apply(window, arguments);
          }
          console.warn(TAG, 'blocked window.open("", "_self")');
          return null;
        }
        if (isBlockedNavigation(url)) {
          console.warn(TAG, 'blocked window.open', url);
          return null;
        }
        return saved.windowOpen.apply(window, arguments);
      }, saved.windowOpen);

      window.close = mimicNative(function unlockClose() {
        if (allowCloudflareNavigation()) {
          return saved.windowClose.apply(this, arguments);
        }
        console.warn(TAG, 'blocked window.close()');
      }, saved.windowClose);

      // MacCMS debugger loop calls window.stop() before dumping to baidu, which aborts the player iframe.
      if (typeof saved.windowStop === 'function') {
        try {
          window.stop = mimicNative(function unlockStop() {
            if (allowCloudflareNavigation()) {
              return saved.windowStop.apply(window, arguments);
            }
            console.warn(TAG, 'blocked window.stop()');
          }, saved.windowStop);
        } catch (e) {
          // ignore
        }
      }
    }

    /**
     * Block sa() page wipes: body / documentElement innerHTML = ""
     * and large rewriteHTML from ondevtoolopen.
     */
    function installDomGuard() {
      function blockWrite(prop, desc) {
        if (!desc || !desc.set) {
          return;
        }

        Object.defineProperty(Element.prototype, prop, {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set(value) {
            if (typeof value !== 'string') {
              return desc.set.call(this, value);
            }

            // CF challenge may rewrite root HTML during verification — do not interfere.
            if (allowCloudflareNavigation()) {
              return desc.set.call(this, value);
            }

            if (isRootNode(this) && value.length < 100) {
              console.warn(TAG, 'blocked root wipe', this.tagName || 'ROOT', prop);
              return;
            }

            if (this === document.documentElement && value.length > 200) {
              console.warn(TAG, 'blocked documentElement.' + prop + ' overwrite');
              return;
            }

            return desc.set.call(this, value);
          },
        });
      }

      blockWrite('innerHTML', saved.docInnerHTMLDesc);
      blockWrite('innerText', saved.docInnerTextDesc);
    }

    function installDisableDevtoolApiTrap() {
      // disable-devtool exports a callable initializer with properties on the function.
      const fakeApi = Object.assign(function unlockDisableDevtool() {}, {
        isRunning: true,
        isSuspend: true,
        isDevToolOpened: function () {
          return false;
        },
        version: '0.0.0-unlock',
        DetectorType: {},
        md5: function () {
          return '';
        },
      });

      const names = ['DisableDevtool', 'disableDevtool'];
      for (let i = 0; i < names.length; i++) {
        const n = names[i];
        try {
          Object.defineProperty(window, n, {
            configurable: true,
            get() {
              return fakeApi;
            },
            set() {
              console.warn(TAG, 'ignored assignment to', n);
            },
          });
        } catch (e) {
          // ignore
        }
      }
    }

    /**
     * Take over AEPKILL/devtools-detector (used by e1-player / MegaPlay).
     * Prefill a noop API and wrap real assignments: block launch; listeners never see isOpen=true.
     */
    function installDevtoolsDetectorTrap() {
      const noopApi = {
        addListener: function unlockDevtoolsAddListener() {},
        removeListener: function unlockDevtoolsRemoveListener() {},
        launch: function unlockDevtoolsLaunch() {
          console.warn(TAG, 'blocked devtoolsDetector.launch');
        },
        stop: function unlockDevtoolsStop() {},
        isLaunch: function unlockDevtoolsIsLaunch() {
          return false;
        },
        setDetectDelay: function unlockDevtoolsSetDetectDelay() {},
        crashBrowserCurrentTab: function unlockCrashTab() {
          console.warn(TAG, 'blocked crashBrowserCurrentTab');
        },
        crashBrowser: function unlockCrashBrowser() {
          console.warn(TAG, 'blocked crashBrowser');
        },
      };

      /** Wrap a site-provided detector so its detection loop never truly starts. */
      function wrapDetector(real) {
        if (!real || typeof real !== 'object') {
          return noopApi;
        }
        return {
          addListener: function unlockWrappedAddListener(fn) {
            // Do not register with the real library; optionally feed false once for init.
            if (typeof fn === 'function') {
              try {
                fn(false);
              } catch (e) {
                // ignore
              }
            }
          },
          removeListener: function unlockWrappedRemoveListener(fn) {
            if (typeof real.removeListener === 'function') {
              try {
                real.removeListener(fn);
              } catch (e) {
                // ignore
              }
            }
          },
          launch: function unlockWrappedLaunch() {
            console.warn(TAG, 'blocked devtoolsDetector.launch');
            if (typeof real.stop === 'function') {
              try {
                real.stop();
              } catch (e) {
                // ignore
              }
            }
          },
          stop: function unlockWrappedStop() {
            if (typeof real.stop === 'function') {
              try {
                real.stop();
              } catch (e) {
                // ignore
              }
            }
          },
          isLaunch: function unlockWrappedIsLaunch() {
            return false;
          },
          setDetectDelay: function unlockWrappedSetDetectDelay() {},
          crashBrowserCurrentTab: function unlockWrappedCrashTab() {
            console.warn(TAG, 'blocked crashBrowserCurrentTab');
          },
          crashBrowser: function unlockWrappedCrashBrowser() {
            console.warn(TAG, 'blocked crashBrowser');
          },
        };
      }

      let current = noopApi;
      try {
        Object.defineProperty(window, 'devtoolsDetector', {
          configurable: true,
          enumerable: true,
          get() {
            return current;
          },
          set(value) {
            console.warn(TAG, 'intercepted devtoolsDetector assignment');
            current = wrapDetector(value);
          },
        });
      } catch (e) {
        try {
          window.devtoolsDetector = noopApi;
        } catch (e2) {
          // ignore
        }
      }
    }

    /** NEPU's audited bap.js invokes its literal-debugger probe directly from onload. */
    function installNepuOnloadGuard() {
      if (location.hostname !== 'nepu.xn--6frz82g') {
        return;
      }
      let descriptor = saved.windowOnloadDesc;
      let prototype = Object.getPrototypeOf(window);
      while (!descriptor && prototype) {
        descriptor = Object.getOwnPropertyDescriptor(prototype, 'onload');
        prototype = Object.getPrototypeOf(prototype);
      }
      if (!descriptor || !descriptor.get || !descriptor.set) {
        return;
      }
      try {
        Object.defineProperty(window, 'onload', {
          configurable: true,
          enumerable: descriptor.enumerable,
          get() {
            return descriptor.get.call(this);
          },
          set(value) {
            if (typeof value === 'function') {
              try {
                const script = document.currentScript;
                const url = script && script.src && new URL(script.src, location.href);
                if (url && url.origin === location.origin && url.pathname === '/requirements/bap.js') {
                  console.warn(TAG, 'blocked NEPU anti-debug onload handler');
                  return;
                }
              } catch (e) {
                // Preserve native assignment when the script origin cannot be checked.
              }
            }
            return descriptor.set.call(this, value);
          },
        });
      } catch (e) {
        // A non-configurable event-handler property must remain native.
      }
    }

    /**
     * AV01 times a Worker whose source is `debugger` between two performance.now()
     * calls. DevTools pauses that statement, the posted delay is large, and the
     * player sets itself unavailable. Strip only that probe. Other blobs stay intact.
     * @param {BlobPart[]|undefined} parts
     * @returns {BlobPart[]|undefined}
     */
    function rewriteDebuggerProbe(parts) {
      if (!parts || typeof parts.length !== 'number') {
        return parts;
      }
      let combined = '';
      for (let i = 0; i < parts.length; i++) {
        if (typeof parts[i] !== 'string') {
          return parts;
        }
        combined += parts[i];
      }
      if (!/\bdebugger\b/.test(combined) || !/postMessage/.test(combined) || !/performance/.test(combined)) {
        return parts;
      }
      return [combined.replace(/\bdebugger\b/g, 'void 0')];
    }

    /** Rewrite the worker timing probe before URL.createObjectURL sees the blob. */
    function installWorkerProbeMask() {
      const NativeBlob = saved.Blob;
      if (typeof NativeBlob !== 'function') {
        return;
      }

      function PatchedBlob(parts, options) {
        const rewritten = rewriteDebuggerProbe(parts);
        return new NativeBlob(rewritten, options);
      }

      PatchedBlob.prototype = NativeBlob.prototype;
      try {
        Object.defineProperty(PatchedBlob, 'prototype', {
          configurable: false,
          writable: false,
          value: NativeBlob.prototype,
        });
      } catch (e) {
        // ignore
      }
      mimicNative(PatchedBlob, NativeBlob);
      try {
        window.Blob = PatchedBlob;
      } catch (e) {
        // ignore
      }
    }

    /**
     * AV01 skips its fast "devtools closed" path when the page is blurred.
     * Docked DevTools steals focus while the tab stays visible. Keep focus
     * in that case, and still report a real blur when the tab is hidden.
     */
    function installFocusMask() {
      const proto = window.Document && window.Document.prototype;
      const original = proto && proto.hasFocus;
      if (!proto || typeof original !== 'function') {
        return;
      }
      saved.hasFocus = original;
      const wrapped = mimicNative(function unlockHasFocus() {
        try {
          if (document.visibilityState === 'visible') {
            return true;
          }
        } catch (e) {
          // A cross-origin document can throw. Use the native result.
        }
        return original.call(this);
      }, original);
      try {
        proto.hasFocus = wrapped;
      } catch (e) {
        // A non-configurable hasFocus has to stay native.
      }
    }

    /**
     * Drop the cookie AV01 sets after a hit. v() treats `__v_m` as DevTools
     * and keeps the player unavailable on later loads.
     * @param {string} raw
     * @returns {string}
     */
    function stripAv01LatchCookie(raw) {
      return String(raw)
        .split(';')
        .filter(part => part.trim().split('=')[0] !== '__v_m')
        .join(';');
    }

    /** Hide and refuse the AV01 devtools cookie without touching other cookies. */
    function installAv01CookieGuard() {
      const proto = window.Document && window.Document.prototype;
      const desc = proto && Object.getOwnPropertyDescriptor(proto, 'cookie');
      if (!desc || typeof desc.get !== 'function' || typeof desc.set !== 'function') {
        return;
      }
      saved.cookieDesc = desc;
      try {
        desc.set.call(document, '__v_m=; Path=/; Max-Age=0; SameSite=Lax');
      } catch (e) {
        // The latch may already be gone, or this document may reject cookie writes.
      }
      try {
        Object.defineProperty(proto, 'cookie', {
          configurable: true,
          enumerable: desc.enumerable,
          get() {
            try {
              return stripAv01LatchCookie(desc.get.call(this));
            } catch (e) {
              return '';
            }
          },
          set(value) {
            const name = String(value).split('=')[0].trim();
            if (name === '__v_m') {
              console.warn(TAG, 'blocked devtools latch cookie');
              return;
            }
            return desc.set.call(this, value);
          },
        });
      } catch (e) {
        // A non-configurable cookie property has to stay native.
      }
    }

    function installTimerFilters() {
      window.setInterval = mimicNative(function unlockSetInterval(fn, delay) {
        if (isDevToolTimer(fn, delay)) {
          console.warn(TAG, 'skipped disable-devtool setInterval', delay);
          return -1;
        }
        return saved.setInterval.apply(window, arguments);
      }, saved.setInterval);

      window.setTimeout = mimicNative(function unlockSetTimeout(fn, delay) {
        if (isReloadTimer(fn, delay) || isDevToolTimer(fn, delay)) {
          console.warn(TAG, 'skipped anti-debug setTimeout', delay);
          return -1;
        }
        return saved.setTimeout.apply(window, arguments);
      }, saved.setTimeout);

      EventTarget.prototype.addEventListener = mimicNative(function unlockAddEventListener(type, listener, options) {
        return saved.addEventListener.call(this, type, listener, options);
      }, saved.addEventListener);
    }

    installViewportMask();
    installConsoleMask();
    installNativeToStringMask();
    installConsoleTimingMask();
    installDebuggerMask();
    installSessionDevtoolGuard();
    installFocusMask();
    installAv01CookieGuard();
    installDevtoolsFormattersGuard();
    installNavigationGuard();
    installDomGuard();
    installDisableDevtoolApiTrap();
    installDevtoolsDetectorTrap();
    installNepuOnloadGuard();
    installWorkerProbeMask();
    installTimerFilters();

    /** Restore one window size property, or drop our own getter if it was inherited. */
    function restoreSize(key, desc, wasOwn) {
      try {
        if (wasOwn && desc) {
          Object.defineProperty(window, key, desc);
        } else {
          delete window[key];
        }
      } catch (e) {
        // A non-configurable size property stays as installed.
      }
    }

    window.__devtoolsUnlockOff = function __devtoolsUnlockOff() {
      restoreSize('innerWidth', saved.innerWDesc, saved.innerWOwn);
      restoreSize('innerHeight', saved.innerHDesc, saved.innerHOwn);
      restoreSize('outerWidth', saved.outerWDesc, saved.outerWOwn);
      restoreSize('outerHeight', saved.outerHDesc, saved.outerHOwn);

      Function.prototype.toString = saved.fnToString;
      Date.prototype.toString = saved.dateToString;
      RegExp.prototype.toString = saved.regToString;
      try {
        window.Function = saved.Function;
        Function.prototype.constructor = saved.fnConstructor;
      } catch (e) {
        // ignore
      }
      restoreConsoleMethod('log', saved.consoleLog);
      restoreConsoleMethod('debug', saved.consoleDebug);
      restoreConsoleMethod('table', saved.consoleTable);
      restoreConsoleMethod('clear', saved.consoleClear);
      if (saved.hasFocus) {
        try {
          Document.prototype.hasFocus = saved.hasFocus;
        } catch (e) {
          // ignore
        }
      }
      if (saved.cookieDesc) {
        try {
          Object.defineProperty(Document.prototype, 'cookie', saved.cookieDesc);
        } catch (e) {
          // ignore
        }
      }
      if (saved.storageSetItemDesc) {
        try {
          Object.defineProperty(storageProto, 'setItem', saved.storageSetItemDesc);
        } catch (e) {
          // ignore
        }
      }
      window.setInterval = saved.setInterval;
      window.setTimeout = saved.setTimeout;
      EventTarget.prototype.addEventListener = saved.addEventListener;
      window.open = saved.windowOpen;
      if (saved.Blob) {
        try {
          window.Blob = saved.Blob;
        } catch (e) {
          // ignore
        }
      }
      window.close = saved.windowClose;
      if (saved.windowStop) {
        try {
          window.stop = saved.windowStop;
        } catch (e) {
          // ignore
        }
      }
      window.history.back = saved.historyBack;
      window.history.go = saved.historyGo;

      if (saved.locationHrefDesc) {
        Object.defineProperty(window.Location.prototype, 'href', saved.locationHrefDesc);
      }
      window.Location.prototype.assign = saved.locationAssign;
      window.Location.prototype.replace = saved.locationReplace;
      window.Location.prototype.reload = saved.locationReload;

      if (saved.windowOnloadDesc) {
        Object.defineProperty(window, 'onload', saved.windowOnloadDesc);
      } else if (location.hostname === 'nepu.xn--6frz82g') {
        delete window.onload;
      }

      Object.defineProperty(Element.prototype, 'innerHTML', saved.docInnerHTMLDesc);
      if (saved.docInnerTextDesc) {
        Object.defineProperty(Element.prototype, 'innerText', saved.docInnerTextDesc);
      }
      for (const key of ['devtoolsFormatters', 'disableDevtool', 'DisableDevtool', 'devtoolsDetector']) {
        const desc = saved[key + 'Desc'];
        if (desc) {
          Object.defineProperty(window, key, desc);
        } else {
          delete window[key];
        }
      }

      delete window.__devtoolsUnlockInstalled;
      delete window.__devtoolsUnlockOff;
      console.log(TAG, 'uninstalled');
    };

    console.log(TAG, 'injected — DevTools should work normally');
  }

  scheduleBoot();
})();
