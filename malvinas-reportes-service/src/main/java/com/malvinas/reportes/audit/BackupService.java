package com.malvinas.reportes.audit;

import org.postgresql.copy.CopyManager;
import org.postgresql.core.BaseConnection;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * Respaldo logico de las 4 bases de negocio (staff, vehicles, loads, routes).
 * Cada tabla se exporta con COPY a CSV dentro de un ZIP con manifest.json (filas y SHA-256 por tabla).
 * Se puede descargar, verificar (re-hash) y probar su restauracion en un esquema temporal.
 * ponytail: el ZIP se guarda en la misma BD (audit.backup); copia externa = descargarlo o subirlo a S3.
 */
@Service
public class BackupService {

    private static final Logger log = LoggerFactory.getLogger(BackupService.class);
    private static final String RESTORE_SCHEMA = "audit_restore";
    private static final int KEEP = 10;
    private static final Pattern MANIFEST_ROW = Pattern.compile(
            "\\{\"schema\":\"([a-z_]+)\",\"table\":\"([a-z_0-9]+)\",\"rows\":(\\d+),\"sha256\":\"([0-9a-f]{64})\"}");

    private final JdbcTemplate jdbc;

    public BackupService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Scheduled(cron = "0 0 2 * * *", zone = "America/Lima")
    public void nightly() {
        try {
            create("AUTO", "Sistema (programado 02:00)");
        } catch (Exception e) {
            log.error("Respaldo automatico fallo", e);
        }
    }

