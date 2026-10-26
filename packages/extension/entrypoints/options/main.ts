import { browser } from 'wxt/browser';

const list = document.getElementById('list')!;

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
