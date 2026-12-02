import { deleteUser } from './authService';
import { rpc } from './api';

export const registrationChanged = 'bazaar-registration-changed';
export const pendingRegistrationCount = () => rpc('pending_registration_count');
export const reviewRegistration = (token) => rpc('review_registration_token',{ p_token:token });
export const registrationDelivery = (id) => rpc('registration_delivery_status',{ p_id:id });

export async function manageRegistration(action, { id, token, reason, role } = {}) {
  await rpc('manage_registration',{ p_action:action, p_id:id ?? null, p_token:token ?? null,
    p_reason:reason ?? null, p_role:role ?? null });
  window.dispatchEvent(new Event(registrationChanged));
}

export async function removeRegistrationAccount(id) {
  const deletion = await deleteUser(id);
  window.dispatchEvent(new Event(registrationChanged));
  return deletion;
}
