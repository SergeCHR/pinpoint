import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { listen, type ToContent } from '../lib/messages';
import { Overlay } from '../lib/overlay';

/** Injected on demand (toolbar click, auto-resume on localhost, or a live agent tool). Never declared in the manifest. */
export default defineUnlistedScript(() => {
  const w = window as unknown as { __pinpoint?: Overlay };
  if (w.__pinpoint) return;
  const overlay = new Overlay();
  w.__pinpoint = overlay;

  listen<ToContent>((msg) => {
    switch (msg.t) {
      case 'activate':
        return overlay.activate();
      case 'deactivate':
        overlay.deactivate();
        return Promise.resolve();
      case 'state':
        overlay.setState(msg.state);
        return Promise.resolve();
      case 'live:inspect':
        return Promise.resolve().then(() => overlay.inspect(msg.selector));
      case 'live:prepare':
        return overlay.prepareLive(msg.selector, msg.region);
      case 'live:done':
        overlay.liveDone();
        return Promise.resolve();
    }
  });
});
