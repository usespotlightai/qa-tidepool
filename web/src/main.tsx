import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ApiProvider } from './api/ApiContext';
import { createApiClient } from './api/client';
import { createQueryClient } from './api/queryClient';
import { TimeZoneProvider } from './TimeZoneContext';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

const client = createApiClient();
const queryClient = createQueryClient();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client}>
        <TimeZoneProvider>
          <App />
        </TimeZoneProvider>
      </ApiProvider>
    </QueryClientProvider>
  </StrictMode>,
);
