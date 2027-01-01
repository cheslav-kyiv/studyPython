import { useEffect, useState } from 'react';
import type { DocumentType, EffectiveStatus, StoredStatus } from '../../domain/verification/status.ts';
import { download, get, messageOf, post, type Card, type HistoryItem } from '../api.ts';
import { Session } from '../session.tsx';
import { Alert, date, dateTime, DOC_TYPE, Facts, HistoryList, onSubmit, recordRows, STATUS, StatusBadge, text, TypeNote, useAction } from '../ui.tsx';

export const StaffPage = () => (
  <Session identifierLabel="Службова електронна пошта">
    {(me) => me.role === 'issuer' ? <Issuer /> : me.role === 'operator' ? <Operator />
      : <p className="panel">Ця сторінка лише для працівників. Ваші документи в <a href="/cabinet">Кабінеті випускника</a>.</p>}
  </Session>
);

type Tab = 'registry' | 'issue' | 'tickets';
const TABS: [Tab, string][] = [['registry', 'Реєстр'], ['issue', 'Видати документ'], ['tickets', 'Звернення']];

function Issuer() {
  const [tab, setTab] = useState<Tab>('registry');
  const [openId, setOpenId] = useState('');
  const open = (id: string) => { setOpenId(id); setTab('registry'); };
  return (
    <>
      <KeyNotice />
      <div className="tabs" role="group" aria-label="Розділи панелі">
        {TABS.map(([id, label]) => (
          <button key={id} className={tab === id ? '' : 'secondary'} aria-pressed={tab === id} onClick={() => { setTab(id); setOpenId(''); }}>{label}</button>
        ))}
      </div>
      {tab === 'registry' && (openId ? <Record key={openId} id={openId} onBack={() => setOpenId('')} /> : <Registry onOpen={open} />)}
      {tab === 'issue' && <Issue onIssued={open} />}
      {tab === 'tickets' && <Tickets onOpen={open} />}
    </>
  );
}

function KeyNotice() {
  const [key, setKey] = useState<{ kid: string; status: string } | null>(null);
  const { busy, error, run } = useAction();
  const load = async () => setKey(await get('/admin/keys'));
  useEffect(() => void run(load), []);
  if (error) return <Alert>{error}</Alert>;
  if (!key || key.status === 'active') return null;
  return (
    <section className="panel">
      <h2>Ключ підпису не активний</h2>
      {key.status === 'retired' ? <p>Ключ <code>{key.kid}</code> виведено з дії. Щоб видавати документи, встановіть на сервері новий ключ.</p> : (
        <>
          <p>Документи можна видавати лише після активації ключа <code>{key.kid}</code>. Звірте це значення з тим, хто створював ключ.</p>
          <button disabled={busy} onClick={() => void run(async () => { await post('/admin/keys/activate'); await load(); })}>Активувати ключ</button>
        </>
      )}
    </section>
  );
}

interface Row { id: string; number: string; documentType: DocumentType; holder: string; programme: string; issuedOn: string; status: EffectiveStatus }
const PAGE = 50;

function Registry({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const exporting = useAction();
  useEffect(() => void get<{ certificates: Row[] }>('/admin/certificates').then((r) => setRows(r.certificates), (e) => setError(messageOf(e))), []);
  if (error) return <Alert>{error}</Alert>;
  if (!rows) return <p role="status">Завантажуємо…</p>;
  const q = query.trim().toLowerCase();
  const found = rows.filter((r) => (!status || r.status === status) && (!q || `${r.number} ${r.holder} ${r.programme}`.toLowerCase().includes(q)));
  return (
    <>
      <div className="filters">
        <div><label htmlFor="r-q">Пошук за номером, ПІБ або програмою</label><input id="r-q" type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
        <div><label htmlFor="r-status">Статус</label>
          <select id="r-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Усі</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select></div>
      </div>
      <div className="row">
        <p role="status">Знайдено {found.length} з {rows.length}</p>
        <button className="secondary" disabled={exporting.busy} onClick={() => void exporting.run(() => download('GET', '/admin/export.csv'))}>Експорт CSV</button>
      </div>
      <Alert>{exporting.error}</Alert>
      <ul className="plain">
        {found.slice(0, limit).map((r) => (
          <li key={r.id} className="row">
            <span><strong>{r.number}</strong> <StatusBadge status={r.status} /><br />{r.holder}<br />{r.programme}, {date(r.issuedOn)}</span>
            <button className="secondary" aria-label={`Відкрити ${r.number}`} onClick={() => onOpen(r.id)}>Відкрити</button>
          </li>
        ))}
      </ul>
      {found.length > limit && <button className="secondary" onClick={() => setLimit(limit + PAGE)}>Показати ще</button>}
    </>
  );
}

const MAX_FILE = 10 * 1024 * 1024;
function readBase64(form: FormData): Promise<string> {
  const file = form.get('file') as File;
  if (file.size > MAX_FILE) throw new Error('Файл більший за 10 МБ.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Не вдалося прочитати файл.'));
    reader.readAsDataURL(file);
  });
}
const optional = (form: FormData, ...names: string[]) => Object.fromEntries(names.map((n) => [n, text(form, n)]).filter(([, v]) => v));

