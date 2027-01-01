-- Схема Кабінету випускника ВАГ. Виконується роллю-власником схеми (НЕ роллю застосунку).

-- Групові ролі БД. Логіни створює адміністратор:
--   CREATE ROLE gc_app LOGIN PASSWORD '...' IN ROLE gc_api;
--   CREATE ROLE atgu_ops LOGIN PASSWORD '...' IN ROLE gc_operator;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gc_api') THEN CREATE ROLE gc_api NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gc_operator') THEN CREATE ROLE gc_operator NOLOGIN; END IF;
END $$;

CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       text NOT NULL,
  full_name   text NOT NULL,
  role        text NOT NULL CHECK (role IN ('owner', 'operator', 'issuer')),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE issuer_keys (
  kid          text PRIMARY KEY,
  public_key   text NOT NULL,            -- SPKI DER, base64
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  activated_at timestamptz NOT NULL DEFAULT now(),
  retired_at   timestamptz
);

CREATE TABLE certificates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          text NOT NULL UNIQUE,
  document_type   text NOT NULL CHECK (document_type IN ('school_certificate', 'qualification_record')),
  owner_id        uuid NOT NULL REFERENCES users (id),
  programme       text NOT NULL,
  level           text,
  issued_on       date NOT NULL,
  evidence_url    text CHECK (evidence_url ~ '^https://'),
  -- 'expired' не зберігається: це похідний стан від expires_on поточної версії.
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  is_public       boolean NOT NULL DEFAULT true,
  current_version integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX certificates_owner_idx ON certificates (owner_id);

-- Версії документа: нова версія додається, попередня лишається.
CREATE TABLE certificate_documents (
  certificate_id uuid NOT NULL REFERENCES certificates (id),
  version        integer NOT NULL CHECK (version > 0),
  storage_key    text NOT NULL,
  media_type     text NOT NULL CHECK (media_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  expires_on     date,
  signature      text NOT NULL,
  kid            text NOT NULL REFERENCES issuer_keys (kid),
  reason         text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (certificate_id, version)
);

-- Доменна історія життєвого циклу. Пише лише тригер на certificates.
CREATE TABLE certificate_events (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  certificate_id uuid NOT NULL REFERENCES certificates (id),
  type           text NOT NULL CHECK (type IN ('CERTIFICATE_ISSUED', 'STATUS_CHANGED', 'VERSION_ADDED', 'VISIBILITY_CHANGED')),
  from_status    text,
  to_status      text NOT NULL,
  version        integer NOT NULL,
  reason         text NOT NULL,
  actor_id       uuid NOT NULL REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX certificate_events_cert_idx ON certificate_events (certificate_id, id);

CREATE TABLE share_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  certificate_id uuid NOT NULL REFERENCES certificates (id),
  created_by     uuid NOT NULL REFERENCES users (id),
  token_hash     text NOT NULL UNIQUE,   -- SHA-256; сам токен не зберігається
  scope          text NOT NULL CHECK (scope IN ('status', 'full_copy')),
  purpose        text NOT NULL CHECK (purpose IN ('employment', 'partnership', 'commission', 'other')),
  label          text NOT NULL DEFAULT '',
  expires_at     timestamptz NOT NULL,
  max_views      integer CHECK (max_views > 0),
  view_count     integer NOT NULL DEFAULT 0,
  download_count integer NOT NULL DEFAULT 0,
  last_viewed_at timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX share_tokens_cert_idx ON share_tokens (certificate_id);

-- Журнал аудиту: append-only, хеш-ланцюг. Без ПІБ, email, IP та повних номерів.
CREATE TABLE audit_logs (
  seq            bigint PRIMARY KEY,
  created_at     timestamptz NOT NULL,
  type           text NOT NULL,
  certificate_id uuid,
  actor_kind     text NOT NULL CHECK (actor_kind IN ('owner', 'operator', 'issuer', 'verifier', 'system')),
  actor_id       uuid,
  share_token_id uuid,
  ip_hash        text,
  details        jsonb NOT NULL DEFAULT '{}',
  prev_hash      text NOT NULL,
  hash           text NOT NULL
);
CREATE INDEX audit_logs_cert_idx ON audit_logs (certificate_id, seq);

CREATE TABLE tickets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref            text NOT NULL UNIQUE,
  kind           text NOT NULL CHECK (kind IN ('verification', 'appeal')),
  certificate_id uuid REFERENCES certificates (id),
  created_by     uuid REFERENCES users (id),
  contact_email  text NOT NULL,
  claimed_number text,
  message        text NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'rejected')),
  resolution     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  closed_at      timestamptz
);

