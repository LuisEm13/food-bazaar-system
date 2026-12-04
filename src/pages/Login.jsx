import { translate as t, translateError, useLanguage } from '../localization/language';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, LockKeyhole, Mail, UserRound, Wallet } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { register, requestReset, resendSignupVerification, signIn, signOut, updateAccount, verificationCooldownSeconds, verificationRetryAfter } from '../services/authService';
import { Field } from '../components/Ui';
import LoadingSpinner from '../components/LoadingSpinner';
import LanguageSelect from '../components/LanguageSelect';
import logo from '../assets/branding/logo.webp';

const copy = {
  login: { title: 'Welcome back', description: 'Sign in to manage your bazaar.', submit: 'Sign in' },
  signup: { title: 'Sign up', description: 'Create an account, verify your email, and wait for administrator approval.', submit: 'Create account' },
  forgot: { title: 'Forgot your password?', description: 'Enter the email address associated with your account.', submit: 'Send reset link' },
  reset: { title: 'Set your password', description: 'Choose a new password for your bazaar account.', submit: 'Save new password' },
};

const rememberEmailKey = 'kkc-bazaar-remembered-email';
const verificationDeadlines = new Map();
const signupMessages = {
  existing: 'If your email is already verified, you can sign in. Otherwise request a new verification link below.',
  'verification-requested': 'Verification email requested. Check your inbox and spam folder. Open the link to verify your email and continue to sign in.',
  'check-email': 'Check your inbox and spam folder for a verification link. You can request a new link below.',
};

function startVerificationCooldown(email, seconds) {
  const deadline = Date.now() + seconds * 1000;
  verificationDeadlines.set(email, deadline);
  return deadline;
}

function readRememberedEmail() {
  try { return window.localStorage.getItem(rememberEmailKey); }
  catch { return null; }
}

function saveRememberedEmail(email) {
  try {
    if (email === null) window.localStorage.removeItem(rememberEmailKey);
    else window.localStorage.setItem(rememberEmailKey, email.trim());
  } catch {
    // Login still works when browser storage is unavailable.
  }
}

async function saveBrowserPassword(email, password) {
  if (!window.PasswordCredential || !navigator.credentials?.store) return;
  try {
    await navigator.credentials.store(new window.PasswordCredential({ id:email, password }));
  } catch {
    // The password manager can decline the request.
  }
}

