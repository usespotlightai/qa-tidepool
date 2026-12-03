import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ApiProvider } from './api/ApiContext';
import { createApiClient } from './api/client';
import { TimeZoneProvider } from './TimeZoneContext';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

const client = createApiClient();

createRoot(root).render(
  <StrictMode>
    <ApiProvider client={client}>
      <TimeZoneProvider>
        <App />
      </TimeZoneProvider>
    </ApiProvider>
  </StrictMode>,
);
