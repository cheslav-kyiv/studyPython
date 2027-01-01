-- Емітент може виправити пошту власника: помилкова адреса дає доступ до кабінету не тій людині.
GRANT UPDATE (email) ON users TO gc_api;
CREATE TRIGGER users_email_issuer BEFORE UPDATE OF email ON users FOR EACH ROW EXECUTE FUNCTION gc_require_issuer();
