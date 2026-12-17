import { createRoot } from 'react-dom/client';
import { DevToolsClient } from '@blac/devtools-connect/client';
import { Panel } from '@blac/devtools-ui';
import { createPanelTransport } from './transport';

const tabId = chrome.devtools.inspectedWindow.tabId;
const theme = chrome.devtools.panels.themeName === 'dark' ? 'dark' : 'light';
const root = document.getElementById('root');
if (!root) throw new Error('Missing BlaC panel root');
const client = new DevToolsClient(createPanelTransport(`blac-panel:${tabId}`));
window.addEventListener('pagehide', () => client.close(), { once: true });

createRoot(root).render(
  <Panel
    client={client}
    theme={theme}
    panelName="the BlaC DevTools extension"
  />,
);
