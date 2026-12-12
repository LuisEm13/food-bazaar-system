import { useLayoutEffect, useRef } from 'react';
import { readDraft, writeDraft } from './useDraft';

function fields(form) {
  return Array.from(form.elements).filter((field) => (
    (field.name || field.dataset.draftField) && !field.readOnly && !field.disabled && !field.hasAttribute('data-draft-managed')
    && ['INPUT','SELECT','TEXTAREA'].includes(field.tagName)
    && !['password','hidden','button','submit','reset','radio'].includes(field.type)
    && !/password|token|secret|confirm/i.test(field.name)
  ));
}

export function useDraftFields(key, sessionFields = [], formVersion) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (!key || !ref.current) return;
    const form = ref.current;
    const restored = new WeakSet();
    function visit(callback) {
      const count = new Map();
      for (const input of fields(form)) {
        const name = input.dataset.draftField || input.name;
        const index = count.get(name) ?? 0;
        count.set(name,index+1);
        callback(input,name,'input:'+name+':'+index);
      }
    }
    function restore() {
      visit((input, name, field) => {
        if (restored.has(input)) return;
        const value = readDraft(key,field);
        if (value === undefined || input.type === 'file') return;
        if (input.tagName === 'SELECT' && !Array.from(input.options).some((option) => option.value === value)) return;
        restored.add(input);
        if (input.type === 'checkbox') input.checked = value;
        else if (input.value !== value) input.value = value;
      });
    }
    function capture(event) {
      visit((input,name,field) => {
        if (input !== event.target) return;
        restored.add(input);
        if (input.type === 'file') {
          writeDraft(key,'file:'+name,Boolean(input.files?.length),Boolean(form.dataset.draftSession));
          return;
        }
        writeDraft(key,field,input.type === 'checkbox' ? input.checked : input.value,
          form.dataset.draftSession?.split(' ').includes(name));
      });
    }
    restore();
    const observer = new MutationObserver(restore);
    observer.observe(form,{ childList:true,subtree:true });
    form.addEventListener('input',capture);
    form.addEventListener('change',capture);
    return () => {
      observer.disconnect();
      form.removeEventListener('input',capture);
      form.removeEventListener('change',capture);
    };
  },[key,formVersion]);
  return { ref, 'data-draft-session':sessionFields.join(' ') };
}
