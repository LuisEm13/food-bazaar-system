import { supabase } from '../lib/supabase';

export async function result(promise) {
  const { data, error } = await promise;
  if (error) {
    const messages = { '42501': 'You do not have permission to perform this action.', '23505': 'That record already exists.', '23514': 'Check the values entered and try again.', '23503': 'A related record is no longer available.', PGRST205: 'The bazaar database has not been installed. See the project setup guide.', PGRST202: 'The bazaar database migration is required.', '22P02': 'Enter a valid value for each field.' };
    throw new Error(messages[error.code] || (error.message || 'The request could not be completed.'), { cause:error });
  }
  return data;
}

export async function rows(table, select = '*', order = 'created_at') {
  const records = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const page = await result(supabase.from(table).select(select).order(order, { ascending: false }).order('id').range(offset, offset + size - 1));
    records.push(...page);
    if (page.length < size) return records;
  }
}
export const save = (table, values, id) => result((id ? supabase.from(table).update(values).eq('id', id) : supabase.from(table).insert(values)).select().single());
export const rpc = (name, args = {}) => result(supabase.rpc(name, args));

async function upload(bucket, file) {
  if (!file?.size) return undefined;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('Choose a JPG, PNG or WebP image under 5 MB.');
  const path = crypto.randomUUID() + '.' + file.type.split('/')[1];
  await result(supabase.storage.from(bucket).upload(path, file));
  return path;
}
export async function withImages(bucket, files, persist) {
  const paths = {};
  let persisting = false;
  try {
    for (const [key, file] of Object.entries(files)) {
      const path = await upload(bucket, file);
      if (path) paths[key] = path;
    }
    persisting = true;
    return await persist(paths);
  } catch (error) {
    // A network failure during the database write may still leave a committed record.
    const knownRejection = ['P0001','42501','23502','23503','23505','23514','22P02','22003','PGRST202','PGRST204','PGRST205'].includes(error.cause?.code);
    if ((!persisting || knownRejection) && Object.keys(paths).length) {
      await supabase.storage.from(bucket).remove(Object.values(paths)).catch(() => {});
    }
    throw error;
  }
}
export async function signedImage(bucket, path) {
  if (!path) return null;
  const { signedUrl } = await result(supabase.storage.from(bucket).createSignedUrl(path, 3600));
  return signedUrl;
}