export default function Login({ mode = 'login' }) {
  useLanguage();
  const auth = useAuth();
  const notify = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const lock = useRef(false);
  const emailInput = useRef(null);
  const passwordInput = useRef(null);
  const [rememberedEmail] = useState(() => mode === 'login' ? readRememberedEmail() : null);
  const [rememberMe, setRememberMe] = useState(rememberedEmail !== null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState('');
  const [pendingSignup, setPendingSignup] = useState(() => {
    const email = mode === 'signup' ? location.state?.pendingVerificationEmail : '';
    return email ? { email, status: 'check-email' } : null;
  });
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState(() => location.state?.signupError ?? '');
  const [message, setMessage] = useState(() => {
    if (mode === 'login') return location.state?.signupMessage ?? '';
    return pendingSignup ? signupMessages['check-email'] : '';
  });
  const [loginEmail, setLoginEmail] = useState(() => mode === 'login' ? location.state?.verificationEmail ?? rememberedEmail ?? '' : '');
  const [now, setNow] = useState(() => Date.now());
  const login = mode === 'login';
  const signUp = mode === 'signup';
  const forgot = mode === 'forgot';
  const reset = mode === 'reset';
  const expired = reset && !auth.loading && !auth.user;
  const from = location.state?.from;
  const verificationEmail = pendingSignup?.email ?? loginEmail.trim().toLowerCase();
  const deadline = verificationDeadlines.get(verificationEmail) ?? 0;
  const resendSeconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const resendCoolingDown = resendSeconds > 0;

  useEffect(() => {
    if (!resendCoolingDown) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [resendCoolingDown]);

  useEffect(() => {
    if (!login || !rememberMe || auth.loading || auth.user || !window.PasswordCredential || !navigator.credentials?.get) return;
    const email = emailInput.current?.value.trim().toLowerCase();
    if (!email || passwordInput.current?.value) return;
    const request = new AbortController();
    navigator.credentials.get({ password:true, mediation:'silent', signal:request.signal }).then((credential) => {
      if (request.signal.aborted || readRememberedEmail() === null || !passwordInput.current || passwordInput.current.value) return;
      if (credential?.type === 'password' && credential.id.toLowerCase() === emailInput.current?.value.trim().toLowerCase()) {
        passwordInput.current.value = credential.password;
      }
    }).catch(() => {});
    return () => request.abort();
  }, [login, rememberMe, auth.loading, auth.user]);

  if ((login || (signUp && !busy)) && !auth.loading && auth.user) {
    if (auth.recovery) return <Navigate replace to="/reset-password" />;
    if (auth.profile?.approval_status === 'pending') return <Navigate replace to="/account-pending" />;
    if (!auth.profile?.active) return <Navigate replace to="/unauthorized" />;
    const destination = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.includes('\\') ? from : '/';
    return <Navigate replace to={destination} />;
  }

  function toggleRememberMe(event) {
    const checked = event.target.checked;
    setRememberMe(checked);
    if (checked) {
      saveRememberedEmail(emailInput.current?.value ?? '');
    } else {
      saveRememberedEmail(null);
      setLoginEmail('');
      if (passwordInput.current) passwordInput.current.value = '';
      setVisible(false);
      void navigator.credentials?.preventSilentAccess?.().catch(() => {});
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = new FormData(event.currentTarget);
    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    setUnverifiedEmail('');
    try {
      if (signUp) {
        const name = String(form.get('name')).trim();
        const email = String(form.get('signup_email')).trim().toLowerCase();
        const password = String(form.get('signup_password'));
        if (!name) throw new Error('Enter your full name.');
        if (password !== form.get('signup_confirm')) throw new Error('The passwords must match.');
        const { status } = await register(name, email, password);
        if (status === 'verification-requested') startVerificationCooldown(email, verificationCooldownSeconds);
        if (status !== 'existing') {
          if (status === 'signed-in') await signOut({ scope:'local' });
          navigate('/account-pending',{ replace:true, state:{ registeredEmail:email } });
          return;
        }
        setNow(Date.now());
        setPendingSignup({ email, status });
        setMessage(signupMessages[status] ?? signupMessages['check-email']);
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
        const email = String(form.get('email')).trim().toLowerCase();
        const password = form.get('password');
        await signIn(email, password, rememberMe);
        if (rememberMe) {
          saveRememberedEmail(email);
          void saveBrowserPassword(email, password);
        }
      }
    } catch (problem) {
      setError(problem.message);
      if (login && (problem.cause?.code === 'email_not_confirmed' || /email not confirmed/i.test(problem.message))) {
        setUnverifiedEmail(String(form.get('email')).trim().toLowerCase());
        setError('Verify your email before signing in. To request a new link, open Sign up.');
      }
    } finally { lock.current = false; setBusy(false); }
  }

  async function resendVerification() {
    if (lock.current) return;
    if (!pendingSignup && !emailInput.current?.reportValidity()) return;
    const email = pendingSignup?.email ?? emailInput.current.value.trim().toLowerCase();
    if ((verificationDeadlines.get(email) ?? 0) > Date.now()) return;
    setLoginEmail(email);
    lock.current = true;
    setResending(true);
    setError('');
    setMessage('');
    try {
      await resendSignupVerification(email);
      startVerificationCooldown(email, verificationCooldownSeconds);
      if (!pendingSignup) setPendingSignup({ email, status: 'check-email' });
      setMessage('Request accepted. If this email still needs verification, check your inbox and spam folder.');
    } catch (problem) {
      const retryAfter = verificationRetryAfter(problem);
      if (retryAfter) startVerificationCooldown(email, retryAfter);
      setError(retryAfter ? 'Too many requests. Wait before trying to resend the verification email.' : problem.message);
    } finally {
      setNow(Date.now());
      lock.current = false;
      setResending(false);
    }
  }

  const feedback = <>
    {message && <p className="notice success" role="status">{t(message)}</p>}
    {error && <p className="notice error" role="alert">{translateError(error)}</p>}
  </>;
  const resendButton = <button type="button" className="text-button auth-resend" disabled={busy || resending || resendCoolingDown} aria-busy={resending} onClick={resendVerification}>
    {resending ? t("Requesting verification email…") : resendSeconds ? t('Resend verification email in {seconds}s',{ seconds:resendSeconds }) : t("Resend verification email")}
  </button>;

  return <main className="auth-page">
    <section className="auth-form-side"><div className="auth-content">
      <div className="auth-brand"><span className="brand-mark"><img src={logo} width="400" height="267" alt={t("KKC Food Bazaar logo")} /></span></div>
      <h1>{pendingSignup ? t("Check your email") : t(copy[mode].title)}</h1>
      <p className="auth-description">{pendingSignup?.email ?? t(copy[mode].description)}</p>
      {pendingSignup ? <div className="auth-form">
        {feedback}
        {resendButton}
        <button type="button" className="text-button auth-resend" disabled={resending} onClick={() => {
          setPendingSignup(null);
          setMessage('');
          setError('');
        }}>{t("Use a different email")}</button>
        {pendingSignup.status === 'existing' && <p className="auth-switch">{t("Already verified? ")}<Link to="/login" state={{ from, verificationEmail: pendingSignup.email }}>{t("Sign in")}</Link></p>}
      </div> : reset && auth.loading ? <LoadingSpinner /> : expired ? <p className="notice error">{t("This link is invalid or expired. Request a new link to set your password.")}</p> : <form className="auth-form" id={mode + '-form'} name={mode + '-form'} onSubmit={submit} autoComplete="off">
        {signUp && <Field label={t("Full Name")}><div className="input-icon"><UserRound size={18} /><input name="name" placeholder={t("Enter your full name")} maxLength={120} required /></div></Field>}
        {(login || signUp || forgot) && <Field label="Email address"><div className="input-icon"><Mail size={18} /><input ref={login || signUp ? emailInput : undefined} id={mode + '-email'} type="email" name={signUp ? 'signup_email' : 'email'} value={login ? loginEmail : undefined} onChange={login || (signUp && location.state?.signupError) ? (event) => {
          setLoginEmail(event.target.value);
          setNow(Date.now());
          if (login && rememberMe) saveRememberedEmail(event.target.value);
        } : undefined} disabled={resending} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={t("Enter your email address")} required /></div></Field>}
        {!forgot && <Field label="Password"><div className="input-icon"><LockKeyhole size={18} /><input ref={login ? passwordInput : undefined} id={mode + '-password'} type={visible ? 'text' : 'password'} name={signUp ? 'signup_password' : 'password'} autoComplete={signUp ? 'new-password' : 'off'} placeholder={t("Enter your password")} minLength={signUp || reset ? 8 : undefined} required /><button type="button" className="icon-button" aria-label={visible ? t("Hide password") : t("Show password")} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></Field>}
        {signUp && <Field label={t("Confirm Password")}><div className="input-icon"><LockKeyhole size={18} /><input id="signup-confirm-password" type={visible ? 'text' : 'password'} name="signup_confirm" autoComplete="new-password" placeholder={t("Re-enter your password")} minLength={8} required /></div></Field>}
        {reset && <Field label={t("Confirm password")}><input type="password" name="confirm" minLength={8} placeholder={t("Re-enter your new password")} required /></Field>}
        {login && <div className="auth-options">
          <label className="remember-me"><input type="checkbox" name="remember_me" checked={rememberMe} onChange={toggleRememberMe} disabled={busy} />{t(" Remember me")}</label>
          <Link className="forgot-link" to="/forgot-password">{t("Forgot password?")}</Link>
        </div>}
        {feedback}
        {signUp && location.state?.signupError && resendButton}
        <button className="button primary" disabled={busy || resending}>{busy ? t("Please wait…") : t(copy[mode].submit)}</button>
      </form>}
      {login && <p className="auth-switch">{t("Need an account? ")}<Link to="/sign-up" state={{ ...location.state, pendingVerificationEmail: verificationEmail === unverifiedEmail ? unverifiedEmail : '' }}>{t("Sign up")}</Link></p>}
      {login && <div className="customer-login-access">
        <div className="customer-login-divider">{t("For customers")}</div>
        <Link className="button secondary customer-balance-link" to="/check-balance"><Wallet size={18} aria-hidden="true" />{t(" Check My Balance")}</Link>
        <p>{t("View your purchases and remaining balance. No login required.")}</p>
      </div>}
      {login && <LanguageSelect />}
      {!login && !pendingSignup && <Link className="back-link" to={expired ? '/forgot-password' : '/login'} state={location.state}><ArrowLeft size={16} />{expired ? t("Request a new link") : t("Back to sign in")}</Link>}
    </div></section>
    <div className="auth-art" aria-hidden="true" />
  </main>;
}
