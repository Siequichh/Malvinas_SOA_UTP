package com.malvinas.reportes.audit;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.cloud.client.ServiceInstance;
import org.springframework.cloud.client.discovery.DiscoveryClient;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Monitoreo de disponibilidad: cada minuto consulta /actuator/health e /actuator/info de los
 * 8 componentes (los registrados en Eureka + Eureka mismo) y guarda el resultado en audit.health_check.
 */
@Component
public class HealthMonitor {

    private static final Logger log = LoggerFactory.getLogger(HealthMonitor.class);

    static final List<String> SERVICES = List.of(
            "api-gateway", "auth-service", "personal-service", "vehiculos-service",
            "cargas-service", "rutas-service", "reportes-service");
    static final String EUREKA = "eureka-server";

    private final DiscoveryClient discovery;
    private final JdbcTemplate jdbc;
    private final CircuitBreakerRegistry breakers;
    private final String eurekaBase;
    private final RestClient http;
    private final Map<String, Map<String, Object>> latest = new ConcurrentHashMap<>();

    public HealthMonitor(DiscoveryClient discovery, JdbcTemplate jdbc, CircuitBreakerRegistry breakers,
                         @Value("${eureka.client.service-url.defaultZone:http://localhost:8761/eureka}") String eurekaZone) {
        this.discovery = discovery;
        this.jdbc = jdbc;
        this.breakers = breakers;
        this.eurekaBase = eurekaZone.replaceAll("/eureka/?$", "");
        SimpleClientHttpRequestFactory rf = new SimpleClientHttpRequestFactory();
        rf.setConnectTimeout(Duration.ofSeconds(3));
        rf.setReadTimeout(Duration.ofSeconds(8));
        this.http = RestClient.builder().requestFactory(rf).build();
    }

    @Scheduled(initialDelay = 15_000, fixedDelay = 60_000)
    public void scheduled() {
        try {
            checkAll();
            jdbc.update("DELETE FROM audit.health_check WHERE ts < now() - interval '8 days'");
        } catch (Exception e) {
            log.warn("Monitoreo de disponibilidad fallo: {}", e.getMessage());
        }
    }

    /** Verifica todos los componentes en paralelo y persiste el resultado. */
    public List<Map<String, Object>> checkAll() throws Exception {
        List<String> all = new ArrayList<>(SERVICES);
        all.add(EUREKA);
        try (ExecutorService ex = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<Map<String, Object>>> futures = all.stream().map(s -> ex.submit(() -> check(s))).toList();
            List<Map<String, Object>> out = new ArrayList<>();
            for (Future<Map<String, Object>> f : futures) out.add(f.get());
            for (Map<String, Object> r : out) {
                jdbc.update("INSERT INTO audit.health_check (service, instance, status, latency_ms) VALUES (?,?,?,?)",
                        r.get("service"), r.get("instance"), r.get("status"), r.get("latencyMs"));
                latest.put((String) r.get("service"), r);
            }
            return out;
        }
    }

    private Map<String, Object> check(String service) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("service", service);
        String base;
        if (EUREKA.equals(service)) {
            base = eurekaBase;
        } else {
            List<ServiceInstance> instances = discovery.getInstances(service);
            if (instances.isEmpty()) {
                r.put("status", "SIN_REGISTRO");
                r.put("detail", "No está registrado en Eureka (apagado o iniciando)");
                r.put("checkedAt", Instant.now().toString());
                return r;
            }
            base = instances.getFirst().getUri().toString();
        }
        r.put("instance", base);
        long t0 = System.nanoTime();
        try {
            Map<?, ?> health = http.get().uri(base + "/actuator/health").retrieve().body(Map.class);
            r.put("latencyMs", (int) ((System.nanoTime() - t0) / 1_000_000));
            r.put("status", health != null ? String.valueOf(health.get("status")) : "DESCONOCIDO");
            if (health != null && health.get("components") instanceof Map<?, ?> comps) {
                Map<String, Object> c = new LinkedHashMap<>();
                comps.forEach((k, v) -> c.put(String.valueOf(k), v instanceof Map<?, ?> m ? m.get("status") : v));
                r.put("components", c);
            }
        } catch (Exception e) {
            r.put("latencyMs", (int) ((System.nanoTime() - t0) / 1_000_000));
            r.put("status", "DOWN");
            r.put("detail", e.getClass().getSimpleName());
        }
        try {
            Map<?, ?> info = http.get().uri(base + "/actuator/info").retrieve().body(Map.class);
            if (info != null && info.get("build") instanceof Map<?, ?> b) {
                r.put("version", b.get("version"));
                r.put("buildTime", b.get("time"));
                r.put("artifact", b.get("artifact"));
            }
        } catch (Exception ignored) {
            // info es opcional
        }
        r.put("checkedAt", Instant.now().toString());
        return r;
    }

    /**
     * Prueba de seguridad: llama a cada servicio directo por su URL (saltandose el gateway), SIN X-Internal-Key
     * y con headers de identidad falsificados (rol ADM). Lo esperado es 401 en todos.
     */
    public List<Map<String, Object>> directAccessTest() {
        Map<String, String> paths = new LinkedHashMap<>();
        paths.put("personal-service", "/api/employees");
        paths.put("vehiculos-service", "/api/vehicles");
        paths.put("cargas-service", "/api/loads");
        paths.put("rutas-service", "/api/dispatches");
        paths.put("auth-service", "/api/auth/validate?token=x");
        paths.put("reportes-service", "/api/kpis");
        List<Map<String, Object>> out = new ArrayList<>();
        paths.forEach((service, path) -> {
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("service", service);
            r.put("path", path);
            List<ServiceInstance> instances = discovery.getInstances(service);
            if (instances.isEmpty()) {
                r.put("status", null);
                r.put("ok", null);
                r.put("detail", "Servicio no registrado en Eureka");
            } else {
                String url = instances.getFirst().getUri() + path;
                r.put("url", url);
                try {
                    int code = http.get().uri(url)
                            .header("X-Employee-Id", "1").header("X-Employee-Role", "ADM").header("X-Employee-Name", "Atacante")
                            .exchange((req, res) -> res.getStatusCode().value());
                    r.put("status", code);
                    r.put("ok", code == 401 || code == 403);
                } catch (Exception e) {
                    r.put("status", null);
                    r.put("ok", null);
                    r.put("detail", e.getClass().getSimpleName());
                }
            }
            out.add(r);
        });
        return out;
    }

    public Map<String, Map<String, Object>> latest() {
        return latest;
    }

    public List<Map<String, Object>> circuitBreakers() {
        List<Map<String, Object>> out = new ArrayList<>();
        for (CircuitBreaker cb : breakers.getAllCircuitBreakers()) {
            CircuitBreaker.Metrics m = cb.getMetrics();
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("name", cb.getName());
            r.put("state", cb.getState().name());
            r.put("failureRate", m.getFailureRate());
            r.put("failedCalls", m.getNumberOfFailedCalls());
            r.put("successfulCalls", m.getNumberOfSuccessfulCalls());
            r.put("notPermittedCalls", m.getNumberOfNotPermittedCalls());
            r.put("threshold", cb.getCircuitBreakerConfig().getFailureRateThreshold());
            out.add(r);
        }
        return out;
    }
}
