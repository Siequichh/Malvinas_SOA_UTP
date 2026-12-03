package com.malvinas.auth;

import com.malvinas.auth.application.dto.LoginRequest;
import com.malvinas.auth.config.JwtProperties;
import com.malvinas.auth.domain.service.impl.AuthServiceImpl;
import com.malvinas.auth.infrastructure.client.PersonalServiceClient;
import com.malvinas.auth.infrastructure.client.PersonalServiceClient.EmployeeAuthInfo;
import com.malvinas.auth.infrastructure.security.JwtService;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.server.ResponseStatusException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** 5 intentos fallidos bloquean la cuenta (423), incluso si despues se usa la contrasena correcta. */
class AuthLockoutTest {

    private final PersonalServiceClient personal = mock(PersonalServiceClient.class);
    private final AuthServiceImpl auth = new AuthServiceImpl(personal, newJwt());

    private static JwtService newJwt() {
        JwtProperties p = new JwtProperties();
        p.setSecret("test-secret-auth-lockout");
        p.setAccessTokenExpiration(3_600_000L);
        p.setRefreshTokenExpiration(604_800_000L);
        return new JwtService(p);
    }

    @Test
    void fiveFailures_lockTheAccount() {
        String hash = new BCryptPasswordEncoder().encode("Correcta123");
        when(personal.findByDni("00000099")).thenReturn(
                new EmployeeAuthInfo(9L, "00000099", "Ana", "Perez", hash, "SUP", true));

        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> auth.login(new LoginRequest("00000099", "mala")))
                    .isInstanceOf(ResponseStatusException.class).hasMessageContaining("401");
        }
        assertThatThrownBy(() -> auth.login(new LoginRequest("00000099", "Correcta123")))
                .isInstanceOf(ResponseStatusException.class).hasMessageContaining("423");
    }

    @Test
    void successfulLogin_resetsTheCounter() {
        String hash = new BCryptPasswordEncoder().encode("Correcta123");
        when(personal.findByDni("00000098")).thenReturn(
                new EmployeeAuthInfo(8L, "00000098", "Ana", "Perez", hash, "SUP", true));

        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> auth.login(new LoginRequest("00000098", "mala")));
        }
        assertThat(auth.login(new LoginRequest("00000098", "Correcta123")).accessToken()).isNotBlank();
        assertThatThrownBy(() -> auth.login(new LoginRequest("00000098", "mala"))).hasMessageContaining("401");
    }
}
