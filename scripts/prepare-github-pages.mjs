import { copyFile, mkdir } from 'node:fs/promises';

const dist = new URL('../dist/',import.meta.url);
const index = new URL('index.html',dist);
const routes = ['check-balance','account-approval','account-pending','account-status','auth/callback','login','sign-up','forgot-password','reset-password','users'];
await Promise.all([
  copyFile(index,new URL('404.html',dist)),
  ...routes.map(async (route) => {
    await mkdir(new URL(route+'/',dist),{ recursive:true });
    await copyFile(index,new URL(route+'/index.html',dist));
  }),
]);
