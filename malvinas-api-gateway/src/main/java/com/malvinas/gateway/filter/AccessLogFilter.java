package com.malvinas.gateway.filter;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.util.ContentCachingRequestWrapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Bitacora de accesos: cada request que pasa por el gateway queda en audit.access_log
 * (quien, que, desde donde, resultado y cuanto tardo). Es la fuente de las auditorias
 * de logs, rendimiento y accesos. El insert es asincrono: si la BD falla, el proxy sigue.
 * Del login solo se guarda el DNI; la contrasena nunca se lee ni se almacena.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class AccessLogFilter implements Filter {

    public static final String ATTR_ID = "emp.id";
    public static final String ATTR_ROLE = "emp.role";
    public static final String ATTR_NAME = "emp.name";

    private static final Logger log = LoggerFactory.getLogger(AccessLogFilter.class);
    private static final Pattern DNI = Pattern.compile("\"dni\"\\s*:\\s*\"([^\"]{1,20})\"");
    private static final String SQL = """
            INSERT INTO audit.access_log
              (ip, method, path, query, status, duration_ms, employee_id, role, employee_name, login_dni, user_agent)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)""";

    private final JdbcTemplate jdbc;
    // ponytail: un hilo virtual por insert; cola con batch si el trafico crece mucho
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

    public AccessLogFilter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain)
            throws IOException, ServletException {
        HttpServletRequest request = (HttpServletRequest) req;
        HttpServletResponse response = (HttpServletResponse) res;
        String path = request.getRequestURI();
        if ("OPTIONS".equalsIgnoreCase(request.getMethod()) || path.startsWith("/actuator")) {
            chain.doFilter(req, res);
            return;
        }

        boolean isLogin = path.startsWith("/api/auth/login");
        HttpServletRequest wrapped = isLogin ? new ContentCachingRequestWrapper(request, 2048) : request;
        long start = System.nanoTime();
        try {
            chain.doFilter(wrapped, res);
        } finally {
            long ms = (System.nanoTime() - start) / 1_000_000;
            String dni = isLogin ? extractDni((ContentCachingRequestWrapper) wrapped) : null;
            Object[] row = {
                    clientIp(request), request.getMethod(), cut(path, 300), cut(request.getQueryString(), 300),
                    response.getStatus(), ms,
                    request.getAttribute(ATTR_ID), request.getAttribute(ATTR_ROLE), request.getAttribute(ATTR_NAME),
                    dni, cut(request.getHeader("User-Agent"), 300)
            };
            executor.submit(() -> {
                try {
                    jdbc.update(SQL, row);
                } catch (Exception e) {
                    log.warn("No se pudo registrar el acceso en audit.access_log: {}", e.getMessage());
                }
            });
        }
    }

    private static String extractDni(ContentCachingRequestWrapper w) {
        Matcher m = DNI.matcher(new String(w.getContentAsByteArray(), StandardCharsets.UTF_8));
        return m.find() ? m.group(1) : null;
    }

    static String clientIp(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) return forwarded.split(",")[0].trim();
        return request.getRemoteAddr();
    }

    private static String cut(String s, int max) {
        return s == null || s.length() <= max ? s : s.substring(0, max);
    }
}
