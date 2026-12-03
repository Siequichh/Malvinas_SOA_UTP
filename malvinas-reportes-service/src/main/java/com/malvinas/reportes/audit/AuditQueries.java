package com.malvinas.reportes.audit;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCrypt;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import static com.malvinas.reportes.audit.BackupService.row;

/**
 * Consultas de auditoria. Lee el esquema audit (propio) y, en solo lectura, staff/vehicles/loads/routes.
 * La unica escritura sobre datos de negocio es la simulacion de datos corruptos (marcada y reversible).
 */
@Component
public class AuditQueries {

    static final String SIM_MARK = "SIMULACION-AUDITORIA";

    private final JdbcTemplate jdbc;
    /** hash -> resultado del analisis de contraseña (el hash cambia si cambia la contraseña). */
    private final Map<String, String> weakCache = new ConcurrentHashMap<>();

    public AuditQueries(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    // =====================================================================================
    // 1. Contraseñas y permisos
    // =====================================================================================

    public Map<String, Object> access() {
        List<Map<String, Object>> users = jdbc.queryForList("""
                SELECT e.id, e.dni, e.first_name || ' ' || e.last_name AS name, r.code AS role, e.is_active AS active,
                       e.password_hash, e.modified_at,
                       l.last_login, l.fails_24h, l.locked_until
                FROM staff.employees e
                JOIN staff.roles r ON r.id = e.role_id
                LEFT JOIN LATERAL (
                    SELECT max(a.ts) FILTER (WHERE a.status = 200) AS last_login,
                           count(*) FILTER (WHERE a.status IN (401, 423) AND a.ts > now() - interval '24 hours') AS fails_24h,
                           max(a.ts) FILTER (WHERE a.status = 423) + interval '15 minutes' AS locked_until
                    FROM audit.access_log a
                    WHERE a.path LIKE '/api/auth/login%' AND a.login_dni = e.dni
                ) l ON true
                ORDER BY r.code, e.id""");

        users.parallelStream().forEach(u -> {
            String hash = (String) u.remove("password_hash");
            u.put("algorithm", algorithm(hash));
            u.put("cost", hash != null && hash.matches("^\\$2[aby]\\$\\d\\d\\$.*") ? Integer.parseInt(hash.substring(4, 6)) : null);
            u.put("weakReason", hash == null ? "Sin contraseña" : weakReason(hash, (String) u.get("dni"), (String) u.get("role")));
            Object until = u.get("locked_until");
            u.put("locked", until instanceof java.sql.Timestamp ts && ts.toInstant().isAfter(java.time.Instant.now()));
        });

        long weak = users.stream().filter(u -> u.get("weakReason") != null).count();
        long notBcrypt = users.stream().filter(u -> !"BCrypt".equals(u.get("algorithm"))).count();
        long inactiveWithRecentLogin = users.stream()
                .filter(u -> !Boolean.TRUE.equals(u.get("active")) && u.get("last_login") != null).count();

        List<Map<String, Object>> roles = jdbc.queryForList("""
                SELECT r.code, r.name, count(e.id) AS total, count(e.id) FILTER (WHERE e.is_active) AS active
                FROM staff.roles r LEFT JOIN staff.employees e ON e.role_id = r.id
                GROUP BY r.code, r.name ORDER BY r.code""");

        return row("users", users, "roles", roles,
                "stats", row("total", users.size(), "weak", weak, "notBcrypt", notBcrypt,
                        "locked", users.stream().filter(u -> Boolean.TRUE.equals(u.get("locked"))).count(),
                        "inactiveWithRecentLogin", inactiveWithRecentLogin));
    }

    private static String algorithm(String hash) {
        if (hash == null || hash.isBlank()) return "Ninguno";
        if (hash.matches("^\\$2[aby]\\$.*")) return "BCrypt";
        return "Desconocido / texto plano";
    }

    /**
     * Prueba el hash contra contraseñas previsibles (de fábrica, DNI, comunes). Nunca devuelve la contraseña,
     * solo el motivo. ponytail: diccionario corto a proposito, BCrypt es lento por diseno (~10 hashes por usuario).
     */
    private String weakReason(String hash, String dni, String role) {
        String cached = weakCache.get(hash);
        if (cached != null) return cached.isEmpty() ? null : cached;
        String reason = "";
        if (hash.matches("^\\$2[aby]\\$.*")) {
            String r = role == null ? "" : role.toLowerCase();
            String[][] candidates = {
                    {r + "12345", "Contraseña de fábrica (rol + 12345)"},
                    {"admin123", "Contraseña de fábrica (admin123)"},
                    {dni, "Igual al DNI"},
                    {"12345678", "Contraseña comun"}, {"123456", "Contraseña comun"},
                    {"password", "Contraseña comun"}, {"malvinas", "Nombre de la empresa"},
                    {"malvinas123", "Nombre de la empresa"}, {"qwerty123", "Contraseña comun"}};
            for (String[] c : candidates) {
                try {
                    if (c[0] != null && BCrypt.checkpw(c[0], hash)) { reason = c[1]; break; }
                } catch (IllegalArgumentException ignored) { break; }
            }
        } else if (hash.length() < 30) {
            reason = "Almacenada sin cifrar";
        }
        weakCache.put(hash, reason);
        return reason.isEmpty() ? null : reason;
    }

    // =====================================================================================
    // 3. Base de datos: duplicados, inconsistencias y datos sin validar
    // =====================================================================================

    record Check(String code, String category, String severity, String title, String criterion, String sql) {}

    static final List<Check> CHECKS = List.of(
        new Check("D1", "DUPLICADOS", "ALTA", "Empleados con el mismo DNI",
            "Cada persona tiene un solo registro (DNI único).",
            "SELECT dni, count(*) AS veces, string_agg(id::text, ', ') AS ids FROM staff.employees GROUP BY dni HAVING count(*) > 1"),
        new Check("D2", "DUPLICADOS", "ALTA", "Correos repetidos (ignorando mayúsculas y espacios)",
            "El correo identifica a un solo empleado.",
            "SELECT lower(trim(email)) AS email, count(*) AS veces, string_agg(id::text || ' (' || dni || ')', ', ') AS empleados FROM staff.employees WHERE email IS NOT NULL GROUP BY 1 HAVING count(*) > 1"),
        new Check("D3", "DUPLICADOS", "ALTA", "Placas repetidas (normalizando guiones y mayúsculas)",
            "Un vehículo físico tiene un solo registro.",
            "SELECT upper(regexp_replace(license_plate, '[^A-Za-z0-9]', '', 'g')) AS placa, count(*) AS veces, string_agg(license_plate, ', ') AS registradas FROM vehicles.vehicles GROUP BY 1 HAVING count(*) > 1"),
        new Check("D4", "DUPLICADOS", "MEDIA", "Puntos de entrega activos repetidos (mismo nombre y dirección)",
            "Un destino se registra una sola vez.",
            "SELECT lower(trim(name)) AS nombre, lower(trim(coalesce(address, ''))) AS dirección, count(*) AS veces, string_agg(id::text, ', ') AS ids FROM routes.delivery_points WHERE is_active GROUP BY 1, 2 HAVING count(*) > 1"),
        new Check("D5", "DUPLICADOS", "MEDIA", "Asistencia registrada dos veces el mismo día",
            "Un registro de asistencia por empleado y fecha.",
            "SELECT employee_id, date, count(*) AS veces FROM staff.attendances GROUP BY employee_id, date HAVING count(*) > 1"),

        new Check("I1", "INCONSISTENCIAS", "ALTA", "Cargas con una placa que no existe en la flota",
            "Toda carga se asigna a un vehículo registrado.",
            "SELECT l.id AS carga, l.vehicle_plate AS placa, l.status AS estado, l.created_by FROM loads.loads l LEFT JOIN vehicles.vehicles v ON v.license_plate = l.vehicle_plate WHERE v.id IS NULL"),
        new Check("I2", "INCONSISTENCIAS", "ALTA", "Cargas con un movilizador que no existe o no es MOV",
            "La carga la registra un movilizador válido.",
            "SELECT l.id AS carga, l.mobilizer_id AS movilizador, r.code AS rol FROM loads.loads l LEFT JOIN staff.employees e ON e.id = l.mobilizer_id LEFT JOIN staff.roles r ON r.id = e.role_id WHERE e.id IS NULL OR r.code NOT IN ('MOV', 'SUP', 'ADM')"),
        new Check("I3", "INCONSISTENCIAS", "ALTA", "Despachos con un conductor que no existe o no es conductor",
            "Solo un empleado con rol DRV puede conducir un despacho.",
            "SELECT d.id AS despacho, d.driver_id AS conductor, r.code AS rol FROM routes.dispatches d LEFT JOIN staff.employees e ON e.id = d.driver_id LEFT JOIN staff.roles r ON r.id = e.role_id WHERE e.id IS NULL OR r.code <> 'DRV'"),
        new Check("I4", "INCONSISTENCIAS", "ALTA", "Despachos con un vehículo que no existe",
            "Todo despacho usa un vehículo de la flota.",
            "SELECT d.id AS despacho, d.vehicle_plate AS placa FROM routes.dispatches d LEFT JOIN vehicles.vehicles v ON v.license_plate = d.vehicle_plate WHERE v.id IS NULL"),
        new Check("I5", "INCONSISTENCIAS", "ALTA", "Despachos que apuntan a una carga inexistente",
            "La carga asociada al despacho existe.",
            "SELECT d.id AS despacho, d.load_id AS carga FROM routes.dispatches d LEFT JOIN loads.loads l ON l.id = d.load_id WHERE d.load_id IS NOT NULL AND l.id IS NULL"),
        new Check("I6", "INCONSISTENCIAS", "MEDIA", "Despachos con ayudantes que no existen",
            "Los ayudantes son empleados registrados.",
            "SELECT d.id AS despacho, d.helper1_id AS ayudante1, d.helper2_id AS ayudante2 FROM routes.dispatches d WHERE (d.helper1_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM staff.employees e WHERE e.id = d.helper1_id)) OR (d.helper2_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM staff.employees e WHERE e.id = d.helper2_id))"),
        new Check("I7", "INCONSISTENCIAS", "MEDIA", "Despachos que retornan antes de salir",
            "La hora de retorno es posterior a la de salida.",
            "SELECT id AS despacho, actual_departure_time AS salida, return_time AS retorno FROM routes.dispatches WHERE return_time < actual_departure_time"),
        new Check("I8", "INCONSISTENCIAS", "MEDIA", "Vehículos 'En ruta' sin un despacho activo",
            "El estado del vehículo coincide con sus despachos.",
            "SELECT v.license_plate AS placa, v.status AS estado FROM vehicles.vehicles v WHERE v.status = '04' AND NOT EXISTS (SELECT 1 FROM routes.dispatches d WHERE d.vehicle_plate = v.license_plate AND d.status IN ('01', '02'))"),
        new Check("I9", "INCONSISTENCIAS", "MEDIA", "Cargas que terminan antes de empezar",
            "El fin de carga es posterior al inicio.",
            "SELECT id AS carga, loading_start_time AS inicio, loading_end_time AS fin FROM loads.loads WHERE loading_end_time < loading_start_time"),
        new Check("I10", "INCONSISTENCIAS", "MEDIA", "Conductores activos sin licencia registrada",
            "Todo conductor activo tiene licencia.",
            "SELECT e.id, e.dni, e.first_name || ' ' || e.last_name AS nombre FROM staff.employees e JOIN staff.roles r ON r.id = e.role_id WHERE r.code = 'DRV' AND e.is_active AND coalesce(trim(e.license_number), '') = ''"),

        new Check("V1", "SIN VALIDAR", "ALTA", "DNI con formato inválido (no son 8 dígitos)",
            "DNI peruano: exactamente 8 dígitos.",
            "SELECT id, dni, first_name || ' ' || last_name AS nombre FROM staff.employees WHERE dni !~ '^[0-9]{8}$'"),
        new Check("V2", "SIN VALIDAR", "MEDIA", "Correos con formato inválido",
            "Formato usuario@dominio.ext.",
            "SELECT id, dni, email FROM staff.employees WHERE email IS NOT NULL AND email !~* '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'"),
        new Check("V3", "SIN VALIDAR", "BAJA", "Teléfonos con formato inválido",
            "Solo dígitos (6 a 15), con + opcional.",
            "SELECT 'empleado' AS origen, id, phone AS teléfono FROM staff.employees WHERE phone IS NOT NULL AND phone !~ '^\\+?[0-9 ]{6,15}$' UNION ALL SELECT 'punto de entrega', id, phone FROM routes.delivery_points WHERE phone IS NOT NULL AND phone <> '' AND phone !~ '^\\+?[0-9 ]{6,15}$'"),
        new Check("V4", "SIN VALIDAR", "MEDIA", "Vehículos con año de fabricación fuera de rango",
            "Entre 1980 y el año siguiente al actual.",
            "SELECT license_plate AS placa, year AS año FROM vehicles.vehicles WHERE year IS NOT NULL AND (year < 1980 OR year > extract(year FROM current_date) + 1)"),
        new Check("V5", "SIN VALIDAR", "MEDIA", "Kilometraje negativo",
            "El kilometraje no puede ser negativo.",
            "SELECT license_plate AS placa, mileage AS km FROM vehicles.vehicles WHERE mileage < 0"),
        new Check("V6", "SIN VALIDAR", "MEDIA", "Detalles de carga con cantidad o peso no positivos",
            "Cantidad ≥ 1 y peso > 0.",
            "SELECT id, load_id AS carga, quantity AS cantidad, weight_kg AS peso FROM loads.load_details WHERE quantity < 1 OR weight_kg <= 0"),
        new Check("V7", "SIN VALIDAR", "MEDIA", "Vehículos activos con SOAT vencido",
            "Ningún vehículo activo circula con SOAT vencido.",
            "SELECT license_plate AS placa, soat_expiry_date AS vence_soat FROM vehicles.vehicles WHERE is_active AND soat_expiry_date < current_date"),
        new Check("V8", "SIN VALIDAR", "BAJA", "Vehículos activos con revisión técnica vencida (más de 1 año)",
            "Revisión técnica vigente (menos de 12 meses).",
            "SELECT license_plate AS placa, technical_inspection_date AS revisión FROM vehicles.vehicles WHERE is_active AND technical_inspection_date < current_date - interval '1 year'"),
        new Check("V9", "SIN VALIDAR", "ALTA", "Empleados activos sin contraseña",
            "Toda cuenta activa tiene credencial.",
            "SELECT id, dni, first_name || ' ' || last_name AS nombre FROM staff.employees WHERE is_active AND coalesce(password_hash, '') = ''")
    );

    public Map<String, Object> database() {
        List<Map<String, Object>> results = new ArrayList<>();
        for (Check c : CHECKS) {
            Map<String, Object> r = row("code", c.code(), "category", c.category(), "severity", c.severity(),
                    "title", c.title(), "criterion", c.criterion(), "sql", c.sql());
            try {
                List<Map<String, Object>> sample = jdbc.queryForList(c.sql() + " LIMIT 100");
                r.put("count", sample.size());
                r.put("sample", sample.size() > 10 ? sample.subList(0, 10) : sample);
            } catch (Exception e) {
                r.put("count", -1);
                r.put("error", e.getMessage());
            }
            results.add(r);
        }
        Map<String, Object> counts = jdbc.queryForMap("""
                SELECT (SELECT count(*) FROM staff.employees) AS employees,
                       (SELECT count(*) FROM vehicles.vehicles) AS vehicles,
                       (SELECT count(*) FROM loads.loads) AS loads,
                       (SELECT count(*) FROM routes.dispatches) AS dispatches,
                       (SELECT count(*) FROM routes.delivery_points) AS delivery_points""");
        boolean simulated = Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM staff.employees WHERE created_by = ?)", Boolean.class, SIM_MARK));
        return row("checks", results, "counts", counts, "simulationActive", simulated);
    }