CREATE TABLE login_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid REFERENCES users (id), -- NULL = невідомий ідентифікатор (відповідь однакова)
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rate_limits (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

-- ───────────────────────── Захисні тригери ─────────────────────────

CREATE FUNCTION gc_forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;

CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION gc_forbid_mutation();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION gc_forbid_mutation();
CREATE TRIGGER certificate_events_append_only BEFORE UPDATE OR DELETE ON certificate_events FOR EACH ROW EXECUTE FUNCTION gc_forbid_mutation();
CREATE TRIGGER certificate_events_no_truncate BEFORE TRUNCATE ON certificate_events FOR EACH STATEMENT EXECUTE FUNCTION gc_forbid_mutation();
CREATE TRIGGER certificate_documents_append_only BEFORE UPDATE OR DELETE ON certificate_documents FOR EACH ROW EXECUTE FUNCTION gc_forbid_mutation();
CREATE TRIGGER certificates_no_delete BEFORE DELETE ON certificates FOR EACH ROW EXECUTE FUNCTION gc_forbid_mutation();

-- Реєстрові записи змінює лише активний користувач з роллю issuer (gc.actor_id у транзакції).
CREATE FUNCTION gc_require_issuer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = nullif(current_setting('gc.actor_id', true), '')::uuid AND role = 'issuer' AND is_active
  ) THEN
    RAISE EXCEPTION 'only an active issuer may modify %', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a_certificates_issuer BEFORE INSERT OR UPDATE ON certificates FOR EACH ROW EXECUTE FUNCTION gc_require_issuer();
CREATE TRIGGER a_documents_issuer BEFORE INSERT ON certificate_documents FOR EACH ROW EXECUTE FUNCTION gc_require_issuer();
CREATE TRIGGER a_keys_issuer BEFORE INSERT OR UPDATE ON issuer_keys FOR EACH ROW EXECUTE FUNCTION gc_require_issuer();

CREATE FUNCTION gc_check_certificate_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.number, NEW.document_type, NEW.owner_id, NEW.issued_on)
     IS DISTINCT FROM (OLD.id, OLD.number, OLD.document_type, OLD.owner_id, OLD.issued_on) THEN
    RAISE EXCEPTION 'immutable certificate fields' USING ERRCODE = '42501';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'active'    AND NEW.status IN ('suspended', 'revoked'))
    OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'revoked'))) THEN
    RAISE EXCEPTION 'illegal status transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  IF NEW.current_version NOT IN (OLD.current_version, OLD.current_version + 1) THEN
    RAISE EXCEPTION 'version must grow by one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER b_certificates_rules BEFORE UPDATE ON certificates FOR EACH ROW EXECUTE FUNCTION gc_check_certificate_update();

-- Історія пишеться тригером, тож стан не може змінитися без запису й причини.
CREATE FUNCTION gc_record_certificate_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_reason text := nullif(btrim(current_setting('gc.reason', true)), '');
  v_actor  uuid := current_setting('gc.actor_id', true)::uuid;
