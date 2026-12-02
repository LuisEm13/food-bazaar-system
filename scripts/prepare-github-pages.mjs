import { copyFile, mkdir } from 'node:fs/promises';

const dist = new URL('../dist/',import.meta.url);
const index = new URL('index.html',dist);
await mkdir(new URL('check-balance/',dist),{ recursive:true });
await Promise.all([
  copyFile(index,new URL('404.html',dist)),
  copyFile(index,new URL('check-balance/index.html',dist)),
]);
