# Публічна перевірка й Кабінет випускника ГС «ВАГ»

Модуль рівня Tier 3 (`uaguides.com`): публічна перевірка документів за номером і кабінет, у якому випускник завантажує свою копію та ділиться нею на власних умовах.

## Стан готовності

| Елемент | Стан |
|---|---|
| Перевірка, кабінет, посилання, RBAC/ABAC, журнал, версії, підпис | 🟡 Реалізовано, покрито автотестами на PostgreSQL 16. У production не розгорнуто |
| Cloudflare Turnstile | 🟡 Код є, логіку перевірено на заглушці. З реальними ключами не перевірено |
| Пошта через SMTP | 🟡 Код є. З реальним сервером не перевірено |
| Обмін з QIP | 🔵 Є порт `src/adapters/qip/port.ts` і локальна реалізація. Мережевого контракту QIP немає |
| EIP Core | 🔵 Модуль до нього не звертається |
| Службова панель `/staff` для емітента й оператора | 🟡 Реалізовано, перевірено в браузері |
| OIDC/MFA для працівників, підпис в HSM або офлайн | 🔵 Не реалізовано: службовий вхід захищає лише код із пошти |

## Межі відповідальності

```mermaid
flowchart TB
  subgraph T3["Tier 3: uaguides.com (цей модуль)"]
    V[Перевіряльник] --> API
    G[Випускник] --> API
    API["src/api + src/web"] --> DOM["src/domain/verification<br/>статуси, політики, токени"]
    API --> PORT["src/adapters/qip<br/>читання станів + журнал"]
  end
  subgraph ISS["ГС «ВАГ»: емітент"]
    I[Комісія] -->|видача, статуси, ключі| API
  end
  subgraph OPS["Оператор за SLA"]
    O[Технічна команда] -->|метрики, знеособлений журнал| API
  end
  PORT -.->|заплановано| QIP["Tier 2: QIP"]
  QIP -.-> EIP["Tier 0–1: EIP Core (без змін)"]
```

| Дія | Перевіряльник | Власник | Оператор | Емітент |
|---|---|---|---|---|
| Статус за номером (без ПІБ) | ✅ | ✅ | ✅ | ✅ |
| Повна копія | лише з токеном `full_copy` | свої | ❌ | ✅ |
| Створити чи відкликати посилання | ❌ | свої | ❌ | ❌ |
| Апеляція | ❌ (є звернення) | ✅ | ❌ | розглядає |
| Видача, зміна статусу, ключі, експорт | ❌ | ❌ | ❌ | ✅ |
| Журнал | ❌ | доступи до своїх документів | знеособлений | повний |

Права перевіряються двічі: у `src/domain/verification/policy.ts` та в PostgreSQL (`migrations/001_init.sql`). Роль `gc_operator` не має прав запису. Тригери пропускають зміну реєстру лише від активного користувача з роллю `issuer`, вимагають причину й самі пишуть історію.

### Чого ці межі не гарантують

- **Адміністратор сервера сильніший за застосунок.** Хто має root, ключ підпису або права власника схеми БД, може видати себе за емітента. Тому `MIGRATION_DATABASE_URL`, `ISSUER_SIGNING_KEY` і `STORAGE_KEY` мають бути під контролем ВАГ, а доступ оператора описаний в SLA.
- **Статус не підписано.** Підпис охоплює реквізити й хеш документа. Поточний статус засвідчує лише сервіс.
- **Хеш-ланцюг виявляє зміну записів, але не зрізання хвоста.** ВАГ має регулярно зберігати `headSeq` і `headHash` з `/ops/audit/integrity` поза сервером.
- **Номери послідовні.** Обмеження сповільнюють перебір, але не роблять його неможливим. Тому за номером не видно ПІБ.

## Запуск

Потрібні Node.js ≥ 22.18 і PostgreSQL 16.

```bash
npm ci
cp .env.example .env
npm run keygen          # вставте три значення в .env
createdb graduate_cabinet
npm run migrate
psql graduate_cabinet -c "CREATE ROLE gc_app LOGIN PASSWORD 'change-me' IN ROLE gc_api"
npm run seed:demo       # вигадані дані, лише для розробки
npm run build
npm start               # http://localhost:3000
```

Без `SMTP_URL` код входу друкується в термінал. Демо-вхід: `graduate@example.org`, службова панель `/staff`: `issuer@example.org` або `operator@example.org`, номери від `DEMO-0001/092026` до `DEMO-0005/092026`.

Тести створюють і видаляють тимчасові бази, тому потрібен логін суперкористувача:

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm test
```

### Масовий імпорт

Таблиця CSV або TSV з колонками `guide_id`, `badge_id`, `issue_date` (ДД.ММ.РРРР), `full_name`, `email`, `file` і необов'язковими `notes`, `expires_on`. Порожній `expires_on` означає безстроковий документ. Файл `programmes.json` зіставляє код із назвою програми: `{"OB MR": "Назва"}`; невідомий код є помилкою. Номер утворюється автоматично: `OB MR`, `guide0001`, 06.01.2026 → `OBMR-0001/012026`.

```bash
npm run import -- data.tsv --programmes programmes.json --files ./originals --issuer commission@example.org
```

Ця команда лише перевіряє дані. Для видачі додайте `--apply`. Помилка в будь-якому рядку зупиняє імпорт до першого запису; уже видані номери пропускаються. Таблиці з персональними даними не додавайте в репозиторій.

### Production

1. `NODE_ENV=production`, `PUBLIC_ORIGIN=https://…`, `SMTP_URL`. Без них сервіс не стартує.
2. `DATABASE_URL` з логіном, що входить лише до `gc_api`. Якщо логін може змінити журнал, сервіс не стартує.
3. `TRUST_PROXY` з адресою зворотного проксі. Без цього всі клієнти мають одну IP-адресу, і rate limit заблокує всіх разом.
4. Ключі Turnstile. Без них підозрілі клієнти отримують 429 замість капчі.
5. Створити емітента, увійти під ним на `/staff` і натиснути «Активувати ключ»:

