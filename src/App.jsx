
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useLayoutEffect } from 'react';
import AuthProvider from './hooks/AuthProvider';
import ToastProvider from './hooks/ToastProvider';
import useKeyboardViewport from './hooks/useKeyboardViewport';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import RouteLoading from './components/RouteLoading';
import Login from './pages/Login';
import AuthCallback from './pages/AuthCallback';
import Unauthorized from './pages/Unauthorized';
import { lazyPage } from './utils/lazyPage';
import { syncLanguageRoute } from './localization/language';

const Dashboard = lazyPage(() => import('./pages/Dashboard'));
const NewOrder = lazyPage(() => import('./pages/NewOrder'));
const Transactions = lazyPage(() => import('./pages/Transactions'));
const Customers = lazyPage(() => import('./pages/Customers'));
const ProductsInventory = lazyPage(() => import('./pages/ProductsInventory'));
const Finance = lazyPage(() => import('./pages/Finance'));
const Payments = lazyPage(() => import('./pages/Payments'));
const BazaarHistory = lazyPage(() => import('./pages/BazaarHistory'));
const Reports = lazyPage(() => import('./pages/Reports'));
const Settings = lazyPage(() => import('./pages/Settings'));
const CustomerBalance = lazyPage(() => import('./pages/CustomerBalance'));
const AccountApproval = lazyPage(() => import('./pages/AccountApproval'));
const AccountPending = lazyPage(() => import('./pages/AccountPending'));
const UserManagement = lazyPage(() => import('./pages/UserManagement'));

function FinanceRedirect({ tab }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return <Navigate replace to={{ pathname:'/finance', search:'?' + params.toString() }} />;
}

function RouteLanguage() {
  const { pathname } = useLocation();
  useLayoutEffect(() => syncLanguageRoute(pathname),[pathname]);
  return null;
}

export default function App() {
  useKeyboardViewport();

  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <RouteLanguage />
      <AuthProvider>
        <ToastProvider>
          <Routes>
            <Route element={<RouteLoading><Outlet /></RouteLoading>}>
              <Route path="/login" element={<Login key="login" />} />
              <Route path="/check-balance" element={<CustomerBalance />} />
              <Route path="/account-pending" element={<AccountPending />} />
              <Route path="/account-status" element={<AccountPending />} />
              <Route path="/account-approval" element={<AccountApproval />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/sign-up" element={<Login key="signup" mode="signup" />} />
              <Route path="/forgot-password" element={<Login key="forgot" mode="forgot" />} />
              <Route path="/reset-password" element={<Login key="reset" mode="reset" />} />
              <Route path="/unauthorized" element={<Unauthorized />} />
            </Route>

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
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
