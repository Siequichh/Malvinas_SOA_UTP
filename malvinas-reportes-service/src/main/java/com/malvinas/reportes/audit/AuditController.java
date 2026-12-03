package com.malvinas.reportes.audit;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.io.IOException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static com.malvinas.reportes.audit.BackupService.row;

/** Modulo de auditoria (solo ADM, ver SecurityConfig). */
@RestController
@RequestMapping("/api/audit")
@Tag(name = "Auditoria", description = "Evidencias para la auditoria de sistemas")
public class AuditController {

    private final AuditQueries queries;
    private final HealthMonitor monitor;
    private final BackupService backups;

    public AuditController(AuditQueries queries, HealthMonitor monitor, BackupService backups) {
        this.queries = queries;
        this.monitor = monitor;
        this.backups = backups;
    }

    @GetMapping("/summary")
    @Operation(summary = "Estado de los 10 puntos de auditoria")
    public Map<String, Object> summary() throws Exception {
        Map<String, Object> f = queries.facts();
        List<Map<String, Object>> points = new ArrayList<>();

        Map<?, ?> acc = (Map<?, ?>) queries.access().get("stats");
        long weak = ((Number) acc.get("weak")).longValue();
        long notBcrypt = ((Number) acc.get("notBcrypt")).longValue();
        points.add(point(1, weak + notBcrypt > 0 ? "NO_CONFORME" : "CONFORME",
                weak > 0 ? weak + " de " + acc.get("total") + " cuentas con contraseña débil o de fábrica"
                        : "Todas las contraseñas cifradas con BCrypt y sin patrones debiles"));

        points.add(point(2, "OBSERVACION", "Controles activos: " + f.get("blocked_24h")
                + " peticiones rechazadas en 24 h. El logout no revoca tokens."));

        long dupOrIncons = 0, unvalidated = 0;
        for (Object o : (List<?>) queries.database().get("checks")) {
            Map<?, ?> c = (Map<?, ?>) o;
            int n = ((Number) c.get("count")).intValue();
            if (n <= 0) continue;
            if ("SIN VALIDAR".equals(c.get("category"))) unvalidated++; else dupOrIncons++;
        }
        points.add(point(3, dupOrIncons > 0 ? "NO_CONFORME" : unvalidated > 0 ? "OBSERVACION" : "CONFORME",
                dupOrIncons + unvalidated == 0 ? "Sin duplicados, inconsistencias ni datos inválidos"
                        : dupOrIncons + " controles con duplicados/inconsistencias, " + unvalidated + " con datos sin validar"));

        long high = 0, any = 0;
        for (Map<String, Object> a : queries.alerts()) {
            if (((Number) a.get("count")).intValue() <= 0) continue;
            any++;
            if ("ALTA".equals(a.get("severity"))) high++;
        }
        points.add(point(4, high > 0 ? "OBSERVACION" : "CONFORME",
                f.get("requests_24h") + " eventos registrados (24 h); " + any + " reglas con alertas, " + high + " de severidad alta"));

        long tables = ((Number) f.get("tables")).longValue();
        long withTrigger = ((Number) f.get("tablesWithTrigger")).longValue();
        long direct = ((Number) f.get("direct_changes_7d")).longValue();
        points.add(point(5, withTrigger < tables || direct > 0 ? "OBSERVACION" : "CONFORME",
                withTrigger + "/" + tables + " tablas con trazabilidad; " + f.get("changes_7d") + " cambios (7 d), "
                        + direct + " directos en BD"));

        points.add(point(6, "EN_VIVO", "Prueba CRUD disponible para ejecutar"));
        points.add(point(7, "EN_VIVO", "Controles del Anexo A de ISO/IEC 27001:2022"));

        // Mismo criterio que la pestaña Rendimiento: p95 global o de algún endpoint sobre 1000 ms = cuello de botella
        Object p95 = f.get("p95_24h");
        long slow = ((List<?>) queries.performance(24).get("endpoints")).stream()
                .filter(e -> ((Map<?, ?>) e).get("p95_ms") instanceof Number n && n.intValue() > 1000).count();
        points.add(point(8, p95 == null || ((Number) p95).intValue() > 1000 || slow > 0 ? "OBSERVACION" : "CONFORME",
                p95 == null ? "Sin tráfico medido en las últimas 24 h"
                        : "p95 de respuesta (24 h): " + p95 + " ms" + (slow > 0 ? "; " + slow + " endpoint(s) sobre 1000 ms" : "")));

        if (monitor.latest().isEmpty()) monitor.checkAll();
        long down = monitor.latest().values().stream().filter(s -> !"UP".equals(s.get("status"))).count();
        f.put("servicesTotal", monitor.latest().size());
        f.put("servicesUp", monitor.latest().size() - down);
        long lowUptime = queries.uptime().stream()
                .filter(u -> u.get("uptime_24h") instanceof Number n && n.doubleValue() < 99).count();
        points.add(point(9, down > 0 ? "NO_CONFORME" : lowUptime > 0 ? "OBSERVACION" : "CONFORME",
                down > 0 ? down + " de " + monitor.latest().size() + " componentes sin responder"
                        : "Los " + monitor.latest().size() + " componentes responden UP"
                        + (lowUptime > 0 ? "; " + lowUptime + " con uptime 24 h bajo 99 %" : "")));

        Object last = f.get("last_backup");
        String backupStatus;
        String backupText;
        if (last == null) {
            backupStatus = "NO_CONFORME";
            backupText = "No hay respaldos generados";
        } else {
            long hours = Duration.between(((Timestamp) last).toInstant(), Instant.now()).toHours();
            boolean tested = f.get("last_verified") != null && f.get("last_restore_test") != null;
            long minutes = Duration.between(((Timestamp) last).toInstant(), Instant.now()).toMinutes();
            backupStatus = minutes <= 26 * 60 && tested ? "CONFORME" : "OBSERVACION";
            backupText = "Último respaldo hace " + hours + " h; " + (tested ? "verificado y restaurado" : "falta verificar/restaurar");
        }
        points.add(point(10, backupStatus, backupText));

        return row("generatedAt", Instant.now().toString(), "points", points, "facts", f);
    }

