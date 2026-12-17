import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './src/App';
import './src/styles.css';

let devtools;
if (import.meta.env.DEV) {
  const [
    { getPluginManager },
    { LoggingPlugin },
    { createDevToolsAgent },
    { BlacDevtoolsUi },
  ] = await Promise.all([
    import('@blac/core/plugins'),
    import('@blac/logging-plugin'),
    import('@blac/devtools-connect'),
    import('@blac/devtools-ui'),
  ]);
  const plugins = getPluginManager();
  plugins.install(new LoggingPlugin({ level: 'verbose' }));
  plugins.install(createDevToolsAgent({ traceConsumers: true }), {
    environment: 'development',
  });
  devtools = <BlacDevtoolsUi />;
}

const container = document.getElementById('root');

if (!container) {
  throw new Error('Unable to find root element');
}

createRoot(container).render(
  <StrictMode>
    <App />
    {devtools}
  </StrictMode>,
);
