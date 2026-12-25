import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles.css';
import { startI18n } from '../i18n';
import { ConnectPage } from './connect-page';

// The entry of the desktop app's own page (apps/desktop/renderer/connect.html), built by the desktop app.
const root = document.getElementById('root');
const bridge = window.yanaDesktop;
if (!root || !bridge) throw new Error('Open this page in Yana Desktop');

await startI18n([await bridge.language()]);
createRoot(root).render(
  <StrictMode>
    <ConnectPage bridge={bridge} />
  </StrictMode>,
);
