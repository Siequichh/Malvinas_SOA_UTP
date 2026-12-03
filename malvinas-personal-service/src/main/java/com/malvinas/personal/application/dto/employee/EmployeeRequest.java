package com.malvinas.personal.application.dto.employee;

import jakarta.validation.constraints.*;
import java.time.LocalDate;

public record EmployeeRequest(
    @NotBlank(message = "DNI es requerido")
    @Pattern(regexp = "\\d{8}", message = "DNI debe tener 8 digitos numericos")
    String dni,

    @NotBlank(message = "Nombre es requerido")
    @Size(max = 100)
    String firstName,

    @NotBlank(message = "Apellido es requerido")
    @Size(max = 100)
    String lastName,

    @Size(max = 15)
    String phone,

    @Email(message = "Email invalido")
    @Size(max = 150)
    String email,

    // Politica: minimo 8 caracteres con letras y numeros. Vacio = no cambiar (en edicion).
    @Pattern(regexp = "^$|^(?=.*[A-Za-z])(?=.*\\d)\\S{8,72}$",
             message = "La contrasena debe tener entre 8 y 72 caracteres, con letras y numeros, sin espacios")
    String password,

    @NotNull(message = "Rol es requerido")
    Integer roleId,

    LocalDate hireDate,
    String licenseNumber,
    String licenseCategory
) {}
