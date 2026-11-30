
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import AuthProvider from './hooks/AuthProvider';
import ToastProvider from './hooks/ToastProvider';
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
const Capital = lazy(() => import('./pages/Capital'));
const Expenses = lazy(() => import('./pages/Expenses'));
const Payments = lazy(() => import('./pages/Payments'));
const BazaarHistory = lazy(() => import('./pages/BazaarHistory'));
const Reports = lazy(() => import('./pages/Reports'));
const Settings = lazy(() => import('./pages/Settings'));

export default function App() {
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

                  <Route element={<ProtectedRoute admin />}>
                    <Route path="capital" element={<Capital />} />
                    <Route path="expenses" element={<Expenses />} />
                    <Route path="reports" element={<Reports />} />
                  </Route>
                </Route>
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
