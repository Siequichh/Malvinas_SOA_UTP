package com.malvinas.cargas.infrastructure.client;

import io.github.resilience4j.circuitbreaker.annotation.CircuitBreaker;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

@Component
public class VehiculosServiceClient {

    private static final Logger log = LoggerFactory.getLogger(VehiculosServiceClient.class);

    private final RestClient restClient;

    public VehiculosServiceClient(@Qualifier("lbBuilder") RestClient.Builder builder) {
        this.restClient = builder.baseUrl("http://vehiculos-service").build();
    }

    @CircuitBreaker(name = "vehiculos-service", fallbackMethod = "changeStatusFallback")
    public void changeVehicleStatus(String plate, String statusCode, String reason) {
        restClient.put()
                .uri("/api/vehicles/{plate}/status", plate)
                .body(new StatusChangeRequest(statusCode, reason, null))
                .retrieve()
                .toBodilessEntity();
    }

    public void changeStatusFallback(String plate, String statusCode, String reason, Throwable t) {
        log.error("vehiculos-service unreachable — cannot update vehicle status plate={} code={}: {}", plate, statusCode, t.getMessage());
    }

    /** true si la placa existe en la flota. Integridad referencial entre loads y vehicles (antes no se validaba). */
    @CircuitBreaker(name = "vehiculos-service", fallbackMethod = "existsFallback")
    public boolean vehicleExists(String plate) {
        return restClient.get().uri("/api/vehicles/{plate}", plate)
                .exchange((req, res) -> {
                    if (res.getStatusCode().value() == 404) return false;
                    if (res.getStatusCode().is2xxSuccessful()) return true;
                    throw new IllegalStateException("vehiculos-service respondio " + res.getStatusCode().value());
                });
    }

    public boolean existsFallback(String plate, Throwable t) {
        log.error("vehiculos-service unreachable — cannot validate plate={}: {}", plate, t.getMessage());
        throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE, "No se pudo validar el vehiculo, intente nuevamente");
    }

    public record StatusChangeRequest(String newStatusCode, String reason, Long employeeId) {}
}
