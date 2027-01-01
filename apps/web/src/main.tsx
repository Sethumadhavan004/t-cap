import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorBoundary, NotFound } from './components/ErrorBoundary';
import { Locked } from './components/Locked';
import { Shell } from './components/Shell';
import { PageLoading, ToastProvider } from './components/ui';
import { queryClient } from './lib/hooks';
import { startWindow } from './lib/window';
import { ChatsPage } from './pages/Chats';
import { TasksPage } from './pages/Tasks';
import './index.css';

startWindow();

// Tasks is the front page, so it is in the main bundle. My tools comes right after it, before you ask.
const tools = () => import('./pages/Tools').then((m) => ({ default: m.ToolsPage }));
const ToolsPage = lazy(tools);
setTimeout(() => void tools().catch(() => {}), 1200);

function Pages() {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary resetKey={pathname}>
      <Suspense fallback={<PageLoading what="the page" />}>
        <Routes>
          {/* One element for all four, so the tools move from one screen to the next. */}
          <Route element={<TasksPage />}>
            {['/', '/tool/:id', '/tool/:id/sessions', '/continue'].map((path) => (
              <Route key={path} path={path} element={null} />
            ))}
          </Route>
          <Route path="/chats" element={<ChatsPage />} />
          <Route path="/tools" element={<ToolsPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Locked />
        <BrowserRouter>
          <Shell>
            <Pages />
          </Shell>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
