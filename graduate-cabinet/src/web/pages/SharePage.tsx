import { useEffect, useRef, useState } from 'react';
import { download, post, type PublicRecord } from '../api.ts';
import { Alert, dateTime, Facts, recordRows, STATUS, StatusBadge, TypeNote, useAction } from '../ui.tsx';

interface SharedRecord extends PublicRecord {
  programme: string;
  level: string | null;
  share: { scope: string; expiresAt: string; canDownload: boolean };
}

export function SharePage() {
  const [token] = useState(() => location.hash.slice(1));
  const [record, setRecord] = useState<SharedRecord | null>(null);
  const view = useAction();
  const copy = useAction();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // кожен запит збільшує лічильник переглядів
    started.current = true;
    void view.run(async () => setRecord(await post<SharedRecord>('/share/view', { token })));
  }, []);

  if (view.error) return <><Alert>{view.error}</Alert><p>Попросіть власника створити нове посилання або <a href="/">перевірте документ за номером</a>.</p></>;
  if (!record) return <p role="status">Завантажуємо…</p>;
  return (
    <section className="panel">
      <StatusBadge status={record.status} />
      <p>{STATUS[record.status].hint}</p>
      <TypeNote type={record.documentType} />
      <Facts rows={[['Програма', record.programme], ['Рівень', record.level ?? 'не зазначено'], ...recordRows(record)]} />
      {record.share.canDownload && <button disabled={copy.busy} onClick={() => void copy.run(() => download('POST', '/share/copy', { token }))}>Завантажити повну копію</button>}
      {record.share.scope === 'full_copy' && !record.share.canDownload && <p>Копія недоступна через поточний статус документа.</p>}
      <Alert>{copy.error}</Alert>
      <p className="hint">Власник надав доступ до {dateTime(record.share.expiresAt)}. Перегляди й завантаження фіксуються.</p>
    </section>
  );
}
