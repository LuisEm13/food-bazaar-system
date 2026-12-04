import { setLanguage, translate, useLanguage } from '../localization/language';
import { useId } from 'react';

export default function LanguageSelect() {
  const language = useLanguage();
  const id = useId();
  return <div className="field">
    <label htmlFor={id}>{translate('Language')}</label>
    <select id={id} value={language} onChange={(event) => setLanguage(event.target.value)}>
      <option value="fil">Tagalog</option>
      <option value="en">English</option>
    </select>
  </div>;
}
