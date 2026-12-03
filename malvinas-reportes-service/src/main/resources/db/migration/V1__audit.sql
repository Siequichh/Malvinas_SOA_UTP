-- Esquema de auditoria de Malvinas. Lo administra reportes-service (Flyway).
-- access_log lo escribe el API Gateway; change_log lo escriben los triggers de BD.
CREATE SCHEMA IF NOT EXISTS audit;

-- Bitacora de accesos (cada request que pasa por el gateway)
CREATE TABLE IF NOT EXISTS audit.access_log (
    id            BIGSERIAL PRIMARY KEY,
    ts            TIMESTAMPTZ  NOT NULL DEFAULT now(),
    ip            VARCHAR(64),
    method        VARCHAR(10)  NOT NULL,
    path          VARCHAR(300) NOT NULL,
    query         VARCHAR(300),
    status        INTEGER      NOT NULL,
    duration_ms   INTEGER      NOT NULL,
    employee_id   VARCHAR(20),
    role          VARCHAR(5),
    employee_name VARCHAR(200),
    login_dni     VARCHAR(20),
    user_agent    VARCHAR(300)
);
CREATE INDEX IF NOT EXISTS ix_access_log_ts ON audit.access_log (ts DESC);
CREATE INDEX IF NOT EXISTS ix_access_log_status_ts ON audit.access_log (status, ts DESC);

-- Historial de cambios de datos (lo llenan los triggers trg_audit de cada tabla de negocio)
CREATE TABLE IF NOT EXISTS audit.change_log (
    id          BIGSERIAL PRIMARY KEY,
    ts          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    schema_name VARCHAR(63)  NOT NULL,
    table_name  VARCHAR(63)  NOT NULL,
    operation   VARCHAR(6)   NOT NULL,
    row_id      VARCHAR(40),
    actor       VARCHAR(255),
    db_user     VARCHAR(63),
    client_app  VARCHAR(100),
    source      VARCHAR(12)  NOT NULL,
    old_data    JSONB,
    new_data    JSONB
);
CREATE INDEX IF NOT EXISTS ix_change_log_ts ON audit.change_log (ts DESC);

-- Monitoreo de disponibilidad (un registro por servicio por minuto)
CREATE TABLE IF NOT EXISTS audit.health_check (
    id         BIGSERIAL PRIMARY KEY,
    ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
    service    VARCHAR(60) NOT NULL,
    instance   VARCHAR(200),
    status     VARCHAR(12) NOT NULL,
    latency_ms INTEGER
);
CREATE INDEX IF NOT EXISTS ix_health_check_service_ts ON audit.health_check (service, ts DESC);

-- Respaldos logicos (ZIP con un CSV por tabla + manifest.json)
CREATE TABLE IF NOT EXISTS audit.backup (
    id           BIGSERIAL PRIMARY KEY,
    ts           TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by   VARCHAR(200),
    kind         VARCHAR(10)  NOT NULL,
    size_bytes   BIGINT       NOT NULL,
    sha256       VARCHAR(64)  NOT NULL,
    tables       JSONB        NOT NULL,
    content      BYTEA        NOT NULL,
    verified_at  TIMESTAMPTZ,
    restored_at  TIMESTAMPTZ
);

-- Trigger generico: registra INSERT/UPDATE/DELETE con el antes y el despues.
-- actor = modified_by (id del empleado que puso la app); source = APP si viene del driver JDBC
-- de los microservicios, DIRECTO_BD si alguien modifico la tabla con psql/pgAdmin/etc.
-- El hash de contrasena nunca se copia al historial.
CREATE OR REPLACE FUNCTION audit.log_change() RETURNS trigger AS $$
DECLARE
    o   JSONB;
    n   JSONB;
    app TEXT := coalesce(current_setting('application_name', true), '');
BEGIN
    IF TG_OP <> 'INSERT' THEN o := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN n := to_jsonb(NEW); END IF;

    IF TG_OP = 'UPDATE' AND o = n THEN
        RETURN NEW;
    END IF;

    IF n ? 'password_hash' OR o ? 'password_hash' THEN
        IF TG_OP = 'UPDATE' THEN
            n := n || jsonb_build_object('password_changed', (o->>'password_hash') IS DISTINCT FROM (n->>'password_hash'));
        END IF;
        o := o - 'password_hash';
        n := n - 'password_hash';
    END IF;

    INSERT INTO audit.change_log (schema_name, table_name, operation, row_id, actor, db_user, client_app, source, old_data, new_data)
    VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP,
            coalesce(n->>'id', o->>'id'),
            coalesce(n->>'modified_by', o->>'modified_by'),
            current_user, app,
            CASE WHEN app IN ('PostgreSQL JDBC Driver', '') THEN 'APP' ELSE 'DIRECTO_BD' END,
            o, n);
    RETURN coalesce(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
