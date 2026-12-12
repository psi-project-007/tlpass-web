import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { config } from './config';
import { OFFLINE_ACCOUNTS_KEY } from './lib/auth';
import { enforceStorageAllowList } from './storage/allowed';
import './styles.css';

// TLP-016: anything stored outside the allow-list is removed before the first screen shows.
void enforceStorageAllowList(config.offline ? [OFFLINE_ACCOUNTS_KEY] : []).finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  ),
);