    private static Map<String, Object> point(int n, String status, String headline) {
        return row("n", n, "status", status, "headline", headline);
    }

    // ---- 1. Accesos y contraseñas
    @GetMapping("/access")
    public Map<String, Object> access() {
        return queries.access();
    }

    // ---- 2. Seguridad
    @PostMapping("/security/direct-access")
    @Operation(summary = "Intenta llamar a cada servicio sin pasar por el gateway (espera 401)")
    public List<Map<String, Object>> directAccess() {
        return monitor.directAccessTest();
    }

    // ---- 3. Base de datos
    @GetMapping("/database")
    public Map<String, Object> database() {
        return queries.database();
    }

    @PostMapping("/database/simulation")
    @Operation(summary = "Inserta datos corruptos marcados (demostracion)")
    public Map<String, Object> simulate() {
        return queries.simulate();
    }

    @DeleteMapping("/database/simulation")
    public Map<String, Object> clearSimulation() {
        return queries.clearSimulation();
    }

    // ---- 4. Logs
    @GetMapping("/logs")
    public Map<String, Object> logs(@RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
                                    @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to,
                                    @RequestParam(required = false) String user,
                                    @RequestParam(required = false) String status,
                                    @RequestParam(required = false) String method,
                                    @RequestParam(required = false) String q,
                                    @RequestParam(defaultValue = "0") int page,
                                    @RequestParam(defaultValue = "50") int size) {
        return queries.logs(from, to, user, status, method, q, page, size);
    }

    @GetMapping("/logs/alerts")
    public List<Map<String, Object>> alerts() {
        return queries.alerts();
    }

    // ---- 5. Cambios
    @GetMapping("/changes")
    public Map<String, Object> changes(@RequestParam(required = false) String table,
                                       @RequestParam(required = false) String actor,
                                       @RequestParam(required = false) String op,
                                       @RequestParam(required = false) String source,
                                       @RequestParam(defaultValue = "0") int page,
                                       @RequestParam(defaultValue = "30") int size) {
        return queries.changes(table, actor, op, source, page, size);
    }

    @GetMapping("/changes/deploys")
    public List<Map<String, Object>> deploys() throws Exception {
        if (monitor.latest().isEmpty()) monitor.checkAll();
        return monitor.latest().values().stream()
                .map(s -> row("service", s.get("service"), "version", s.get("version"), "buildTime", s.get("buildTime"),
                        "artifact", s.get("artifact"), "status", s.get("status")))
                .sorted((a, b) -> String.valueOf(a.get("service")).compareTo(String.valueOf(b.get("service"))))
                .toList();
    }

    // ---- 8. Rendimiento
    @GetMapping("/performance")
    public Map<String, Object> performance(@RequestParam(defaultValue = "24") int hours) {
        return queries.performance(hours);
    }

    // ---- 9. Disponibilidad
    @GetMapping("/availability")
    public Map<String, Object> availability() throws Exception {
        if (monitor.latest().isEmpty()) monitor.checkAll();
        return row("services", monitor.latest().values(), "uptime", queries.uptime(),
                "history", queries.healthHistory(), "circuitBreakers", monitor.circuitBreakers());
    }

    @PostMapping("/availability/check")
    public Map<String, Object> checkNow() throws Exception {
        monitor.checkAll();
        return availability();
    }

    // ---- 10. Respaldo
    @GetMapping("/backups")
    public List<Map<String, Object>> listBackups() {
        return backups.list();
    }

    @PostMapping("/backups")
    public Map<String, Object> createBackup(@RequestHeader(value = "X-Employee-Name", required = false) String name) {
        return backups.create("MANUAL", name == null || name.isBlank() ? "Desconocido" : name);
    }

    @GetMapping("/backups/{id}/download")
    public ResponseEntity<byte[]> download(@PathVariable long id) {
        Map<String, Object> meta = backups.get(id);
        String fileName = "malvinas-respaldo-" + id + ".zip";
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + fileName + "\"")
                .header("X-Backup-Sha256", String.valueOf(meta.get("sha256")))
                .contentType(MediaType.parseMediaType("application/zip"))
                .body(backups.content(id));
    }

    @PostMapping("/backups/{id}/verify")
    public Map<String, Object> verify(@PathVariable long id) throws IOException {
        return backups.verify(id);
    }

    @PostMapping("/backups/{id}/restore-test")
    public Map<String, Object> restoreTest(@PathVariable long id) throws IOException {
        return backups.restoreTest(id);
    }
}
