import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadThemeFonts } from './fonts';
import { registerShellAutomation } from './shell';
import { watchKeyStorage } from './state/keyStore';
import { installLedgerStore } from '../shared/store';
import './theme.css';

const container = document.getElementById('root');
if (!container) throw new Error('Studio root element #root is missing');

installLedgerStore();
registerShellAutomation();
watchKeyStorage();
void loadThemeFonts();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
