import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axios from 'axios';
import App from './App';
import ErrorBoundary from './ui/ErrorBoundary';
import './index.css';

// A refusal (4xx) won't change on a retry; a dropped connection or a server hiccup might.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Revisiting a page within 15 s shows what's there without asking again; polling keeps lists current.
      staleTime: 15_000,
      retry: (count, error) => count < 2 && !(axios.isAxiosError(error) && error.response && error.response.status < 500),
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
