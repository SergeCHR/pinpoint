import { defineConfig } from 'wxt';

export default defineConfig({
  outDir: process.env.PINPOINT_E2E ? '.output-e2e' : '.output',
  imports: false,
  manifest: ({ command }) => ({
    // Tells the dev build apart from an installed release in chrome://extensions and the toolbar.
    name: command === 'serve' ? 'pinpoint (dev)' : 'pinpoint',
    description: 'Point at the UI that feels off and hand it to your coding agent.',
    permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'contextMenus', 'tabs', 'alarms', 'clipboardWrite'],
    // Live agent tools and auto-resume after reload only ever run on these hosts.
    host_permissions: [
      'http://localhost/*',
      'https://localhost/*',
      'http://127.0.0.1/*',
      'https://127.0.0.1/*',
      // Headless tests can't click the toolbar icon, which is what grants activeTab for screenshots.
      ...(process.env.PINPOINT_E2E ? ['<all_urls>'] : []),
    ],
    action: { default_title: `pinpoint${command === 'serve' ? ' (dev)' : ''}: pick elements` },
    commands: {
      // No suggested_key: unbound until the user sets one in chrome://extensions/shortcuts.
      _execute_action: { description: 'Toggle pinpoint pick mode' },
    },
  }),
  webExt: { disabled: true },
});
