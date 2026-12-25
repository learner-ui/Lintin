import { StrictMode } from 'react';
import { HashRouter, Navigate, useLocation, useNavigate } from 'react-router';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { getDashboardScrollTarget, useDashboardScrollChrome } from '../../../../web/components/DashboardScrollChrome';
import { MobileShell } from '../../src/navigation/MobileShell';
import '../../src/navigation/web-shell-styles';

const openHotkeys = () => { document.documentElement.dataset.hotkeysRequested = 'true'; };
function Content({ route }: { route: string }) {
  useDashboardScrollChrome({ getScrollTarget: getDashboardScrollTarget, enabled: route === '/dashboard/episodes' });
  return <div className={route === '/dashboard/episodes' ? 'podwise-library-page' : undefined} data-testid="route" style={{ height: 1800 }}>{route}</div>;
}
function Fixture() {
  const route = useLocation().pathname;
  const navigate = useNavigate();
  if (route === '/') return <Navigate to="/dashboard/episodes" replace />;
  return <MobileShell pathname={route} navigate={navigate} back={() => navigate(-1)} openHotkeys={openHotkeys}>
    <Content route={route} />
  </MobileShell>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider></StrictMode>);
