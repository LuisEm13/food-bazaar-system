import { supabase } from '../lib/supabase';
import { result, save, signedImage, withImages } from './api';
export async function getSettings() {
  const data = await result(supabase.from('system_settings').select('*').eq('id', true).single());
  const images = await Promise.all(['logo', 'banner', 'menu'].map((type) => signedImage('bazaar-branding', data[type + '_path']).catch(() => null)));
  return { ...data, logo: images[0], banner: images[1], menu: images[2] };
}
export async function saveSettings(values, files) {
  return withImages('bazaar-branding', { logo_path:files?.get('logo'), banner_path:files?.get('banner'), menu_path:files?.get('menu') },
    (images) => save('system_settings', { ...values, ...images }, true));
}

export async function removeBrandingImage(asset, path) {
  const column = `${asset}_path`;
  const updated = await result(supabase.from('system_settings').update({ [column]:null })
    .eq('id', true).eq(column, path).select('id').maybeSingle());
  if (!updated) throw new Error('This upload has changed. Close this dialog and refresh Settings.');
}
