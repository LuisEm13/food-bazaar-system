export async function deleteAccount({ id, actorId, caller, service, reply }) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
    return reply({ error:'Choose a valid user.' },400);
  }
  if (id === actorId) return reply({ error:'You cannot delete your own account.' },403);

  const { data:authorization, error:denial } = await caller.rpc('authorize_bazaar_user_deletion',{ p_id:id });
  if (denial) {
    const statuses = { '42501':403, PT404:404, PT409:409, PT405:405 };
    return statuses[denial.code] ? reply({ error:denial.message },statuses[denial.code])
      : reply({ error:'Could not authorize deletion. Please try again.' },503);
  }
  if (authorization !== 'authorized' && authorization !== 'complete') {
    return reply({ error:'Could not authorize deletion. Please try again.' },503);
  }

  let error;
  if (authorization === 'authorized') {
    try {
      ({ error } = await service.auth.admin.deleteUser(id,false));
    } catch (problem) { error = problem; }
  }
  // The Auth response might fail after the transaction committed. Verify the
  // resulting state in either case so a retry cannot report a false failure.
  const { data:verified, error:verificationError } = await service.rpc('verified_bazaar_user_deletion',{ p_id:id });
  if (!verificationError && verified?.id === id && verified.deleted === true && typeof verified.profile_retained === 'boolean') {
    return reply(verified);
  }
  if (error) {
    console.error('User deletion was not verified', { code:error.code, status:error.status });
  }
  return reply({ error:'Deletion could not be confirmed. Please retry.' },
    verificationError || !error ? 503 : 409);
}