const FileField = ({ id }: { id: string }) => (
  <><label htmlFor={id}>Файл документа (PDF, JPG або PNG, до 10 МБ)</label><input id={id} name="file" type="file" required accept="application/pdf,image/jpeg,image/png" /></>
);
const ReasonField = ({ id }: { id: string }) => (
  <><label htmlFor={id}>Підстава або причина</label><input id={id} name="reason" required minLength={3} maxLength={1000} aria-describedby={`${id}-h`} />
    <p id={`${id}-h`} className="hint">Власник побачить цей текст в історії документа.</p></>
);

function Issue({ onIssued }: { onIssued: (id: string) => void }) {
  const { busy, error, run } = useAction();
  return (
    <form className="panel" onSubmit={onSubmit((f) => void run(async () => {
      const { id } = await post<{ id: string }>('/admin/certificates', {
        number: text(f, 'number'), documentType: text(f, 'documentType'), programme: text(f, 'programme'), issuedOn: text(f, 'issuedOn'),
        holder: { email: text(f, 'email'), fullName: text(f, 'fullName') }, ...optional(f, 'level', 'expiresOn', 'evidenceUrl'),
        publiclyVerifiable: f.get('public') === 'on', documentBase64: await readBase64(f), reason: text(f, 'reason'),
      });
      onIssued(id);
    }))}>
      <h2>Новий документ</h2>
      <label htmlFor="i-number">Номер</label>
      <input id="i-number" name="number" required maxLength={64} autoComplete="off" aria-describedby="i-number-h" />
      <p id="i-number-h" className="hint">Формат: серія-номер/ММРРРР. Після видачі номер не змінюється.</p>
      <label htmlFor="i-type">Тип</label>
      <select id="i-type" name="documentType">{Object.entries(DOC_TYPE).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
      <div className="filters">
        <div><label htmlFor="i-name">ПІБ власника</label><input id="i-name" name="fullName" required maxLength={200} autoComplete="off" /></div>
        <div><label htmlFor="i-email">Пошта власника</label><input id="i-email" name="email" type="email" required maxLength={254} autoComplete="off" /></div>
      </div>
      <p className="hint">На цю пошту надходитимуть коди входу. Перевірте її уважно.</p>
      <label htmlFor="i-programme">Програма</label><input id="i-programme" name="programme" required maxLength={300} />
      <div className="filters">
        <div><label htmlFor="i-level">Рівень (необов’язково)</label><input id="i-level" name="level" maxLength={100} /></div>
        <div><label htmlFor="i-issued">Дата видачі</label><input id="i-issued" name="issuedOn" type="date" required /></div>
        <div><label htmlFor="i-expires">Діє до (порожньо = безстроково)</label><input id="i-expires" name="expiresOn" type="date" /></div>
      </div>
      <label htmlFor="i-evidence">Посилання на Open Badge (необов’язково)</label><input id="i-evidence" name="evidenceUrl" type="url" placeholder="https://" pattern="https://.+" />
      <FileField id="i-file" />
      <ReasonField id="i-reason" />
      <label className="check"><input type="checkbox" name="public" defaultChecked /> Дозволити публічну перевірку за номером</label>
      <Alert>{error}</Alert>
      <button disabled={busy}>{busy ? 'Видаємо…' : 'Видати документ'}</button>
    </form>
  );
}

interface AdminCard extends Card { storedStatus: StoredStatus; holderEmail: string; history: HistoryItem[] }
const NEXT: Record<StoredStatus, [StoredStatus, string][]> = {
  active: [['suspended', 'Призупинити'], ['revoked', 'Анулювати']],
  suspended: [['active', 'Поновити дію'], ['revoked', 'Анулювати']],
  revoked: [],
};

function Record({ id, onBack }: { id: string; onBack: () => void }) {
  const [cert, setCert] = useState<AdminCard | null>(null);
  const [done, setDone] = useState('');
  const [target, setTarget] = useState<StoredStatus | ''>('');
  const { busy, error, run } = useAction();
  const load = async () => setCert(await get<AdminCard>(`/admin/certificates/${id}`));
  useEffect(() => void run(load), []);
  const act = (path: string, body: () => object | Promise<object>, message: string) => run(async () => {
    setDone('');
    await post(`/admin/certificates/${id}/${path}`, await body());
    setTarget('');
    await load();
    setDone(message);
  });

  const back = <button className="secondary" onClick={onBack}>← До реєстру</button>;
  if (!cert) return <>{back}{error ? <Alert>{error}</Alert> : <p role="status">Завантажуємо…</p>}</>;
  const next = NEXT[cert.storedStatus];
  return (
    <>
      {back}
      <Alert>{error}</Alert>
      <Alert kind="ok">{done}</Alert>
      <section className="panel">
        <StatusBadge status={cert.status} />
        <h2>{cert.holder}</h2>
        <TypeNote type={cert.documentType} />
        <Facts rows={[
          ['Пошта власника', cert.holderEmail], ['Програма', cert.programme], ['Рівень', cert.level ?? 'не зазначено'], ...recordRows(cert),
          ['Підпис емітента', cert.integrityVerified ? 'перевірено' : 'НЕ ЗБІГАЄТЬСЯ: дані змінено поза системою'],
          ['Публічна перевірка', cert.publiclyVerifiable ? 'увімкнено' : 'вимкнено'],
        ]} />
        <button className="secondary" disabled={busy} onClick={() => void run(() => download('GET', `/cabinet/certificates/${id}/copy`))}>Завантажити копію</button>
      </section>

      <section className="panel">
        <h2>Статус</h2>
        {next.length === 0 ? <p>Документ анульовано остаточно. Щоб підтвердити навчання знову, видайте документ із новим номером.</p> : (
          <form key={cert.storedStatus} onSubmit={onSubmit((f) => void act('status', () => ({ status: target, reason: text(f, 'reason') }), 'Статус змінено.'))}>
            <label htmlFor="c-status">Дія</label>
            <select id="c-status" required value={target} onChange={(e) => setTarget(e.target.value as StoredStatus | '')}>
              <option value="">Оберіть дію</option>{next.map(([s, label]) => <option key={s} value={s}>{label}</option>)}
            </select>
            <ReasonField id="c-reason" />
            {target === 'revoked' && <label className="check"><input type="checkbox" required /> Розумію, що анулювання не можна скасувати</label>}
            <button className={target === 'revoked' ? 'danger' : ''} disabled={busy}>Застосувати</button>
          </form>
        )}
      </section>

      {cert.storedStatus !== 'revoked' && (
        <details className="panel">
          <summary>Додати нову версію документа</summary>
          <form key={cert.version} onSubmit={onSubmit((f) => void act('versions', async () => ({ documentBase64: await readBase64(f), reason: text(f, 'reason'), ...optional(f, 'expiresOn') }), 'Версію додано. Попередня збережена.'))}>
            <FileField id="v-file" />
            <label htmlFor="v-expires">Діє до (порожньо = безстроково)</label><input id="v-expires" name="expiresOn" type="date" defaultValue={cert.expiresOn ?? ''} />
            <ReasonField id="v-reason" />
            <button disabled={busy}>Додати версію</button>
          </form>
        </details>
      )}
      <details className="panel">
        <summary>Виправити пошту власника</summary>
        <form key={cert.holderEmail} onSubmit={onSubmit((f) => void act('holder-email', () => ({ email: text(f, 'email') }), 'Пошту змінено, сеанси власника завершено.'))}>
          <p>Нова адреса діятиме для всіх документів цієї особи. Переконайтеся, що запит справді від власника.</p>
          <label htmlFor="e-email">Нова пошта</label><input id="e-email" name="email" type="email" required maxLength={254} autoComplete="off" />
          <button disabled={busy}>Змінити пошту</button>
        </form>
      </details>
      <details className="panel">
        <summary>{cert.publiclyVerifiable ? 'Вимкнути' : 'Увімкнути'} публічну перевірку за номером</summary>
        <form key={String(cert.publiclyVerifiable)} onSubmit={onSubmit((f) => void act('visibility', () => ({ public: !cert.publiclyVerifiable, reason: text(f, 'reason') }), 'Видимість змінено.'))}>
          <ReasonField id="p-reason" />
          <button disabled={busy}>Застосувати</button>
        </form>
      </details>
      <section className="panel"><h2>Історія</h2><HistoryList items={cert.history} /></section>
    </>
  );
}

interface Ticket { ref: string; kind: string; certificateId: string | null; contactEmail: string; claimedNumber: string | null; message: string; status: 'open' | 'resolved' | 'rejected'; resolution: string | null; createdAt: string }

function Tickets({ onOpen }: { onOpen: (id: string) => void }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [all, setAll] = useState(false);
  const { busy, error, run } = useAction();
  const load = async () => setTickets((await get<{ tickets: Ticket[] }>('/admin/tickets')).tickets);
  useEffect(() => void run(load), []);
  if (!tickets) return error ? <Alert>{error}</Alert> : <p role="status">Завантажуємо…</p>;
  const shown = tickets.filter((t) => all || t.status === 'open');
  return (
    <>
      <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Показувати закриті</label>
      <Alert>{error}</Alert>
      <p role="status">{shown.length ? `Звернень: ${shown.length}` : 'Відкритих звернень немає.'}</p>
      {shown.map((t) => (
        <section key={t.ref} className="panel" aria-label={`Звернення ${t.ref}`}>
          <h2>{t.ref}: {t.kind === 'appeal' ? 'апеляція власника' : 'звернення щодо перевірки'}</h2>
          <p>{dateTime(t.createdAt)}, <a href={`mailto:${t.contactEmail}`}>{t.contactEmail}</a>{t.claimedNumber && `, номер ${t.claimedNumber}`}</p>
          <p className="message">{t.message}</p>
          {t.certificateId && <button className="secondary" onClick={() => onOpen(t.certificateId!)}>Відкрити документ</button>}
          {t.status !== 'open' ? <p><strong>{t.status === 'resolved' ? 'Вирішено' : 'Відхилено'}:</strong> {t.resolution}</p> : (
            <form onSubmit={onSubmit((f) => void run(async () => { await post(`/admin/tickets/${t.ref}/close`, { status: text(f, 'status'), resolution: text(f, 'resolution') }); await load(); }))}>
              <label htmlFor={`s-${t.ref}`}>Рішення</label>
              <select id={`s-${t.ref}`} name="status"><option value="resolved">Вирішено</option><option value="rejected">Відхилено</option></select>
              <label htmlFor={`r-${t.ref}`}>Пояснення</label><input id={`r-${t.ref}`} name="resolution" required minLength={3} maxLength={1000} />
              <p className="hint">Система не надсилає відповідь автоматично. Напишіть заявнику окремо.</p>
              <button disabled={busy}>Закрити звернення</button>
            </form>
          )}
        </section>
      ))}
    </>
  );
}

interface Metrics { certificates: number; openTickets: number; verifications24h: number; unconfirmed24h: number }
interface Integrity { intact: boolean; firstBrokenSeq: number | null; headSeq: number; headHash: string | null }

function Operator() {
  const [data, setData] = useState<[Metrics, Integrity] | null>(null);
  const { error, run } = useAction();
  useEffect(() => void run(async () => setData(await Promise.all([get<Metrics>('/ops/metrics'), get<Integrity>('/ops/audit/integrity')]))), []);
  if (!data) return error ? <Alert>{error}</Alert> : <p role="status">Завантажуємо…</p>;
  const [m, i] = data;
  return (
    <section className="panel">
      <h2>Стан сервісу</h2>
      <Facts rows={[['Документів', m.certificates], ['Відкритих звернень', m.openTickets], ['Перевірок за добу', m.verifications24h], ['З них непідтверджених', m.unconfirmed24h],
        ['Журнал аудиту', i.intact ? 'цілісний' : `ПОШКОДЖЕНО із запису ${i.firstBrokenSeq}`], ['Останній запис', i.headSeq], ['Контрольний хеш', <code>{i.headHash}</code>]]} />
      <p className="hint">Змінювати документи може лише емітент.</p>
    </section>
  );
}
