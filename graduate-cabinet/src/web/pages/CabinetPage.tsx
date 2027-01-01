import { useEffect, useState } from 'react';
import type { EffectiveStatus } from '../../domain/verification/status.ts';
import { del, download, get, messageOf, post, type Card, type CardDetails, type Share } from '../api.ts';
import { Alert, date, dateTime, DOC_TYPE, Facts, HistoryList, onSubmit, recordRows, STATUS, StatusBadge, text, TypeNote, useAction } from '../ui.tsx';
import { Session } from '../session.tsx';

export const CabinetPage = () => (
  <Session identifierLabel="Електронна пошта або номер сертифіката">
    {(me) => me.role === 'owner' ? <Certificates /> : <p className="panel">Це службовий обліковий запис. Перейдіть до <a href="/staff">службової панелі</a>.</p>}
  </Session>
);

function Certificates() {
  const [items, setItems] = useState<Card[] | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<EffectiveStatus | ''>('');
  const [type, setType] = useState('');
  const [openId, setOpenId] = useState('');
  useEffect(() => void get<{ certificates: Card[] }>('/cabinet/certificates').then((r) => setItems(r.certificates), (e) => setError(messageOf(e))), []);

  if (error) return <Alert>{error}</Alert>;
  if (!items) return <p role="status">Завантажуємо…</p>;
  if (openId) return <Details id={openId} onBack={() => setOpenId('')} />;
  const shown = items.filter((c) => (!status || c.status === status) && (!type || c.documentType === type));
  return (
    <>
      <div className="filters">
        <div><label htmlFor="f-status">Статус</label>
          <select id="f-status" value={status} onChange={(e) => setStatus(e.target.value as EffectiveStatus | '')}>
            <option value="">Усі</option>
            {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select></div>
        <div><label htmlFor="f-type">Тип документа</label>
          <select id="f-type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Усі</option>
            {Object.entries(DOC_TYPE).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select></div>
      </div>
      <p role="status">Показано {shown.length} з {items.length}</p>
      <ul className="cards">
        {shown.map((c) => (
          <li key={c.id} className="panel">
            <StatusBadge status={c.status} />
            <h2>{c.programme}</h2>
            <p>{DOC_TYPE[c.documentType].label}<br />{c.number}, видано {date(c.issuedOn)}</p>
            <button className="secondary" aria-label={`Відкрити ${c.number}`} onClick={() => setOpenId(c.id)}>Відкрити</button>
          </li>
        ))}
      </ul>
    </>
  );
}

const PURPOSE: Record<string, string> = { employment: 'Працевлаштування', partnership: 'Партнерство', commission: 'Комісія', other: 'Інше' };
const SHARE_STATE: Record<Share['state'], string> = { active: 'Діє', revoked: 'Відкликано', expired: 'Строк минув', exhausted: 'Ліміт переглядів вичерпано' };
const ACCESS: Record<string, string> = { FULL_COPY_DOWNLOADED: 'Завантажено повну копію', VERIFY_QUERIED: 'Перевірено статус', SHARE_TOKEN_CREATED: 'Створено посилання', SHARE_TOKEN_REVOKED: 'Відкликано посилання' };
const ACTOR: Record<string, string> = { owner: 'ви', issuer: 'емітент', verifier: 'перевіряльник', operator: 'оператор', system: 'система' };

function Details({ id, onBack }: { id: string; onBack: () => void }) {
  const [cert, setCert] = useState<CardDetails | null>(null);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [ticket, setTicket] = useState('');
  const load = useAction();
  const copy = useAction();
  const share = useAction();
  const appeal = useAction();
  const refresh = async () => setCert(await get<CardDetails>(`/cabinet/certificates/${id}`));
  useEffect(() => void load.run(refresh), [id]);

  const back = <button className="secondary" onClick={onBack}>← До списку</button>;
  if (!cert) return <>{back}{load.error ? <Alert>{load.error}</Alert> : <p role="status">Завантажуємо…</p>}</>;
  return (
    <>
      {back}
      <section className="panel">
        <StatusBadge status={cert.status} />
        <h2>{cert.programme}</h2>
        <TypeNote type={cert.documentType} />
        <Facts rows={[
          ['Власник', cert.holder], ['Рівень', cert.level ?? 'не зазначено'], ...recordRows(cert),
          ['Підпис емітента', cert.integrityVerified ? 'перевірено' : 'не збігається, зверніться до підтримки'],
          ['Публічна перевірка за номером', cert.publiclyVerifiable ? 'увімкнено' : 'вимкнено'],
          ['Доказ / Open Badge', cert.evidenceUrl ? <a href={cert.evidenceUrl} rel="noreferrer" target="_blank">Відкрити метадані (нова вкладка)</a> : 'не додано'],
        ]} />
        <button disabled={copy.busy} onClick={() => void copy.run(async () => { await download('GET', `/cabinet/certificates/${id}/copy`); await refresh(); })}>Завантажити повну копію</button>
        <Alert>{copy.error}</Alert>
      </section>

      <section className="panel">
        <h2>Посилання для перевіряльників</h2>
        <form onSubmit={onSubmit((f) => void share.run(async () => {
          const max = text(f, 'maxViews');
          const label = text(f, 'label');
          const created = await post<{ url: string }>(`/cabinet/certificates/${id}/shares`, {
            scope: text(f, 'scope'), purpose: text(f, 'purpose'), ttlHours: Number(text(f, 'ttl')), label, ...(max ? { maxViews: Number(max) } : {}),
          });
          setLink(created.url);
          setCopied(false);
          await refresh();
        }))}>
          <div className="filters">
            <div><label htmlFor="s-scope">Що побачить отримувач</label>
              <select id="s-scope" name="scope"><option value="status">Статус і програму</option><option value="full_copy">Також повну копію з ПІБ</option></select></div>
            <div><label htmlFor="s-purpose">Призначення</label>
              <select id="s-purpose" name="purpose">{Object.entries(PURPOSE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div><label htmlFor="s-ttl">Діє</label>
              <select id="s-ttl" name="ttl" defaultValue="168"><option value="24">1 день</option><option value="168">7 днів</option><option value="720">30 днів</option><option value="2160">90 днів</option></select></div>
            <div><label htmlFor="s-max">Ліміт переглядів (необов’язково)</label>
              <input id="s-max" name="maxViews" type="number" min={1} max={1000} /></div>
          </div>
          <label htmlFor="s-label">Нотатка для себе (необов’язково)</label>
          <input id="s-label" name="label" maxLength={120} />
          <Alert>{share.error}</Alert>
          <button disabled={share.busy}>Створити посилання</button>
        </form>
        {link && (
          <div className="alert ok" role="status">
            <p>Посилання створено. Скопіюйте його зараз: вдруге його не показуємо.</p>
            <p><code>{link}</code></p>
            <button className="secondary" onClick={() => void share.run(async () => { await navigator.clipboard.writeText(link); setCopied(true); })}>{copied ? 'Скопійовано' : 'Копіювати'}</button>
          </div>
        )}
        {cert.shares.length > 0 && (
          <ul className="plain">{cert.shares.map((s) => (
            <li key={s.id} className="row">
              <span>
                <strong>{s.label || PURPOSE[s.purpose]}</strong>: {SHARE_STATE[s.state]}, до {dateTime(s.expiresAt)}<br />
                {s.scope === 'full_copy' ? 'З повною копією' : 'Лише статус і програма'}. Переглядів: {s.viewCount}{s.maxViews ? ` з ${s.maxViews}` : ''}, завантажень: {s.downloadCount}
              </span>
              {s.state !== 'revoked' && s.state !== 'expired' && <button className="secondary" aria-label={`Відкликати посилання ${s.label || PURPOSE[s.purpose]}`} onClick={() => void share.run(async () => { await del(`/cabinet/shares/${s.id}`); await refresh(); })}>Відкликати</button>}
            </li>
          ))}</ul>
        )}
      </section>

      <section className="panel">
        <h2>Історія документа</h2>
        <HistoryList items={cert.history} />
        <h2>Історія доступів</h2>
        {cert.accessLog.length === 0 ? <p>Звернень ще не було.</p> : (
          <ol className="plain">{cert.accessLog.map((e, i) => <li key={i}>{dateTime(e.at)}: {ACCESS[e.type] ?? e.type} ({ACTOR[e.by]}{e.via === 'share_token' ? ', за посиланням' : e.via === 'number' ? ', за номером' : ''})</li>)}</ol>
        )}
      </section>

      <section className="panel">
        <h2>Запит на перевірку чи оновлення даних</h2>
        <p>Статус і дані змінює лише емітент. Опишіть, що не так, і ми зареєструємо звернення.</p>
        {ticket ? <Alert kind="ok">Звернення зареєстровано. Номер: <strong>{ticket}</strong></Alert> : (
          <form onSubmit={onSubmit((f) => void appeal.run(async () => setTicket((await post<{ ref: string }>(`/cabinet/certificates/${id}/appeals`, { message: text(f, 'message') })).ref)))}>
            <label htmlFor="a-message">Повідомлення</label>
            <textarea id="a-message" name="message" required minLength={10} maxLength={4000} rows={4} />
            <Alert>{appeal.error}</Alert>
            <button className="secondary" disabled={appeal.busy}>Надіслати</button>
          </form>
        )}
      </section>
    </>
  );
}
