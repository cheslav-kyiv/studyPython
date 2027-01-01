import { useEffect, useRef, useState } from 'react';
import { ApiFailure, get, post, type PublicConfig, type PublicRecord } from '../api.ts';
import { Alert, Facts, onSubmit, recordRows, STATUS, StatusBadge, text, TypeNote, useAction } from '../ui.tsx';

export function VerifyPage() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [record, setRecord] = useState<PublicRecord | null>(null);
  const [failedNumber, setFailedNumber] = useState<string | null>(null);
  const [needCaptcha, setNeedCaptcha] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaRound, setCaptchaRound] = useState(0);
  const { busy, error, run } = useAction();

  useEffect(() => void get<PublicConfig>('/config').then(setConfig, () => {}), []);

  const check = (number: string) =>
    run(async () => {
      setRecord(null);
      setFailedNumber(null);
      try {
        setRecord(await post<PublicRecord>('/verify', { number, ...(captchaToken ? { captchaToken } : {}) }));
      } finally {
        // Токен капчі одноразовий.
        setCaptchaToken('');
        setCaptchaRound((n) => n + 1);
      }
    }, (e) => {
      if (!(e instanceof ApiFailure)) return;
      if (e.code === 'captcha_required') setNeedCaptcha(true);
      if (e.code === 'not_confirmed') setFailedNumber(number);
    });

  return (
    <>
      <p>Введіть номер, указаний на документі. Ви побачите статус і реквізити, без персональних даних власника.</p>
      <form className="panel" onSubmit={onSubmit((f) => void check(text(f, 'number')))}>
        <label htmlFor="number">Номер документа</label>
        <input id="number" name="number" required maxLength={64} placeholder="CIP-0030/082022" autoComplete="off" spellCheck={false} aria-describedby="number-hint" />
        <p id="number-hint" className="hint">Формат: серія-номер/ММРРРР.</p>
        {needCaptcha && config?.captchaSiteKey && <Turnstile key={captchaRound} siteKey={config.captchaSiteKey} onToken={setCaptchaToken} />}
        <button disabled={busy}>{busy ? 'Перевіряємо…' : 'Перевірити'}</button>
      </form>

      <Alert>{error}</Alert>
      <div aria-live="polite">
        {record && (
          <section className="panel" aria-label="Результат перевірки">
            <StatusBadge status={record.status} />
            <p>{STATUS[record.status].hint}</p>
            <TypeNote type={record.documentType} />
            <Facts rows={recordRows(record)} />
            <p className="hint">Щоб побачити програму або повну копію, попросіть власника надіслати посилання з Кабінету випускника.</p>
          </section>
        )}
      </div>
      <Escalation key={failedNumber ?? ''} number={failedNumber} supportEmail={config?.supportEmail} />
    </>
  );
}

function Escalation({ number, supportEmail }: { number: string | null; supportEmail: string | undefined }) {
  const [ref, setRef] = useState('');
  const { busy, error, run } = useAction();
  return (
    <details className="panel" open={number !== null}>
      <summary>Не вдалося перевірити? Надішліть звернення</summary>
      {ref ? <Alert kind="ok">Звернення зареєстровано. Номер: <strong>{ref}</strong></Alert> : (
        <form onSubmit={onSubmit((f) => void run(async () => {
          const claimed = text(f, 'claimed');
          setRef((await post<{ ref: string }>('/tickets', { contactEmail: text(f, 'email'), message: text(f, 'message'), ...(claimed ? { number: claimed } : {}) })).ref);
        }))}>
          <label htmlFor="t-number">Номер документа (необов’язково)</label>
          <input id="t-number" name="claimed" defaultValue={number ?? ''} maxLength={64} autoComplete="off" />
          <label htmlFor="t-email">Ваша електронна пошта</label>
          <input id="t-email" name="email" type="email" required maxLength={254} autoComplete="email" />
          <label htmlFor="t-message">Що потрібно з’ясувати</label>
          <textarea id="t-message" name="message" required minLength={10} maxLength={4000} rows={4} />
          <Alert>{error}</Alert>
          <button className="secondary" disabled={busy}>Надіслати звернення</button>
        </form>
      )}
      {supportEmail && <p className="hint">Або напишіть на <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.</p>}
    </details>
  );
}

function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (t: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let widget: string | undefined;
    let gone = false;
    const api = () => (window as any).turnstile;
    const render = () => {
      if (!gone && box.current) widget = api().render(box.current, { sitekey: siteKey, language: 'uk', callback: onToken });
    };
    if (api()) render();
    else {
      const script = Object.assign(document.createElement('script'), {
        src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true, onload: render,
      });
      document.head.append(script);
    }
    return () => {
      gone = true;
      if (widget) api().remove(widget);
    };
  }, [siteKey, onToken]);
  return <div ref={box} />;
}