```bash
npm run create-staff -- issuer commission@example.org "Ім'я Прізвище"
```

Резервна копія складається з БД, `STORAGE_DIR` і окремо `STORAGE_KEY`: без ключа копії не розшифрувати.

## API v1

Усі шляхи мають префікс `/api/v1`. Помилки: `{"error":{"code","message"}}`.

| Метод і шлях | Хто | Опис |
|---|---|---|
| `POST /verify` `{number, captchaToken?}` | усі | 200 мінімальний запис; 404 `not_confirmed`; 400 `invalid_format`; 403 `captcha_required`; 429 |
| `POST /share/view`, `POST /share/copy` `{token}` | токен | Запис із програмою; файл для `full_copy` |
| `POST /tickets` `{contactEmail, number?, message}` | усі | 201 `{ref}` |
| `GET /issuer-keys` | усі | Відкриті ключі Ed25519 |
| `POST /auth/request-code` `{identifier}` | усі | Завжди 202 `{challengeId}` |
| `POST /auth/verify-code` `{challengeId, code}`, `POST /auth/logout`, `GET /me` | | Сесія в HttpOnly-cookie |
| `GET /cabinet/certificates`, `GET /cabinet/certificates/:id` | власник | Список; картка з історією, доступами й посиланнями |
| `GET /cabinet/certificates/:id/copy` | власник, емітент | Оригінал (PDF, JPEG або PNG) |
| `POST /cabinet/certificates/:id/shares` `{scope, purpose, ttlHours, label?, maxViews?}` | власник | 201 `{url}`, показується один раз |
| `DELETE /cabinet/shares/:id`, `POST /cabinet/certificates/:id/appeals` | власник | |
| `GET /admin/certificates`, `GET /admin/certificates/:id` | емітент | Реєстр; картка з поштою власника й історією |
| `POST /admin/certificates/:id/holder-email` `{email}` | емітент | Виправляє пошту й завершує сеанси власника |
| `POST /admin/certificates` | емітент | Видача, див. `IssueInput` у `src/api/registry.ts` |
| `POST /admin/certificates/:id/status` `{status, reason}` | емітент | `active ⇄ suspended → revoked`; `revoked` остаточний |
| `POST /admin/certificates/:id/versions`, `…/visibility` | емітент | Нова версія; публічна видимість |
| `GET /admin/export.csv`, `GET /admin/audit`, `GET /admin/tickets`, `POST /admin/tickets/:ref/close` | емітент | |
| `GET /admin/keys`, `POST /admin/keys/activate`, `POST /admin/keys/:kid/retire` | емітент | |
| `GET /ops/metrics`, `GET /ops/audit`, `GET /ops/audit/integrity` | оператор, емітент | Без персональних даних |

`expired` не зберігається: стан обчислюється зі строку дії за київським часом, останній день ще чинний.

**Незалежна перевірка підпису.** Підписано UTF-8 рядок `JSON.stringify(["vag-statement-v1", number, documentType, issuer, issuedOn, expiresOn, version, sha256])`, алгоритм Ed25519, ключ із `/issuer-keys` за `kid`.

**Події журналу.** `CERTIFICATE_ISSUED`, `STATUS_CHANGED`, `FULL_COPY_DOWNLOADED`, `SHARE_TOKEN_CREATED`, `SHARE_TOKEN_REVOKED`, `VERIFY_QUERIED`; додатково `VERSION_ADDED`, `VISIBILITY_CHANGED`, `TICKET_*`, `REGISTRY_EXPORTED`, `KEY_*`, `HOLDER_EMAIL_CHANGED`. ПІБ, пошта, IP і повні номери не записуються.

## Чек-лист міграції з `page6.html`

- [ ] ВАГ вирішує, які раніше видані номери переносяться. Неперенесені номери дістануть відповідь «не підтверджено».
- [ ] Для кожного номера зібрано: ПІБ, пошту власника, тип документа, програму, дату видачі, оригінал. Без пошти власник не ввійде в кабінет.
- [ ] Перевірено, що всі наявні серії відповідають формату в `certificate-number.ts` (відомий лише приклад `CIP-0030/082022`).
- [ ] Записи видано через `POST /admin/certificates`, вибірково звірено з оригіналами.
- [ ] `page6.html` замінено на `deploy/page6.html` із підставленою адресою сервісу.
- [ ] Старий обробник форми вимкнено.
- [ ] Оригінали зберігаються лише в захищеному сховищі сервісу; жодна публічна адреса їх не віддає (404 або 410).
- [ ] Протестовано доставку кодів на Gmail та ukr.net, налаштовано SPF і DKIM.
- [ ] Узгоджено строк зберігання журналу й тікетів та повідомлення про обробку даних. Автоматичного видалення немає.
