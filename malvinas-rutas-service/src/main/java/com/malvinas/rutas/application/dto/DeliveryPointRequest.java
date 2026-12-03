package com.malvinas.rutas.application.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

public record DeliveryPointRequest(
    @NotBlank(message = "Nombre es requerido") @Size(max = 100) String name,
    @Size(max = 200) String address,
    @Size(max = 100) String district,
    @Size(max = 200) String reference,
    @Size(max = 100) String contact,
    @Pattern(regexp = "^$|^\\+?[0-9 ]{6,15}$", message = "Telefono invalido (6 a 15 digitos)") String phone
) {}