    /**
     * Inserta datos corruptos directamente en la BD (saltandose la API y sus validaciones) para demostrar
     * que la auditoria los detecta. Todo queda marcado con created_by = SIMULACION-AUDITORIA.
     */
    @Transactional
    public Map<String, Object> simulate() {
        clearSimulation();
        jdbc.execute("SET LOCAL application_name = 'auditoria-simulacion'");
        List<String> inserted = new ArrayList<>();
        Map<String, String> mark = Map.of("created_by", SIM_MARK, "modified_by", SIM_MARK);

        Map<String, Object> emp = jdbc.queryForMap("SELECT id, email FROM staff.employees WHERE email IS NOT NULL ORDER BY id LIMIT 1");
        String movRole = String.valueOf(jdbc.queryForObject("SELECT id FROM staff.roles WHERE code = 'MOV'", Integer.class));
        Map<String, String> e = new java.util.HashMap<>(mark);
        e.putAll(Map.of("dni", "1234567", "email", ((String) emp.get("email")).toUpperCase(), "first_name", "Usuario",
                "last_name", "Duplicado", "phone", "abc-123", "role_id", movRole, "is_active", "true"));
        e.put("password_hash", null);
        e.put("license_number", null);
        cloneRow("staff", "employees", ((Number) emp.get("id")).longValue(), e);
        inserted.add("Empleado con DNI de 7 dígitos, correo duplicado en mayúsculas, teléfono inválido y sin contraseña");

        Map<String, Object> veh = jdbc.queryForMap("SELECT id, license_plate FROM vehicles.vehicles ORDER BY id LIMIT 1");
        String dupPlate = ((String) veh.get("license_plate")).toLowerCase().replace("-", "");
        Map<String, String> v = new java.util.HashMap<>(mark);
        v.putAll(Map.of("license_plate", dupPlate, "brand", "Simulado", "year", "1950", "mileage", "-500", "status", "04", "is_active", "true"));
        cloneRow("vehicles", "vehicles", ((Number) veh.get("id")).longValue(), v);
        inserted.add("Vehículo con placa duplicada (" + dupPlate + "), año 1950, km negativo y 'En ruta' sin despacho");

        List<Long> loadIds = jdbc.queryForList("SELECT id FROM loads.loads ORDER BY id LIMIT 1", Long.class);
        if (!loadIds.isEmpty()) {
            Map<String, String> l = new java.util.HashMap<>(mark);
            l.putAll(Map.of("vehicle_plate", "ZZZ-999", "mobilizer_id", "999999", "remarks", SIM_MARK,
                    "loading_start_time", java.time.LocalDateTime.now().toString(),
                    "loading_end_time", java.time.LocalDateTime.now().minusHours(2).toString()));
            cloneRow("loads", "loads", loadIds.getFirst(), l);
            inserted.add("Carga con placa ZZZ-999 inexistente, movilizador inexistente y fin antes del inicio");
        }

        List<Long> pointIds = jdbc.queryForList(
                "SELECT id FROM routes.delivery_points WHERE is_active AND created_by IS DISTINCT FROM ? ORDER BY id LIMIT 1", Long.class, SIM_MARK);
        if (!pointIds.isEmpty()) {
            Map<String, String> p = new java.util.HashMap<>(mark);
            p.putAll(Map.of("reference", SIM_MARK, "phone", "12-ab"));
            cloneRow("routes", "delivery_points", pointIds.getFirst(), p);
            inserted.add("Punto de entrega duplicado con teléfono inválido");
        }
        return row("ok", true, "inserted", inserted);
    }

