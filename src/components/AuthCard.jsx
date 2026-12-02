import loginArtwork from '../assets/login page backround.png';
import logo from '../assets/LOGO.png';

export default function AuthCard({ title, icon: Icon, children }) {
  return <main className="auth-page" style={{ '--login-art':'url("' + loginArtwork + '")' }}>
    <section className="auth-form-side"><div className="auth-content registration-card">
      <div className="auth-brand"><span className="brand-mark"><img src={logo} alt="KKC Food Bazaar logo" /></span></div>
      {Icon && <span className="registration-card-icon"><Icon size={22} aria-hidden="true" /></span>}
      <h1>{title}</h1>
      {children}
    </div></section>
  </main>;
}
