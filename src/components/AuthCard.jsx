import { translate as t, useLanguage } from '../localization/language';
import logo from '../assets/branding/logo.webp';

export default function AuthCard({ title, icon: Icon, children }) {
  useLanguage();
  return <main className="auth-page">
    <section className="auth-form-side"><div className="auth-content registration-card">
      <div className="auth-brand"><span className="brand-mark"><img src={logo} width="400" height="267" alt={t("KKC Food Bazaar logo")} /></span></div>
      {Icon && <span className="registration-card-icon"><Icon size={22} aria-hidden="true" /></span>}
      <h1>{title}</h1>
      {children}
    </div></section>
  </main>;
}
