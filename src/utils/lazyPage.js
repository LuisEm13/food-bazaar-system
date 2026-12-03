import { lazy } from 'react';

export class PageImportError extends Error {
  constructor(cause) {
    super('Could not load a page module.', { cause });
    this.name = 'PageImportError';
  }
}

export function lazyPage(load) {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      throw new PageImportError(error);
    }
  });
}