BEGIN
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'a reason is required' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO certificate_events (certificate_id, type, to_status, version, reason, actor_id)
    VALUES (NEW.id, 'CERTIFICATE_ISSUED', NEW.status, NEW.current_version, v_reason, v_actor);
    RETURN NULL;
  END IF;
  IF NEW.status <> OLD.status THEN
    INSERT INTO certificate_events (certificate_id, type, from_status, to_status, version, reason, actor_id)
    VALUES (NEW.id, 'STATUS_CHANGED', OLD.status, NEW.status, NEW.current_version, v_reason, v_actor);
  END IF;
  IF NEW.current_version <> OLD.current_version THEN
    INSERT INTO certificate_events (certificate_id, type, from_status, to_status, version, reason, actor_id)
    VALUES (NEW.id, 'VERSION_ADDED', OLD.status, NEW.status, NEW.current_version, v_reason, v_actor);
  END IF;
  IF NEW.is_public <> OLD.is_public THEN
    INSERT INTO certificate_events (certificate_id, type, from_status, to_status, version, reason, actor_id)
    VALUES (NEW.id, 'VISIBILITY_CHANGED', OLD.status, NEW.status, NEW.current_version, v_reason, v_actor);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER z_certificates_event AFTER INSERT OR UPDATE ON certificates FOR EACH ROW EXECUTE FUNCTION gc_record_certificate_event();

-- Застосунок створює лише власників; працівників додає власник схеми (npm run create-staff).
CREATE FUNCTION gc_guard_staff() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role <> 'owner' AND NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'USAGE') THEN
    RAISE EXCEPTION 'staff accounts are managed by the schema owner' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_guard_staff BEFORE INSERT OR UPDATE ON users FOR EACH ROW EXECUTE FUNCTION gc_guard_staff();

-- ───────────────────────── Хеш-ланцюг аудиту ─────────────────────────

CREATE FUNCTION gc_audit_hash(r audit_logs) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    r.seq, extract(epoch FROM r.created_at), r.type, r.certificate_id, r.actor_kind, r.actor_id,
    r.share_token_id, r.ip_hash, r.details, r.prev_hash)::text, 'UTF8')), 'hex')
$$;

CREATE FUNCTION gc_audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE last record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('gc_audit_chain')); -- один письменник на ланцюг
  SELECT seq, hash INTO last FROM audit_logs ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last.seq, 0) + 1;
  NEW.created_at := clock_timestamp();
  NEW.prev_hash := coalesce(last.hash, repeat('0', 64));
  NEW.hash := gc_audit_hash(NEW);
  RETURN NEW;
END $$;
CREATE TRIGGER audit_logs_chain BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION gc_audit_chain();

-- Перший пошкоджений запис або NULL.
CREATE FUNCTION gc_audit_first_broken() RETURNS bigint LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT min(seq) FROM (
    SELECT a.seq,
           a.hash = gc_audit_hash(a)
           AND a.prev_hash = coalesce(lag(a.hash) OVER (ORDER BY a.seq), repeat('0', 64))
           AND a.seq = coalesce(lag(a.seq) OVER (ORDER BY a.seq), 0) + 1 AS ok
    FROM audit_logs a) t
  WHERE NOT ok
$$;

-- ───────────────────────── Права ─────────────────────────

-- Технічний оператор: лише читання, без персональних даних.
CREATE VIEW operator_certificates AS
  SELECT c.id, c.document_type, c.status, c.current_version, c.is_public, c.created_at FROM certificates c;

GRANT USAGE ON SCHEMA public TO gc_api, gc_operator;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO gc_api;
GRANT INSERT ON users, issuer_keys, certificates, certificate_documents, share_tokens, tickets, login_challenges, sessions, audit_logs TO gc_api;
GRANT UPDATE (status, retired_at) ON issuer_keys TO gc_api;
GRANT UPDATE (status, is_public, current_version) ON certificates TO gc_api;
GRANT UPDATE (view_count, download_count, last_viewed_at, revoked_at) ON share_tokens TO gc_api;
GRANT UPDATE (status, resolution, closed_at) ON tickets TO gc_api;
GRANT UPDATE (attempts, consumed_at) ON login_challenges TO gc_api;
GRANT UPDATE (revoked_at) ON sessions TO gc_api;
GRANT INSERT, UPDATE, DELETE ON rate_limits TO gc_api;
GRANT DELETE ON login_challenges, sessions TO gc_api;

GRANT SELECT ON operator_certificates, audit_logs, rate_limits TO gc_operator;
