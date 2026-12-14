/**
 * Isolated-world iframe watcher: report embed hosts as player iframes appear.
 * Runs in every enabled frame at document_start. The background uses sender.tab.url
 * as the main-site key, so this script does not take args.
 */
(function embedWatch() {
  const w = window as Window & { __devtoolsUnlockEmbedWatch?: boolean };
  if (w.__devtoolsUnlockEmbedWatch) {
    return;
  }
  w.__devtoolsUnlockEmbedWatch = true;

  let timer = 0;
  const reportedHosts = new Set<string>();

  const report = () => {
    const hosts = new Set<string>();
    try {
      if (location.hostname) {
        hosts.add(location.hostname);
      }
      const nodes = document.querySelectorAll('iframe[src]');
      for (let i = 0; i < nodes.length; i++) {
        try {
          const host = new URL((nodes[i] as HTMLIFrameElement).src, location.href).hostname;
          if (host) {
            hosts.add(host);
          }
        } catch (error) {
          console.warn('[devtools-unlock] embedWatch iframe src parse skipped', error);
        }
      }
    } catch (error) {
      console.warn('[devtools-unlock] embedWatch report failed', error);
    }
    const newHosts = Array.from(hosts).filter(host => !reportedHosts.has(host));
    if (!newHosts.length) {
      return;
    }
    chrome.runtime
      .sendMessage({ type: 'embedHostsSeen', hosts: newHosts })
      .then(response => {
        if (response && response.ok) {
          newHosts.forEach(host => reportedHosts.add(host));
        }
      })
      .catch(error => {
        console.warn('[devtools-unlock] embedHostsSeen send failed', error);
      });
  };

  const schedule = () => {
    if (timer) {
      return;
    }
    timer = window.setTimeout(() => {
      timer = 0;
      report();
    }, 200);
  };

  report();
  try {
    const mo = new MutationObserver(schedule);
    mo.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  } catch (error) {
    console.warn('[devtools-unlock] embedWatch MutationObserver failed', error);
    schedule();
  }
})();
