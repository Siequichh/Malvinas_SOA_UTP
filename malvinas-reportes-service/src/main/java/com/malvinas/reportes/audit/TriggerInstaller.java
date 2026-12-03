package com.malvinas.reportes.audit;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;

/**
 * Engancha el trigger audit.log_change() a cada tabla de negocio (staff, vehicles, loads, routes).
 * Corre cada 5 minutos porque las tablas las crean los otros servicios y pueden aparecer despues.
 */
@Component
public class TriggerInstaller {

    private static final Logger log = LoggerFactory.getLogger(TriggerInstaller.class);

    static final String TABLES_SQL = """
            SELECT n.nspname AS schema_name, c.relname AS table_name,
                   EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'trg_audit') AS has_trigger
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind = 'r' AND n.nspname IN ('staff','vehicles','loads','routes')
              AND c.relname NOT LIKE 'flyway%'
            ORDER BY 1, 2""";

    private final JdbcTemplate jdbc;

    public TriggerInstaller(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Scheduled(initialDelay = 20_000, fixedDelay = 300_000)
    public void install() {
        try {
            List<Map<String, Object>> tables = jdbc.queryForList(TABLES_SQL);
            for (Map<String, Object> t : tables) {
                if (Boolean.TRUE.equals(t.get("has_trigger"))) continue;
                String fq = AuditSql.qualified((String) t.get("schema_name"), (String) t.get("table_name"));
                jdbc.execute("CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON " + fq
                        + " FOR EACH ROW EXECUTE FUNCTION audit.log_change()");
                log.info("Trigger de auditoria instalado en {}", fq);
            }
        } catch (Exception e) {
            log.warn("No se pudieron instalar triggers de auditoria: {}", e.getMessage());
        }
    }
}
