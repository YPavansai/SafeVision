import React, { Suspense, lazy, useState } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { DemoProvider } from './context/DemoContext';
import Sidebar from './components/Layout/Sidebar';
import Navbar from './components/Layout/Navbar';
import ErrorBoundary from './components/ErrorBoundary';

const Login = lazy(() => import('./pages/Login'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const SitesPage = lazy(() => import('./pages/SitesPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'));
const WorkersPage = lazy(() => import('./pages/WorkersPage'));
const AttendancePage = lazy(() => import('./pages/AttendancePage'));
const LiveMonitoringPage = lazy(() => import('./pages/LiveMonitoringPage'));
const ImageAnalysisPage = lazy(() => import('./pages/ImageAnalysisPage'));
const AlertsPage = lazy(() => import('./pages/AlertsPage'));
const MediaLibraryPage = lazy(() => import('./pages/MediaLibraryPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const PipelineDiagnosticsPage = lazy(() => import('./pages/PipelineDiagnosticsPage'));

const PageLoader = () => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh', color: 'var(--cyan-primary)', fontWeight: 600 }}>
    Loading SafeVision Module...
  </div>
);

const ProtectedLayout = ({ children }) => {
  const { isAuthenticated, loading } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--cyan-primary)' }}>
        Initializing Session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <div className="app-container">
      <Sidebar isOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />
      <div className="main-content">
        <Navbar onMenuOpen={() => setMobileMenuOpen(true)} />
        <ErrorBoundary>
          <Suspense fallback={<PageLoader />}>{children}</Suspense>
        </ErrorBoundary>
      </div>
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <DemoProvider>
          <Router>
            <ErrorBoundary>
              <Suspense fallback={<PageLoader />}>
                <Routes>
                  <Route path="/login" element={<Login />} />
                  <Route path="/dashboard" element={<ProtectedLayout><Dashboard /></ProtectedLayout>} />
                  <Route path="/sites" element={<ProtectedLayout><SitesPage /></ProtectedLayout>} />
                  <Route path="/analytics" element={<ProtectedLayout><AnalyticsPage /></ProtectedLayout>} />
                  <Route path="/audit-logs" element={<ProtectedLayout><AuditLogPage /></ProtectedLayout>} />
                  <Route path="/workers" element={<ProtectedLayout><WorkersPage /></ProtectedLayout>} />
                  <Route path="/attendance" element={<ProtectedLayout><AttendancePage /></ProtectedLayout>} />
                  <Route path="/monitoring" element={<ProtectedLayout><LiveMonitoringPage /></ProtectedLayout>} />
                  <Route path="/image-analysis" element={<ProtectedLayout><ImageAnalysisPage /></ProtectedLayout>} />
                  <Route path="/alerts" element={<ProtectedLayout><AlertsPage /></ProtectedLayout>} />
                  <Route path="/media-library" element={<ProtectedLayout><MediaLibraryPage /></ProtectedLayout>} />
                  <Route path="/reports" element={<ProtectedLayout><ReportsPage /></ProtectedLayout>} />
                  <Route path="/diagnostics" element={<ProtectedLayout><PipelineDiagnosticsPage /></ProtectedLayout>} />
                  <Route path="*" element={<Navigate to="/dashboard" replace />} />
                </Routes>
              </Suspense>
            </ErrorBoundary>
          </Router>
        </DemoProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}