    /**
     * Copia una fila existente cambiando solo las columnas indicadas. Asi la simulacion funciona sea cual sea
     * el DDL (Flyway o Hibernate) y respeta las columnas NOT NULL que no conocemos.
     */
    private void cloneRow(String schema, String table, long sourceId, Map<String, String> overrides) {
        List<Map<String, Object>> cols = jdbc.queryForList("""
                SELECT column_name, data_type FROM information_schema.columns
                WHERE table_schema = ? AND table_name = ? AND column_name <> 'id' AND is_generated = 'NEVER'
                ORDER BY ordinal_position""", schema, table);
        StringBuilder names = new StringBuilder(), select = new StringBuilder();
        List<Object> args = new ArrayList<>();
        for (Map<String, Object> c : cols) {
            String col = (String) c.get("column_name");
            if (!names.isEmpty()) { names.append(", "); select.append(", "); }
            names.append('"').append(col).append('"');
            if (overrides.containsKey(col)) {
                select.append("CAST(? AS ").append(c.get("data_type")).append(')');
                args.add(overrides.get(col));
            } else {
                select.append('"').append(col).append('"');
            }
        }
        args.add(sourceId);
        String fq = AuditSql.qualified(schema, table);
        jdbc.update("INSERT INTO " + fq + " (" + names + ") SELECT " + select + " FROM " + fq + " WHERE id = ?", args.toArray());
    }

