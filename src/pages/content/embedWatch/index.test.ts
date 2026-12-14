// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://player.example/embed" }

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('early iframe discovery', () => {
  const observers: MutationObserver[] = [];
  let sendMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    delete (window as Window & { __devtoolsUnlockEmbedWatch?: boolean }).__devtoolsUnlockEmbedWatch;
    const NativeMutationObserver = window.MutationObserver;
    vi.stubGlobal(
      'MutationObserver',
      class extends NativeMutationObserver {
        constructor(callback: MutationCallback) {
          super(callback);
          observers.push(this);
        }
      },
    );
    sendMessage = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
  });

  afterEach(() => {
    observers.splice(0).forEach(observer => observer.disconnect());
    if (!document.documentElement) {
      document.appendChild(document.createElement('html'));
    }
    document.documentElement.innerHTML = '<head></head><body></body>';
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('finds an iframe created before the root exists without being starved by busy player DOM changes', async () => {
    document.documentElement.remove();
    await import('./index');
    expect(sendMessage).toHaveBeenCalledWith({ type: 'embedHostsSeen', hosts: ['player.example'] });

    const html = document.createElement('html');
    html.innerHTML = '<body><iframe src="https://nested.example/video"></iframe></body>';
    document.appendChild(html);
    await Promise.resolve();
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(50);
      document.body.appendChild(document.createElement('span'));
      await Promise.resolve();
    }

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: 'embedHostsSeen', hosts: ['nested.example'] });
    await vi.advanceTimersByTimeAsync(200);
    expect(sendMessage).toHaveBeenCalledTimes(2);

    document.querySelector('iframe')!.src = 'https://next-player.example/video';
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(200);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: 'embedHostsSeen', hosts: ['next-player.example'] });
  });

  it('keeps one observer when manually reinjected into an already-watched frame', async () => {
    await import('./index');
    vi.resetModules();
    await import('./index');

    expect(observers).toHaveLength(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
