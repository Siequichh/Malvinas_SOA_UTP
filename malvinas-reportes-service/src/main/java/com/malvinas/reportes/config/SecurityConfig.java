package com.malvinas.reportes.config;

import com.malvinas.reportes.infrastructure.security.RequestHeaderAuthFilter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
public class SecurityConfig {
    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http, RequestHeaderAuthFilter headerAuth) throws Exception {
        http.csrf(AbstractHttpConfigurer::disable)
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .requestMatchers("/actuator/health", "/actuator/info",
                        "/swagger-ui/**", "/swagger-ui.html", "/v3/api-docs/**").permitAll()
                // Modulo de auditoria: solo administradores
                .requestMatchers("/api/audit/**").hasRole("ADM")
                // Reportes y KPIs: administradores y supervisores (igual que el menu del frontend)
                .requestMatchers("/api/reports/**", "/api/kpis/**").hasAnyRole("ADM", "SUP")
                .anyRequest().authenticated())
            .addFilterBefore(headerAuth, UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }
}
