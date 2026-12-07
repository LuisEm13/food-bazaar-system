import { appUrl, signInWithPersistence, signupConfirmationFragment, supabase } from '../lib/supabase';
import { result, rpc, rows } from './api';

const authCallback = () => appUrl('auth/callback');
const signupCallback = () => authCallback() + signupConfirmationFragment;
export const verificationCooldownSeconds = 60; // Hosted Supabase Auth smtp_max_frequency.

export function verificationRetryAfter(error) {
  const code = error.cause?.code;
  if (code !== 'over_email_send_rate_limit' && code !== 'over_request_rate_limit' && error.cause?.status !== 429) return 0;
  const seconds = Number(error.message.match(/(\d+)\s*seconds?/i)?.[1]);
  return seconds > 0 ? seconds : verificationCooldownSeconds;
}

function emailDeliveryError(error) {
  if (error.cause?.code === 'email_address_not_authorized' || /error sending (?:confirmation|recovery) email|email address not authorized/i.test(error.message)) {
    return new Error('We could not send the email. Try again later or contact support if this continues.', { cause: error.cause ?? error });
  }
  return error;
}

export const signIn = (email, password, rememberMe) => result(
  signInWithPersistence(email.trim().toLowerCase(), password, rememberMe)
);

export async function register(name, email, password) {
  try {
    const { user, session } = await result(supabase.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: {
        data: { display_name: name.trim() },
        emailRedirectTo: signupCallback(),
      },
    }));
    // Supabase can return a fake user with no identities for a confirmed email.
    if (user?.identities?.length === 0) return { status: 'existing' };
    if (session) return { status: 'signed-in' };
    return { status: user?.confirmation_sent_at ? 'verification-requested' : 'check-email' };
  } catch (error) {
    if (['user_already_exists', 'email_exists'].includes(error.cause?.code)) return { status: 'existing' };
    if (/database error saving new user/i.test(error.message)) {
      throw new Error('Could not create the account. Try again later or contact support if this continues.', { cause: error });
    }
    throw emailDeliveryError(error);
  }
}

export const resendSignupVerification = (email) => result(supabase.auth.resend({
  type: 'signup',
  email: email.trim().toLowerCase(),
  options: { emailRedirectTo: signupCallback() },
})).catch((error) => { throw emailDeliveryError(error); });

export const signOut = (options) => result(supabase.auth.signOut(options));
export const requestReset = (email) => result(supabase.auth.resetPasswordForEmail(
  email.trim().toLowerCase(),
  { redirectTo: appUrl('reset-password') },
)).catch((error) => { throw emailDeliveryError(error); });
export const updateAccount = (values) => result(supabase.auth.updateUser(values, { emailRedirectTo: authCallback() }));
export const profileFor = (id, signal) => result(supabase.from('profiles').select('*').eq('id',id).abortSignal(signal).maybeSingle());
export const updateName = (name) => rpc('update_profile_name', { p_name: name });
export const listUsers = async () => (await rows('profiles')).filter((profile) => !profile.deleted_at || profile.auth_user_id);
export async function deleteUser(id) {
  const { data, error } = await supabase.functions.invoke('manage-bazaar-users', {
    body: { action: 'delete', id },
  });
  if (error) {
    const body = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
    throw new Error(body?.error || 'The account could not be deleted. Try again.', { cause: error });
  }
  if (data?.id !== id || data.deleted !== true || typeof data.profile_retained !== 'boolean') {
    throw new Error('Could not confirm the account was deleted. Please try again.');
  }
  return data;
}
export const setProfileEmail = (email) => updateAccount({ email });
