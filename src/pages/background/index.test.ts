import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('virtual:reload-on-update-in-background-script', () => ({ default: vi.fn() }));
vi.mock('webextension-polyfill', () => ({}));

type Listener = (...args: unknown[]) => unknown;

function event() {
  const listeners: Listener[] = [];
  return { listeners, addListener: (listener: Listener) => listeners.push(listener) };
}

async function loadBackground(hostGroups: Record<string, string[]> = { 'main.example': ['main.example'] }) {
  const stored: Record<string, unknown> & { hostGroups: Record<string, string[]>; enabledHosts: string[] } = {
    hostGroups,
    enabledHosts: Object.values(hostGroups).flat(),
  };
  const registered = new Map<string, chrome.scripting.RegisteredContentScript>([
    ['devtools-unlock-main', { id: 'devtools-unlock-main', js: ['unlock.js'] }],
  ]);
  const runtime = {
    onInstalled: event(),
    onStartup: event(),
    onMessage: event(),
    getURL: (path: string) => `chrome-extension://test/${path}`,
  };
  const scripting = {
    executeScript: vi.fn().mockResolvedValue([]),
    unregisterContentScripts: vi.fn(async ({ ids }: { ids: string[] }) => {
      for (const id of ids) {
        if (!registered.delete(id)) {
          throw new Error(`Unknown content script: ${id}`);
        }
      }
    }),
    registerContentScripts: vi.fn(async (scripts: chrome.scripting.RegisteredContentScript[]) => {
      for (const script of scripts) {
        if (registered.has(script.id)) {
          throw new Error(`Duplicate content script: ${script.id}`);
        }
        registered.set(script.id, script);
      }
    }),
  };
  const storage = {
    get: vi.fn(async (defaults: Record<string, unknown>) => structuredClone({ ...defaults, ...stored })),
    set: vi.fn(async (values: Record<string, unknown>) => Object.assign(stored, structuredClone(values))),
    remove: vi.fn(async (key: string) => delete stored[key]),
  };
  const action = { setIcon: vi.fn().mockResolvedValue(undefined) };
  vi.stubGlobal('chrome', {
    runtime,
    scripting,
    storage: { local: storage },
    action,
    windows: { WINDOW_ID_NONE: -1, onFocusChanged: event() },
    tabs: {
      onActivated: event(),
      onUpdated: event(),
      reload: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue([]),
    },
  });
  await import('./index');
  const send = (message: unknown, sender: unknown = {}) =>
    new Promise<Record<string, unknown>>(resolve => runtime.onMessage.listeners[0](message, sender, resolve));
  return { stored, registered, scripting, storage, runtime, send, action };
}

describe('background iframe registration', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps concurrent nested-frame reports and startup registration in one transaction queue', async () => {
    const background = await loadBackground();
    background.runtime.onStartup.listeners[0]();
    const reports = ['player.example', 'nested.example'].map(host =>
      background.send(
        { type: 'embedHostsSeen', hosts: [host] },
        { url: `https://${host}/embed`, tab: { id: 1, url: 'https://main.example/movie' } },
      ),
    );

    expect(await Promise.all(reports)).toEqual([
      { ok: true, added: true },
      { ok: true, added: true },
    ]);
    expect(background.stored.hostGroups).toEqual({
      'main.example': ['main.example', 'player.example', 'nested.example'],
    });
    expect(background.registered.size).toBe(2);
    for (const [id, world, file] of [
      ['devtools-unlock-main', 'MAIN', 'unlock.js'],
      ['devtools-unlock-embed-watch', 'ISOLATED', 'embedWatch.js'],
    ]) {
      expect(background.registered.get(id)).toMatchObject({
        world,
        js: [file],
        runAt: 'document_start',
        allFrames: true,
        matches: ['*://main.example/*', '*://player.example/*', '*://nested.example/*'],
        excludeMatches: expect.arrayContaining(['*://challenges.cloudflare.com/*']),
      });
    }
    expect(background.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ files: ['embedWatch.js'], target: { tabId: 1, allFrames: true } }),
    );
  });

  it('does not restore a disabled group when an already-running child frame reports another host', async () => {
    const background = await loadBackground();
    const disable = background.send({
      type: 'setEnabled',
      enabled: false,
      tabId: 1,
      tabUrl: 'https://main.example/movie',
    });
    const report = background.send(
      { type: 'embedHostsSeen', hosts: ['late-player.example'] },
      { tab: { id: 1, url: 'https://main.example/movie' } },
    );

    expect(await disable).toMatchObject({ ok: true });
    expect(await report).toEqual({ ok: true, added: false });
    expect(background.stored.hostGroups).toEqual({});
    expect(background.registered.size).toBe(0);
    expect(background.scripting.unregisterContentScripts).toHaveBeenCalledWith({
      ids: ['devtools-unlock-main'],
    });
    expect(background.scripting.unregisterContentScripts).toHaveBeenCalledWith({
      ids: ['devtools-unlock-embed-watch'],
    });
  });

  it('continues processing queued updates after a storage failure', async () => {
    const background = await loadBackground();
    background.storage.get.mockRejectedValueOnce(new Error('Temporary storage failure'));
    const sender = { tab: { id: 1, url: 'https://main.example/movie' } };
    const failed = background.send({ type: 'embedHostsSeen', hosts: ['failed.example'] }, sender);
    const next = background.send({ type: 'embedHostsSeen', hosts: ['working.example'] }, sender);

    expect(await failed).toEqual({ ok: false });
    expect(await next).toEqual({ ok: true, added: true });
    expect(background.stored.hostGroups['main.example']).toEqual(['main.example', 'working.example']);
  });

  it('uses the lit toolbar icon when the current site is enabled', async () => {
    const background = await loadBackground({ 'www.example.test': ['www.example.test'] });
    const lit = {
      16: 'chrome-extension://test/icons/icon16.png',
      48: 'chrome-extension://test/icons/icon48.png',
      128: 'chrome-extension://test/icons/icon128.png',
    };
    const gray = {
      16: 'chrome-extension://test/icons/icon16-off.png',
      48: 'chrome-extension://test/icons/icon48-off.png',
      128: 'chrome-extension://test/icons/icon128-off.png',
    };

    await background.send({
      type: 'getStatus',
      tabId: 7,
      tabUrl: 'https://www.example.test/watch',
    });
    expect(background.action.setIcon).toHaveBeenCalledWith({ tabId: 7, path: lit });
    expect(background.action.setIcon).toHaveBeenCalledWith({ path: lit });

    background.action.setIcon.mockClear();
    await background.send({
      type: 'getStatus',
      tabId: 8,
      tabUrl: 'https://other.example.test/watch',
    });
    expect(background.action.setIcon).toHaveBeenCalledWith({ tabId: 8, path: gray });
    expect(background.action.setIcon).toHaveBeenCalledWith({ path: gray });
  });
});
