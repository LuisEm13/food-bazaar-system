import { useRef, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, LockKeyhole, Mail, UserRound } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { register, requestReset, resendSignupVerification, signIn, signOut, updateAccount } from '../services/authService';
import { Field } from '../components/Ui';
import LoadingSpinner from '../components/LoadingSpinner';
import loginArtwork from '../assets/login page backround.png';
import logo from '../assets/LOGO.png';

const copy = {
  login: { title: 'Welcome back', description: 'Sign in to manage your bazaar.', submit: 'Sign in' },
  signup: { title: 'Sign up', description: 'Use an email address approved by a bazaar administrator.', submit: 'Create account' },
  forgot: { title: 'Forgot your password?', description: 'Enter the email address associated with your account.', submit: 'Send reset link' },
  reset: { title: 'Set your password', description: 'Choose a new password for your bazaar account.', submit: 'Save new password' },
};

export default function Login({ mode = 'login' }) {
  const auth = useAuth();
  const notify = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState(mode === 'login' ? location.state?.signupMessage ?? '' : '');
  const [verificationEmail, setVerificationEmail] = useState(mode === 'login' ? location.state?.verificationEmail ?? '' : '');
  const login = mode === 'login';
  const signUp = mode === 'signup';
  const forgot = mode === 'forgot';
  const reset = mode === 'reset';
  const expired = reset && !auth.loading && !auth.user;
  const from = location.state?.from;
  if ((login || (signUp && !busy)) && !auth.loading && auth.user) return <Navigate replace to={auth.recovery ? '/reset-password' : auth.profile?.active ? (from?.startsWith('/') && !from.startsWith('//') ? from : '/') : '/unauthorized'} />;


  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = new FormData(event.currentTarget);
    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (signUp) {
        const name = String(form.get('name')).trim();
        const email = String(form.get('email')).trim().toLowerCase();
        const password = String(form.get('password'));
        if (!name) throw new Error('Enter your full name.');
        if (password !== form.get('confirm')) throw new Error('The passwords must match.');
        await register(name, email, password);
        navigate('/login', {
          replace: true,
          state: {
            from,
            verificationEmail: email,
            signupMessage: 'Check your inbox for the verification link before signing in.',
          },
        });
      } else if (forgot) {
        await requestReset(String(form.get('email')).trim());
        setMessage('If this account exists, a password reset link will arrive by email.');
      } else if (reset) {
        if (form.get('password') !== form.get('confirm')) throw new Error('The passwords must match.');
        await updateAccount({ password: form.get('password') });
        auth.clearRecovery();
        await signOut();
        notify('Password saved. Sign in with your new password.');
        navigate('/login', { replace: true });
      } else {
        await signIn(String(form.get('email')).trim(), form.get('password'), form.has('remember_me'));
      }
    } catch (problem) {
      setError(problem.message);
      if (login && /email not confirmed|not confirmed/i.test(problem.message)) {
        setVerificationEmail(String(form.get('email')).trim().toLowerCase());
        setMessage('Verify your email address before signing in.');
      }
    } finally { lock.current = false; setBusy(false); }
  }

  async function resendVerification() {
    setBusy(true);
    setError('');
    try {
      await resendSignupVerification(verificationEmail);
      setMessage('Verification email sent. Check your inbox and spam folder.');
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  return <main className="auth-page" style={{ '--login-art': `url("${loginArtwork}")` }}>
    <section className="auth-form-side"><div className="auth-content">
      <div className="auth-brand"><span className="brand-mark"><img src={logo} alt="KKC Food Bazaar logo" /></span></div>
      <h1>{copy[mode].title}</h1>
      <p className="auth-description">{copy[mode].description}</p>
      {reset && auth.loading ? <LoadingSpinner /> : expired ? <p className="notice error">This link is invalid or expired. Request a new link to set your password.</p> : <form className="auth-form" onSubmit={submit} autoComplete={login ? 'on' : 'off'}>
        {signUp && <Field label="Full Name"><div className="input-icon"><UserRound size={18} /><input name="name" placeholder="Enter your full name" maxLength={120} required /></div></Field>}
        {(login || signUp || forgot) && <Field label="Email address"><div className="input-icon"><Mail size={18} /><input type="email" name="email" autoComplete={login ? 'username' : 'off'} autoCapitalize="none" spellCheck={false} placeholder="Enter your email address" required /></div></Field>}
        {!forgot && <Field label="Password"><div className="input-icon"><LockKeyhole size={18} /><input type={visible ? 'text' : 'password'} name="password" autoComplete={login ? 'current-password' : 'off'} placeholder="Enter your password" minLength={signUp || reset ? 8 : undefined} required /><button type="button" className="icon-button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></Field>}
        {signUp && <Field label="Confirm Password"><div className="input-icon"><LockKeyhole size={18} /><input type={visible ? 'text' : 'password'} name="confirm" placeholder="Re-enter your password" minLength={8} required /></div></Field>}
        {reset && <Field label="Confirm password"><input type="password" name="confirm" minLength={8} placeholder="Re-enter your new password" required /></Field>}
        {login && <div className="auth-options">
          <label className="remember-me"><input type="checkbox" name="remember_me" /> Remember me</label>
          <Link className="forgot-link" to="/forgot-password">Forgot password?</Link>
        </div>}
        {message && <p className="notice success" role="status">{message}</p>}
        {error && <p className="notice error" role="alert">{error}</p>}
        {login && verificationEmail && <button type="button" className="text-button auth-resend" disabled={busy} onClick={resendVerification}>Resend verification email</button>}
        <button className="button primary" disabled={busy}>{busy ? 'Please wait…' : copy[mode].submit}</button>
      </form>}
      {login && <p className="auth-switch">Have an approved email? <Link to="/sign-up" state={location.state}>Sign up</Link></p>}
      {!login && <Link className="back-link" to={expired ? '/forgot-password' : '/login'} state={location.state}><ArrowLeft size={16} />{expired ? 'Request a new link' : 'Back to sign in'}</Link>}
    </div></section>
    <div className="auth-art" aria-hidden="true" />
  </main>;
}