    @Transactional
    public Map<String, Object> clearSimulation() {
        jdbc.execute("SET LOCAL application_name = 'auditoria-simulacion'");
        int n = 0;
        n += jdbc.update("DELETE FROM loads.loads WHERE created_by = ?", SIM_MARK);
        n += jdbc.update("DELETE FROM vehicles.vehicles WHERE created_by = ?", SIM_MARK);
        n += jdbc.update("DELETE FROM routes.delivery_points WHERE created_by = ?", SIM_MARK);
        n += jdbc.update("DELETE FROM staff.employees WHERE created_by = ?", SIM_MARK);
        return row("ok", true, "deleted", n);
    }

    // =====================================================================================
    // 4. Logs
    // =====================================================================================

    public Map<String, Object> logs(LocalDate from, LocalDate to, String user, String status, String method,
                                    String q, int page, int size) {
        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> args = new ArrayList<>();
        if (from != null) { where.append(" AND ts >= ?::date"); args.add(from.toString()); }
        if (to != null) { where.append(" AND ts < ?::date + 1"); args.add(to.toString()); }
        if (user != null && !user.isBlank()) {
            where.append(" AND (employee_name ILIKE ? OR employee_id = ? OR login_dni = ?)");
            args.add("%" + user.trim() + "%"); args.add(user.trim()); args.add(user.trim());
        }
        if (status != null && !status.isBlank()) {
            if (status.matches("[1-5]xx")) {
                int base = (status.charAt(0) - '0') * 100;
                where.append(" AND status BETWEEN ? AND ?"); args.add(base); args.add(base + 99);
            } else if (status.matches("\\d{3}")) {
                where.append(" AND status = ?"); args.add(Integer.parseInt(status));
            }
        }
        if (method != null && !method.isBlank()) { where.append(" AND method = ?"); args.add(method.toUpperCase()); }
        if (q != null && !q.isBlank()) { where.append(" AND (path ILIKE ? OR ip ILIKE ?)"); args.add("%" + q.trim() + "%"); args.add("%" + q.trim() + "%"); }

        Long total = jdbc.queryForObject("SELECT count(*) FROM audit.access_log" + where, Long.class, args.toArray());
        List<Object> pageArgs = new ArrayList<>(args);
        pageArgs.add(Math.min(Math.max(size, 1), 200));
        pageArgs.add(Math.max(page, 0) * Math.min(Math.max(size, 1), 200));
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, ts, ip, method, path, query, status, duration_ms, employee_id, role, employee_name, login_dni, user_agent"
                        + " FROM audit.access_log" + where + " ORDER BY ts DESC LIMIT ? OFFSET ?", pageArgs.toArray());
        Map<String, Object> stats = jdbc.queryForMap("""
                SELECT count(*) AS total_24h,
                       count(*) FILTER (WHERE status >= 400 AND status < 500) AS client_errors_24h,
                       count(*) FILTER (WHERE status >= 500) AS server_errors_24h,
                       count(DISTINCT coalesce(employee_id, ip)) AS actors_24h,
                       min(ts) AS oldest
                FROM audit.access_log WHERE ts > now() - interval '24 hours'""");
        stats.put("retentionOldest", jdbc.queryForObject("SELECT min(ts) FROM audit.access_log", Object.class));
        return row("total", total, "rows", rows, "stats", stats);
    }

    record Rule(String code, String severity, String title, String description, String sql) {}

    static final List<Rule> RULES = List.of(
        new Rule("L1", "ALTA", "Fuerza bruta sobre una cuenta",
            "5 o más logins fallidos al mismo DNI en una ventana de 10 minutos.",
            """
            SELECT login_dni AS dni, count(*) AS intentos, min(ts) AS desde, max(ts) AS hasta, string_agg(DISTINCT ip, ', ') AS ips
            FROM audit.access_log WHERE path LIKE '/api/auth/login%' AND status IN (401, 423) AND ts > now() - interval '7 days'
            GROUP BY login_dni, floor(extract(epoch FROM ts) / 600) HAVING count(*) >= 5 ORDER BY max(ts) DESC"""),
        new Rule("L2", "ALTA", "Rociado de contraseñas desde una IP",
            "Una misma IP prueba 3 o más DNIs distintos con fallos en 10 minutos.",
            """
            SELECT ip, count(DISTINCT login_dni) AS cuentas, count(*) AS intentos, min(ts) AS desde, max(ts) AS hasta
            FROM audit.access_log WHERE path LIKE '/api/auth/login%' AND status IN (401, 423) AND ts > now() - interval '7 days'
            GROUP BY ip, floor(extract(epoch FROM ts) / 600) HAVING count(DISTINCT login_dni) >= 3 ORDER BY max(ts) DESC"""),
        new Rule("L3", "MEDIA", "Cuentas bloqueadas por intentos fallidos",
            "El sistema bloqueó la cuenta 15 minutos (HTTP 423).",
            """
            SELECT login_dni AS dni, count(*) AS rechazos_bloqueado, min(ts) AS desde, max(ts) AS hasta
            FROM audit.access_log WHERE status = 423 AND ts > now() - interval '7 days' GROUP BY login_dni ORDER BY max(ts) DESC"""),
        new Rule("L4", "MEDIA", "Intentos de acceso a funciones no permitidas",
            "Usuarios autenticados que reciben 403 (posible escalamiento de privilegios).",
            """
            SELECT employee_name AS usuario, role AS rol, count(*) AS intentos, string_agg(DISTINCT method || ' ' || path, ' | ') AS recursos, max(ts) AS ultimo
            FROM audit.access_log WHERE status = 403 AND ts > now() - interval '7 days'
            GROUP BY employee_name, role ORDER BY count(*) DESC"""),
        new Rule("L5", "MEDIA", "Peticiones con token ausente, vencido o falsificado",
            "HTTP 401 fuera del login: alguien intenta usar la API sin credenciales válidas.",
            """
            SELECT ip, count(*) AS intentos, string_agg(DISTINCT path, ' | ') AS rutas, min(ts) AS desde, max(ts) AS hasta
            FROM audit.access_log WHERE status = 401 AND path NOT LIKE '/api/auth/%' AND ts > now() - interval '7 days'
            GROUP BY ip ORDER BY count(*) DESC"""),
        new Rule("L6", "ALTA", "Exceso de peticiones (rate limit)",
            "Más de 120 peticiones por minuto desde una IP (HTTP 429).",
            """
            SELECT ip, count(*) AS bloqueadas, min(ts) AS desde, max(ts) AS hasta
            FROM audit.access_log WHERE status = 429 AND ts > now() - interval '7 days' GROUP BY ip ORDER BY count(*) DESC"""),
        new Rule("L7", "ALTA", "Sondeo de endpoints internos",
            "Peticiones a rutas internas que el gateway oculta (solo las usan los servicios entre sí).",
            """
            SELECT coalesce(employee_name, ip) AS origen, count(*) AS intentos, string_agg(DISTINCT path, ' | ') AS rutas, max(ts) AS ultimo
            FROM audit.access_log WHERE status = 404 AND path ~ '^/api/employees/(auth/|[^/]+/active)' AND ts > now() - interval '7 days'
            GROUP BY 1 ORDER BY count(*) DESC"""),
        new Rule("L8", "ALTA", "Eliminaciones masivas",
            "5 o más DELETE del mismo usuario en 5 minutos.",
            """
            SELECT employee_name AS usuario, role AS rol, count(*) AS eliminaciones, min(ts) AS desde, max(ts) AS hasta
            FROM audit.access_log WHERE method = 'DELETE' AND status < 400 AND ts > now() - interval '7 days'
            GROUP BY employee_name, role, floor(extract(epoch FROM ts) / 300) HAVING count(*) >= 5 ORDER BY max(ts) DESC"""),
        new Rule("L9", "BAJA", "Modificaciones fuera del horario laboral",
            "Escrituras exitosas entre las 22:00 y las 06:00 (hora de Lima).",
            """
            SELECT employee_name AS usuario, role AS rol, count(*) AS operaciones, min(ts) AS desde, max(ts) AS hasta
            FROM audit.access_log WHERE method IN ('POST', 'PUT', 'PATCH', 'DELETE') AND status < 400 AND path NOT LIKE '/api/auth/%'
              AND (extract(hour FROM ts AT TIME ZONE 'America/Lima') >= 22 OR extract(hour FROM ts AT TIME ZONE 'America/Lima') < 6)
              AND ts > now() - interval '7 days'
            GROUP BY employee_name, role ORDER BY max(ts) DESC"""),
        new Rule("L10", "MEDIA", "Errores internos del servidor",
            "Respuestas 5xx: fallas que pueden ocultar ataques o datos inválidos.",
            """
            SELECT method || ' ' || path AS recurso, status, count(*) AS veces, max(ts) AS ultimo
            FROM audit.access_log WHERE status >= 500 AND ts > now() - interval '7 days'
            GROUP BY 1, 2 ORDER BY count(*) DESC"""),
        new Rule("L11", "MEDIA", "Cambios hechos directamente en la base de datos",
            "Modificaciones que no pasaron por la aplicación (psql, pgAdmin, scripts).",
            """
            SELECT schema_name || '.' || table_name AS tabla, operation AS operacion, client_app AS herramienta, db_user AS usuario_bd, count(*) AS cambios, max(ts) AS ultimo
            FROM audit.change_log WHERE source = 'DIRECTO_BD' AND ts > now() - interval '7 days'
            GROUP BY 1, 2, 3, 4 ORDER BY max(ts) DESC""")
    );

    public List<Map<String, Object>> alerts() {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Rule r : RULES) {
            Map<String, Object> m = row("code", r.code(), "severity", r.severity(), "title", r.title(), "description", r.description());
            try {
                List<Map<String, Object>> hits = jdbc.queryForList(r.sql() + " LIMIT 50");
                m.put("count", hits.size());
                m.put("hits", hits);
            } catch (Exception e) {
                m.put("count", -1);
                m.put("error", e.getMessage());
            }
            out.add(m);
        }
        return out;
    }

    // =====================================================================================
    // 5. Cambios
    // =====================================================================================

    public Map<String, Object> changes(String table, String actor, String op, String source, int page, int size) {
        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> args = new ArrayList<>();
        if (table != null && !table.isBlank()) { where.append(" AND c.schema_name || '.' || c.table_name = ?"); args.add(table); }
        if (actor != null && !actor.isBlank()) {
            where.append(" AND (c.actor = ? OR (e.first_name || ' ' || e.last_name) ILIKE ?)");
            args.add(actor.trim()); args.add("%" + actor.trim() + "%");
        }
        if (op != null && !op.isBlank()) { where.append(" AND c.operation = ?"); args.add(op.toUpperCase()); }
        if (source != null && !source.isBlank()) { where.append(" AND c.source = ?"); args.add(source.toUpperCase()); }
        String from = " FROM audit.change_log c"
                + " LEFT JOIN staff.employees e ON e.id::text = c.actor"
                + " LEFT JOIN staff.roles r ON r.id = e.role_id";
        Long total = jdbc.queryForObject("SELECT count(*)" + from + where, Long.class, args.toArray());
        int lim = Math.min(Math.max(size, 1), 100);
        List<Object> pageArgs = new ArrayList<>(args);
        pageArgs.add(lim);
        pageArgs.add(Math.max(page, 0) * lim);
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT c.id, c.ts, c.schema_name || '.' || c.table_name AS table_name, c.operation, c.row_id, c.actor,
                       e.first_name || ' ' || e.last_name AS actor_name, r.code AS actor_role,
                       c.db_user, c.client_app, c.source, c.old_data::text AS old_data, c.new_data::text AS new_data"""
                + from + where + " ORDER BY c.ts DESC LIMIT ? OFFSET ?", pageArgs.toArray());
        List<Map<String, Object>> byTable = jdbc.queryForList("""
                SELECT schema_name || '.' || table_name AS table_name,
                       count(*) FILTER (WHERE operation = 'INSERT') AS inserts,
                       count(*) FILTER (WHERE operation = 'UPDATE') AS updates,
                       count(*) FILTER (WHERE operation = 'DELETE') AS deletes,
                       count(*) FILTER (WHERE source = 'DIRECTO_BD') AS direct, max(ts) AS last_change
                FROM audit.change_log GROUP BY 1 ORDER BY max(ts) DESC""");
        List<Map<String, Object>> coverage = jdbc.queryForList(TriggerInstaller.TABLES_SQL);
        return row("total", total, "rows", rows, "byTable", byTable, "coverage", coverage);
    }

    // =====================================================================================
    // 8. Rendimiento
    // =====================================================================================

    /** Solo trafico operativo: se excluyen las consultas del propio modulo de auditoria y rutas fuera de /api. */
    public Map<String, Object> performance(int hours) {
        int h = Math.min(Math.max(hours, 1), 24 * 7);
        String endpoint = "regexp_replace(path, '/[^/]*[0-9][^/]*', '/{id}', 'g')";
        List<Map<String, Object>> endpoints = jdbc.queryForList(
                "SELECT method, " + endpoint + """
                 AS endpoint, count(*) AS requests, round(avg(duration_ms)) AS avg_ms,
                       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::numeric) AS p50_ms,
                       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric) AS p95_ms,
                       max(duration_ms) AS max_ms, count(*) FILTER (WHERE status >= 500) AS errors
                FROM audit.access_log WHERE ts > now() - make_interval(hours => ?) AND path LIKE '/api/%' AND path NOT LIKE '/api/audit%'
                GROUP BY 1, 2 ORDER BY p95_ms DESC""", h);
        Map<String, Object> overall = jdbc.queryForMap("""
                SELECT count(*) AS requests, round(avg(duration_ms)) AS avg_ms,
                       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric) AS p95_ms,
                       max(duration_ms) AS max_ms,
                       round(100.0 * count(*) FILTER (WHERE status >= 500) / greatest(count(*), 1), 2) AS error_pct
                FROM audit.access_log WHERE ts > now() - make_interval(hours => ?) AND path LIKE '/api/%' AND path NOT LIKE '/api/audit%'""", h);
        List<Map<String, Object>> timeline = jdbc.queryForList("""
                SELECT to_timestamp(floor(extract(epoch FROM ts) / 300) * 300) AS bucket, count(*) AS requests,
                       round(avg(duration_ms)) AS avg_ms,
                       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric) AS p95_ms
                FROM audit.access_log WHERE ts > now() - make_interval(hours => ?) AND path LIKE '/api/%' AND path NOT LIKE '/api/audit%'
                GROUP BY 1 ORDER BY 1""", h);
        List<Map<String, Object>> slowest = jdbc.queryForList("""
                SELECT ts, method, path, status, duration_ms, employee_name FROM audit.access_log
                WHERE ts > now() - make_interval(hours => ?) AND path LIKE '/api/%' AND path NOT LIKE '/api/audit%' ORDER BY duration_ms DESC LIMIT 10""", h);
        List<Map<String, Object>> tables = jdbc.queryForList("""
                SELECT schemaname || '.' || relname AS table_name, n_live_tup AS rows, seq_scan, coalesce(idx_scan, 0) AS idx_scan,
                       n_tup_ins AS inserts, n_tup_upd AS updates, n_tup_del AS deletes,
                       pg_size_pretty(pg_total_relation_size(relid)) AS size
                FROM pg_stat_user_tables WHERE schemaname IN ('staff','vehicles','loads','routes','audit')
                ORDER BY seq_scan DESC""");
        Map<String, Object> db = jdbc.queryForMap("""
                SELECT pg_size_pretty(pg_database_size(current_database())) AS size,
                       (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS connections,
                       (SELECT setting FROM pg_settings WHERE name = 'max_connections') AS max_connections,
                       round(100.0 * blks_hit / greatest(blks_hit + blks_read, 1), 2) AS cache_hit_pct
                FROM pg_stat_database WHERE datname = current_database()""");
        return row("hours", h, "overall", overall, "endpoints", endpoints, "timeline", timeline,
                "slowest", slowest, "tables", tables, "db", db);
    }

    // =====================================================================================
    // 9. Disponibilidad (historial)
    // =====================================================================================

    public List<Map<String, Object>> uptime() {
        return jdbc.queryForList("""
                SELECT service,
                       round(100.0 * count(*) FILTER (WHERE status = 'UP' AND ts > now() - interval '24 hours')
                             / nullif(count(*) FILTER (WHERE ts > now() - interval '24 hours'), 0), 2) AS uptime_24h,
                       round(100.0 * count(*) FILTER (WHERE status = 'UP') / nullif(count(*), 0), 2) AS uptime_7d,
                       round(avg(latency_ms) FILTER (WHERE status = 'UP' AND ts > now() - interval '24 hours')) AS avg_latency_24h,
                       count(*) AS checks_7d,
                       max(ts) FILTER (WHERE status <> 'UP') AS last_down
                FROM audit.health_check WHERE ts > now() - interval '7 days'
                  AND service IN ('api-gateway','auth-service','personal-service','vehiculos-service','cargas-service','rutas-service','reportes-service','eureka-server')
                GROUP BY service ORDER BY service""");
    }

    public List<Map<String, Object>> healthHistory() {
        return jdbc.queryForList("""
                SELECT service, ts, status, latency_ms FROM (
                    SELECT service, ts, status, latency_ms, row_number() OVER (PARTITION BY service ORDER BY ts DESC) AS rn
                    FROM audit.health_check) x
                WHERE rn <= 60 ORDER BY service, ts""");
    }

    // =====================================================================================
    // Resumen para el tablero (estado de cada punto)
    // =====================================================================================

    public Map<String, Object> facts() {
        Map<String, Object> f = jdbc.queryForMap("""
                SELECT (SELECT count(*) FROM audit.access_log WHERE ts > now() - interval '24 hours') AS requests_24h,
                       (SELECT count(*) FROM audit.access_log WHERE ts > now() - interval '24 hours' AND status IN (401, 403, 404, 423, 429)) AS blocked_24h,
                       (SELECT count(*) FROM audit.change_log WHERE ts > now() - interval '7 days') AS changes_7d,
                       (SELECT count(*) FROM audit.change_log WHERE source = 'DIRECTO_BD' AND ts > now() - interval '7 days') AS direct_changes_7d,
                       (SELECT round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric) FROM audit.access_log WHERE ts > now() - interval '24 hours' AND path LIKE '/api/%' AND path NOT LIKE '/api/audit%') AS p95_24h,
                       (SELECT max(ts) FROM audit.backup) AS last_backup,
                       (SELECT max(verified_at) FROM audit.backup) AS last_verified,
                       (SELECT max(restored_at) FROM audit.backup) AS last_restore_test,
                       (SELECT count(*) FROM audit.backup) AS backups""");
        List<Map<String, Object>> coverage = jdbc.queryForList(TriggerInstaller.TABLES_SQL);
        f.put("tables", coverage.size());
        f.put("tablesWithTrigger", coverage.stream().filter(t -> Boolean.TRUE.equals(t.get("has_trigger"))).count());
        return f;
    }
}
