import { useState, type FormEvent, type ReactNode } from 'react';
import type { DocumentType, EffectiveStatus } from '../domain/verification/status.ts';
import { messageOf, type HistoryItem, type PublicRecord } from './api.ts';

export const STATUS: Record<EffectiveStatus, { icon: string; label: string; hint: string }> = {
  active: { icon: '✓', label: 'Чинний', hint: 'Документ видано й він чинний на сьогодні.' },
  suspended: { icon: '‖', label: 'Призупинений', hint: 'Дію документа тимчасово зупинив емітент.' },
  revoked: { icon: '✕', label: 'Анульований', hint: 'Емітент анулював документ. Він не підтверджує зазначених відомостей.' },
  expired: { icon: '⏱', label: 'Строк дії минув', hint: 'Документ було видано, але строк його дії закінчився.' },
};

export const DOC_TYPE: Record<DocumentType, { label: string; note: string }> = {
  school_certificate: {
    label: 'Навчальний сертифікат школи ВАГ',
    note: 'Підтверджує навчання у школі ВАГ. Не є рішенням про присвоєння професійної кваліфікації.',
  },
  qualification_record: {
    label: 'Запис про кваліфікаційний статус у реєстрі ВАГ',
    note: 'Запис асоціації. Не замінює державних процедур і рішень Національного агентства кваліфікацій.',
  },
};

export const date = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('uk-UA');
export const dateTime = (iso: string) => new Date(iso).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });

export const StatusBadge = ({ status }: { status: EffectiveStatus }) => (
  <span className={`badge ${status}`}><span aria-hidden="true">{STATUS[status].icon}</span> {STATUS[status].label}</span>
);

export const TypeNote = ({ type }: { type: DocumentType }) => (
  <div className={`type ${type}`}>
    <strong>{DOC_TYPE[type].label}</strong>
    <p>{DOC_TYPE[type].note}</p>
  </div>
);

export const Facts = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
);

export const recordRows = (r: PublicRecord): [string, ReactNode][] => [
  ['Номер', r.number],
  ['Орган видачі', r.issuer],
  ['Дата видачі', date(r.issuedOn)],
  ['Строк дії', r.expiresOn ? `до ${date(r.expiresOn)}` : 'не обмежено'],
  ['Версія документа', r.version],
  ['SHA-256 документа', <code>{r.integrity.sha256}</code>],
  ['Ключ підпису емітента', <code>{r.integrity.kid}</code>],
];

export const Alert = ({ children, kind = 'error' }: { children: ReactNode; kind?: 'error' | 'ok' }) =>
  children ? <p className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</p> : null;

/** Спільна логіка форм: блокування повторного надсилання та показ помилки. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<void>, onError?: (e: unknown) => void) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(messageOf(e));
      onError?.(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export const onSubmit = (fn: (form: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  fn(new FormData(e.currentTarget));
};
export const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

const HISTORY: Record<string, string> = { CERTIFICATE_ISSUED: 'Видано', STATUS_CHANGED: 'Змінено статус', VERSION_ADDED: 'Додано версію', VISIBILITY_CHANGED: 'Змінено публічну видимість' };
export const HistoryList = ({ items }: { items: HistoryItem[] }) => (
  <ol className="plain">{items.map((h, i) => (
    <li key={i}><strong>{HISTORY[h.type] ?? h.type}</strong>{h.type === 'STATUS_CHANGED' && h.fromStatus ? `: ${STATUS[h.fromStatus].label} → ${STATUS[h.toStatus].label}` : ''}, {dateTime(h.at)}<br />Причина: {h.reason}</li>
  ))}</ol>
);