    public Map<String, Object> create(String kind, String user) {
        record Entry(String schema, String table, long rows, String sha) {}
        List<Entry> entries = new ArrayList<>();
        ByteArrayOutputStream zipBytes = new ByteArrayOutputStream();

        jdbc.execute((ConnectionCallback<Void>) con -> {
            CopyManager copy = new CopyManager(con.unwrap(BaseConnection.class));
            try (ZipOutputStream zip = new ZipOutputStream(zipBytes)) {
                for (Map<String, Object> t : jdbc.queryForList(TriggerInstaller.TABLES_SQL)) {
                    String schema = (String) t.get("schema_name");
                    String table = (String) t.get("table_name");
                    String fq = AuditSql.qualified(schema, table);
                    ByteArrayOutputStream csv = new ByteArrayOutputStream();
                    copy.copyOut("COPY " + fq + " TO STDOUT WITH (FORMAT csv, HEADER)", csv);
                    long rows;
                    try (Statement st = con.createStatement(); var rs = st.executeQuery("SELECT count(*) FROM " + fq)) {
                        rs.next();
                        rows = rs.getLong(1);
                    }
                    byte[] data = csv.toByteArray();
                    zip.putNextEntry(new ZipEntry(schema + "/" + table + ".csv"));
                    zip.write(data);
                    zip.closeEntry();
                    entries.add(new Entry(schema, table, rows, AuditSql.sha256(data)));
                }
                StringBuilder manifest = new StringBuilder("{\"system\":\"Malvinas SOA\",\"createdBy\":\"")
                        .append(user.replace("\"", "'")).append("\",\"tables\":[");
                for (int i = 0; i < entries.size(); i++) {
                    Entry e = entries.get(i);
                    if (i > 0) manifest.append(',');
                    manifest.append("{\"schema\":\"").append(e.schema()).append("\",\"table\":\"").append(e.table())
                            .append("\",\"rows\":").append(e.rows()).append(",\"sha256\":\"").append(e.sha()).append("\"}");
                }
                manifest.append("]}");
                zip.putNextEntry(new ZipEntry("manifest.json"));
                zip.write(manifest.toString().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            } catch (IOException e) {
                throw new IllegalStateException("No se pudo generar el respaldo", e);
            }
            return null;
        });

        byte[] content = zipBytes.toByteArray();
        StringBuilder tables = new StringBuilder("[");
        for (int i = 0; i < entries.size(); i++) {
            Entry e = entries.get(i);
            if (i > 0) tables.append(',');
            tables.append("{\"schema\":\"").append(e.schema()).append("\",\"table\":\"").append(e.table())
                    .append("\",\"rows\":").append(e.rows()).append('}');
        }
        tables.append(']');
        Long id = jdbc.queryForObject("""
                INSERT INTO audit.backup (created_by, kind, size_bytes, sha256, tables, content)
                VALUES (?,?,?,?,?::jsonb,?) RETURNING id""",
                Long.class, user, kind, (long) content.length, AuditSql.sha256(content), tables.toString(), content);
        jdbc.update("DELETE FROM audit.backup WHERE id NOT IN (SELECT id FROM audit.backup ORDER BY ts DESC LIMIT " + KEEP + ")");
        log.info("Respaldo {} generado por {} ({} bytes)", id, user, content.length);
        return get(id);
    }

    public List<Map<String, Object>> list() {
        return jdbc.queryForList("""
                SELECT id, ts, created_by, kind, size_bytes, sha256, tables, verified_at, restored_at
                FROM audit.backup ORDER BY ts DESC""").stream().map(BackupService::jsonToString).toList();
    }

    public Map<String, Object> get(long id) {
        List<Map<String, Object>> r = jdbc.queryForList("""
                SELECT id, ts, created_by, kind, size_bytes, sha256, tables, verified_at, restored_at
                FROM audit.backup WHERE id = ?""", id);
        if (r.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Respaldo no encontrado");
        return jsonToString(r.getFirst());
    }

    public byte[] content(long id) {
        List<byte[]> r = jdbc.query("SELECT content FROM audit.backup WHERE id = ?", (rs, i) -> rs.getBytes(1), id);
        if (r.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Respaldo no encontrado");
        return r.getFirst();
    }

    /** Recalcula el SHA-256 del ZIP y de cada CSV y los compara con lo registrado. */
    public Map<String, Object> verify(long id) throws IOException {
        Map<String, Object> meta = get(id);
        byte[] content = content(id);
        String computed = AuditSql.sha256(content);
        Map<String, String> files = new LinkedHashMap<>();
        String manifest = readZip(content, files);
        List<Map<String, Object>> tables = new ArrayList<>();
        boolean allOk = true;
        Matcher m = MANIFEST_ROW.matcher(manifest);
        while (m.find()) {
            String key = m.group(1) + "/" + m.group(2) + ".csv";
            String data = files.get(key);
            String sha = data == null ? null : AuditSql.sha256(data.getBytes(StandardCharsets.UTF_8));
            boolean ok = m.group(4).equals(sha);
            allOk &= ok;
            tables.add(row("table", m.group(1) + "." + m.group(2), "rows", Long.parseLong(m.group(3)),
                    "expectedSha", m.group(4), "actualSha", sha, "ok", ok));
        }
        boolean zipOk = computed.equals(meta.get("sha256"));
        if (zipOk && allOk) jdbc.update("UPDATE audit.backup SET verified_at = now() WHERE id = ?", id);
        return row("id", id, "ok", zipOk && allOk, "expectedSha", meta.get("sha256"), "actualSha", computed, "tables", tables);
    }

    /**
     * Restaura el respaldo en el esquema temporal audit_restore (copia de la estructura actual + COPY FROM)
     * y compara las filas restauradas con el manifest. No toca los datos reales. Al final borra el esquema.
     */
    public Map<String, Object> restoreTest(long id) throws IOException {
        byte[] content = content(id);
        Map<String, String> files = new LinkedHashMap<>();
        String manifest = readZip(content, files);
        List<Map<String, Object>> tables = new ArrayList<>();
        long t0 = System.currentTimeMillis();

        jdbc.execute((ConnectionCallback<Void>) con -> {
            CopyManager copy = new CopyManager(con.unwrap(BaseConnection.class));
            try (Statement st = con.createStatement()) {
                st.execute("DROP SCHEMA IF EXISTS " + RESTORE_SCHEMA + " CASCADE");
                st.execute("CREATE SCHEMA " + RESTORE_SCHEMA);
                Matcher m = MANIFEST_ROW.matcher(manifest);
                while (m.find()) {
                    String schema = m.group(1), table = m.group(2);
                    long expected = Long.parseLong(m.group(3));
                    String target = AuditSql.qualified(RESTORE_SCHEMA, schema + "__" + table);
                    Map<String, Object> r = row("table", schema + "." + table, "expectedRows", expected);
                    try {
                        st.execute("CREATE TABLE " + target + " (LIKE " + AuditSql.qualified(schema, table) + " INCLUDING DEFAULTS)");
                        String csv = files.getOrDefault(schema + "/" + table + ".csv", "");
                        long restored = copy.copyIn("COPY " + target + " FROM STDIN WITH (FORMAT csv, HEADER)",
                                new ByteArrayInputStream(csv.getBytes(StandardCharsets.UTF_8)));
                        r.put("restoredRows", restored);
                        r.put("ok", restored == expected);
                    } catch (Exception e) {
                        r.put("restoredRows", 0);
                        r.put("ok", false);
                        r.put("error", e.getMessage());
                    }
                    tables.add(r);
                }
            } catch (Exception e) {
                throw new IllegalStateException("Prueba de restauracion fallo: " + e.getMessage(), e);
            } finally {
                dropRestoreSchema(con);
            }
            return null;
        });

        boolean ok = !tables.isEmpty() && tables.stream().allMatch(t -> Boolean.TRUE.equals(t.get("ok")));
        if (ok) jdbc.update("UPDATE audit.backup SET restored_at = now() WHERE id = ?", id);
        return row("id", id, "ok", ok, "durationMs", System.currentTimeMillis() - t0,
                "schema", RESTORE_SCHEMA, "tables", tables);
    }

    private static void dropRestoreSchema(Connection con) {
        try (Statement st = con.createStatement()) {
            st.execute("DROP SCHEMA IF EXISTS " + RESTORE_SCHEMA + " CASCADE");
        } catch (Exception e) {
            log.warn("No se pudo borrar el esquema temporal {}: {}", RESTORE_SCHEMA, e.getMessage());
        }
    }

    /** Devuelve el manifest y llena files con nombre -> contenido CSV. */
    private static String readZip(byte[] content, Map<String, String> files) throws IOException {
        String manifest = "";
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(content))) {
            ZipEntry e;
            while ((e = zip.getNextEntry()) != null) {
                String data = new String(zip.readAllBytes(), StandardCharsets.UTF_8);
                if ("manifest.json".equals(e.getName())) manifest = data;
                else files.put(e.getName(), data);
            }
        }
        return manifest;
    }

    /** jsonb llega como PGobject; se pasa a String para que el frontend lo parsee. */
    private static Map<String, Object> jsonToString(Map<String, Object> row) {
        Map<String, Object> out = new LinkedHashMap<>(row);
        out.computeIfPresent("tables", (k, v) -> v.toString());
        return out;
    }

    static Map<String, Object> row(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }
}
