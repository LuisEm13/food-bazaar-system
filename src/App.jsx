
import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import AuthProvider from './hooks/AuthProvider';
import ToastProvider from './hooks/ToastProvider';
import { useAuth } from './hooks/useAuth';
import useKeyboardViewport from './hooks/useKeyboardViewport';
import Layout from './components/Layout';
import LoadingSpinner from './components/LoadingSpinner';
import ProtectedRoute from './components/ProtectedRoute';
import Login from './pages/Login';
import AuthCallback from './pages/AuthCallback';
import Unauthorized from './pages/Unauthorized';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const NewOrder = lazy(() => import('./pages/NewOrder'));
const Transactions = lazy(() => import('./pages/Transactions'));
const Customers = lazy(() => import('./pages/Customers'));
const ProductsInventory = lazy(() => import('./pages/ProductsInventory'));
const Finance = lazy(() => import('./pages/Finance'));
const Payments = lazy(() => import('./pages/Payments'));
const BazaarHistory = lazy(() => import('./pages/BazaarHistory'));
const Reports = lazy(() => import('./pages/Reports'));
const Settings = lazy(() => import('./pages/Settings'));
const CustomerBalance = lazy(() => import('./pages/CustomerBalance'));
const AccountApproval = lazy(() => import('./pages/AccountApproval'));
const AccountPending = lazy(() => import('./pages/AccountPending'));
const UserManagement = lazy(() => import('./pages/UserManagement'));

function FinanceRedirect({ tab }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return <Navigate replace to={{ pathname:'/finance', search:'?' + params.toString() }} />;
}

function StartupReady() {
  const { loading } = useAuth();
  const { key } = useLocation();
  useEffect(() => {
    // A redirect renders no main content until its destination commits.
    if (!loading && document.getElementById('startup-splash') && document.querySelector('#root main')) {
      window.dispatchEvent(new Event('kkc:startup-ready'));
    }
  }, [loading, key]);
  return null;
}

export default function App() {
  useKeyboardViewport();

  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <AuthProvider>
        <ToastProvider>
          <Suspense fallback={
            <main className="center-page">
              <LoadingSpinner />
            </main>
          }>
            <Routes>
              <Route path="/login" element={<Login key="login" />} />
              <Route path="/check-balance" element={<CustomerBalance />} />
              <Route path="/account-pending" element={<AccountPending />} />
              <Route path="/account-approval" element={<AccountApproval />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/sign-up" element={<Login key="signup" mode="signup" />} />
              <Route path="/forgot-password" element={<Login key="forgot" mode="forgot" />} />
              <Route path="/reset-password" element={<Login key="reset" mode="reset" />} />
              <Route path="/unauthorized" element={<Unauthorized />} />

              <Route element={<ProtectedRoute />}>
                <Route element={<Layout />}>
                  <Route index element={<Dashboard />} />
                  <Route path="orders/new" element={<NewOrder />} />
                  <Route path="transactions" element={<Transactions />} />
                  <Route path="customers" element={<Customers />} />
                  <Route path="products" element={<ProductsInventory />} />
                  <Route path="payments" element={<Payments />} />
                  <Route path="bazaars" element={<BazaarHistory />} />
                  <Route path="settings" element={<Settings />} />
                  <Route element={<ProtectedRoute superAdmin />}>
                    <Route path="users" element={<UserManagement />} />
                  </Route>

                  <Route element={<ProtectedRoute admin />}>
                    <Route path="finance" element={<Finance />} />
                    <Route path="capital" element={<FinanceRedirect tab="capital" />} />
                    <Route path="expenses" element={<FinanceRedirect tab="expenses" />} />
                    <Route path="reports" element={<Reports />} />
                  </Route>
                </Route>
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            <StartupReady />
          </Suspense>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
