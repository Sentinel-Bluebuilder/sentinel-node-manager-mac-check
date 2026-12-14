import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MIcon } from './MIcon';
import { setLocale, t, useLocale } from '../i18n';
import { LOCALES, type Locale } from '../i18n/config';
import { useApp } from '../store/app';
import './language-picker.css';

/** Language menu: each language is written in itself, so it can be found from any other. */
export function LanguagePicker({ wide = false }: { wide?: boolean }) {
  const locale = useLocale((s) => s.locale);
  const pushToast = useApp((s) => s.pushToast);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const current = LOCALES.find((l) => l.code === locale) ?? LOCALES[0];

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const choose = async (code: Locale) => {
    setOpen(false);
    button.current?.focus();
    try {
      await setLocale(code);
    } catch (err) {
      pushToast({ title: t('Could not change the language'), body: (err as Error).message, tone: 'error' });
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false);
      button.current?.focus();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || !list.current) return;
    e.preventDefault();
    const items = [...list.current.querySelectorAll('button')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + step + items.length) % items.length]?.focus();
  };

  return (
    <div className="lang no-drag" ref={root} onKeyDown={open ? onKey : undefined}>
      <button type="button" ref={button} className="lang-button" data-wide={wide || undefined} aria-haspopup="menu" aria-expanded={open}
        aria-label={`${t('Language')}: ${current.label}`} title={t('Language')} onClick={() => setOpen((o) => !o)}>
        <MIcon name="language" size={16} />
        <span>{wide ? current.label : current.code.toUpperCase()}</span>
        <MIcon name="expand_more" size={14} />
      </button>
      {open && (
        <div className="lang-menu" role="menu" aria-label={t('Language')} ref={list}>
          {LOCALES.map((l) => (
            <button type="button" key={l.code} role="menuitemradio" aria-checked={l.code === locale} lang={l.code} onClick={() => void choose(l.code)}>
              <span>{l.label}</span>
              {l.code === locale && <MIcon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
