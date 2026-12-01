import { signInWithPersistence, supabase } from '../lib/supabase';
import { result, rpc, rows } from './api';

const authCallback = () => `${window.location.origin}/auth/callback`;

export const signIn = (email, password, rememberMe) => result(
  signInWithPersistence(email.trim().toLowerCase(), password, rememberMe)
);

export const register = (name, email, password) => result(supabase.auth.signUp({
  email: email.trim().toLowerCase(),
  password,
  options: {
    data: { display_name: name.trim() },
    emailRedirectTo: authCallback(),
  },
})).catch((error) => {
  if (/error sending confirmation email/i.test(error.message)) {
    throw new Error('We could not send your verification email. Ask a bazaar administrator to check the email service, then try signing up again.', { cause: error });
  }
  if (error.cause?.code === 'unexpected_failure' || /database error saving new user/i.test(error.message)) {
    throw new Error('Could not create the account. Check that you entered the exact email address approved by your bazaar administrator. If it matches, ask the administrator to check your signup approval.', { cause: error });
  }
  throw error;
});

export const resendSignupVerification = (email) => result(supabase.auth.resend({
  type: 'signup',
  email: email.trim().toLowerCase(),
  options: { emailRedirectTo: authCallback() },
}));

export const signOut = (options) => result(supabase.auth.signOut(options));
export const requestReset = (email) => result(supabase.auth.resetPasswordForEmail(
  email.trim().toLowerCase(),
  { redirectTo: `${window.location.origin}/reset-password` },
));
export const updateAccount = (values) => result(supabase.auth.updateUser(values, { emailRedirectTo: authCallback() }));
export const profileFor = (id) => result(supabase.from('profiles').select('*').eq('id', id).maybeSingle());
export const updateName = (name) => rpc('update_profile_name', { p_name: name });
export const listUsers = () => rows('profiles');
export const setProfileEmail = (email) => updateAccount({ email });
