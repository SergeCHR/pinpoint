import { browser } from 'wxt/browser';
import { INSTALL_URL } from '@pinpoint/shared';
import { START_DAEMON } from '../../lib/daemon';
import { h } from '../../lib/dom';
import type { Envelope, UiState } from '../../lib/messages';

const list = document.getElementById('list')!;
const daemonEl = document.getElementById('daemon')!;
/** Asking the background for its state also makes it retry the connection, so this doubles as a reconnect. */
const DAEMON_POLL_MS = 3000;

let shown: boolean | undefined;
async function renderDaemon() {
  const res = (await browser.runtime.sendMessage({ t: 'state' }).catch(() => undefined)) as Envelope<UiState> | undefined;
  const connected = Boolean(res?.ok && res.result.daemon);
  if (connected === shown) return;
  shown = connected;
  daemonEl.replaceChildren(
    ...(connected
      ? [h('b', { textContent: 'Daemon connected.' }), ' Paste what you copy into your agent, or ask it to ', h('code', { textContent: 'watch pinpoint' }), ' and Send goes straight to it.']
      : [
          h('b', { textContent: 'The pinpoint daemon isn’t running.' }),
          ' Copying snips still works, but screenshots aren’t saved and your agent can’t fetch them. Run ',
          h('code', { textContent: START_DAEMON }),
          ', or ',
          h('code', { textContent: 'pinpoint setup' }),
          ' so your agent starts it. ',
          h('a', { href: INSTALL_URL, target: '_blank', rel: 'noopener', textContent: 'Install instructions' }),
        ]),
  );
}
setInterval(() => void renderDaemon(), DAEMON_POLL_MS);
void renderDaemon();

async function render() {
  const { blocked = [] } = (await browser.storage.local.get('blocked')) as { blocked?: string[] };
  if (!blocked.length) {
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'No blocked sites.' }));
    return;
  }
  list.replaceChildren(
    ...blocked.map((site) => {
      const li = document.createElement('li');
      const remove = Object.assign(document.createElement('button'), { textContent: 'Remove' });
      remove.onclick = async () => {
        await browser.storage.local.set({ blocked: blocked.filter((s) => s !== site) });
        void render();
      };
      li.append(Object.assign(document.createElement('code'), { textContent: site }), remove);
      return li;
    }),
  );
}

browser.storage.onChanged.addListener((changes) => {
  if (changes.blocked) void render();
});
void render();
