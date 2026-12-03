import { AuditStatus } from './audit-kit';

/**
 * Controles del Anexo A de ISO/IEC 27001:2022 aplicables al sistema.
 * `from` = area cuya evaluacion actual define el estado; `fixed` = estado evaluado por el equipo.
 */
export interface IsoControl {
  id: string; name: string; theme: 'Organizacional' | 'Tecnológico';
  practice: string; gap?: string; evidence: number; from?: number; fixed?: Exclude<AuditStatus, null | undefined>;
}

export const ISO_CONTROLS: IsoControl[] = [
  { id: '5.15', name: 'Control de acceso', theme: 'Organizacional', evidence: 1, fixed: 'CONFORME',
    practice: 'Acceso por rol (ADM, SUP, MOV, DRV, SEC) aplicado en el frontend, el gateway y cada servicio.' },
  { id: '5.17', name: 'Información de autenticación', theme: 'Organizacional', evidence: 1, from: 1,
    practice: 'Contraseñas con BCrypt y política de 8+ caracteres con letras y números para cuentas nuevas.',
    gap: 'Las cuentas iniciales conservan contraseñas de fábrica.' },
  { id: '5.18', name: 'Derechos de acceso', theme: 'Organizacional', evidence: 1, fixed: 'OBSERVACION',
    practice: 'El administrador asigna el rol y desactiva cuentas; el refresh relee rol y estado actuales.',
    gap: 'No hay revisión periódica documentada de los accesos.' },
  { id: '5.28', name: 'Recolección de evidencias', theme: 'Organizacional', evidence: 4, fixed: 'OBSERVACION',
    practice: 'Bitácora de accesos y de cambios con fecha, actor e IP en el esquema audit.',
    gap: 'La bitácora está en la misma base que la aplicación; no es inmutable ni se exporta a un sistema externo.' },
  { id: '5.30', name: 'Preparación de las TIC para la continuidad', theme: 'Organizacional', evidence: 9, from: 9,
    practice: 'Circuit breakers (Resilience4j), health checks cada minuto y registro de servicios en Eureka.' },
  { id: '8.2', name: 'Derechos de acceso privilegiado', theme: 'Tecnológico', evidence: 1, fixed: 'CONFORME',
    practice: 'Personal, auditoría y respaldos solo para ADM; los endpoints internos no se exponen por el gateway.' },
  { id: '8.3', name: 'Restricción del acceso a la información', theme: 'Tecnológico', evidence: 2, fixed: 'CONFORME',
    practice: 'El gateway reemplaza los headers de identidad; un rol sin permiso recibe 403 aunque falsifique headers.' },
  { id: '8.4', name: 'Acceso al código fuente', theme: 'Tecnológico', evidence: 5, fixed: 'OBSERVACION',
    practice: 'Código versionado en Git con historial de autores (ver Auditoría de cambios).',
    gap: 'No hay protección de rama ni revisión obligatoria antes de integrar a main.' },
  { id: '8.5', name: 'Autenticación segura', theme: 'Tecnológico', evidence: 1, fixed: 'OBSERVACION',
    practice: 'JWT firmado (HMAC-SHA256), access 1 h / refresh 7 d, bloqueo tras 5 intentos fallidos.',
    gap: 'El logout no revoca los tokens emitidos (siguen válidos hasta expirar).' },
  { id: '8.6', name: 'Gestión de la capacidad', theme: 'Tecnológico', evidence: 8, from: 8,
    practice: 'Tiempos de respuesta medidos por endpoint (p50/p95/máx) y límite de 120 peticiones/min por IP.' },
  { id: '8.8', name: 'Gestión de vulnerabilidades técnicas', theme: 'Tecnológico', evidence: 2, fixed: 'OBSERVACION',
    practice: 'Dependencias en versiones actuales (Spring Boot 4, Angular 19).',
    gap: 'No hay escaneo automático de dependencias (Dependabot, OWASP DC).' },
  { id: '8.9', name: 'Gestión de la configuración', theme: 'Tecnológico', evidence: 5, fixed: 'CONFORME',
    practice: 'Perfiles dev/prod, secretos en variables de entorno de Render y Swagger deshabilitado en producción.' },
  { id: '8.10', name: 'Eliminación de información', theme: 'Tecnológico', evidence: 6, fixed: 'OBSERVACION',
    practice: 'Las bajas son lógicas (is_active) y conservan la trazabilidad.',
    gap: 'No hay política de retención para la bitácora de accesos.' },
  { id: '8.12', name: 'Prevención de fuga de datos', theme: 'Tecnológico', evidence: 2, fixed: 'CONFORME',
    practice: 'Los errores no exponen detalles internos; el hash de contraseña nunca sale de la BD ni del historial.' },
  { id: '8.13', name: 'Respaldo de la información', theme: 'Tecnológico', evidence: 10, from: 10,
    practice: 'Respaldo diario automático y manual con SHA-256, verificación y prueba de restauración.' },
  { id: '8.14', name: 'Redundancia de instalaciones', theme: 'Tecnológico', evidence: 9, fixed: 'OBSERVACION',
    practice: 'Arquitectura de microservicios con descubrimiento dinámico.',
    gap: 'Una sola instancia por servicio y una sola base de datos (plan gratuito de Render).' },
  { id: '8.15', name: 'Registro (logging)', theme: 'Tecnológico', evidence: 4, from: 4,
    practice: 'Cada petición queda registrada en el gateway: usuario, rol, IP, ruta, resultado y duración.' },
  { id: '8.16', name: 'Actividades de monitoreo', theme: 'Tecnológico', evidence: 4, fixed: 'CONFORME',
    practice: '11 reglas detectan fuerza bruta, escalamiento, sondeos, borrados masivos y cambios directos en BD.' },
  { id: '8.20', name: 'Seguridad de redes', theme: 'Tecnológico', evidence: 2, fixed: 'CONFORME',
    practice: 'Punto único de entrada (gateway), CORS restringido, HTTPS en Render y clave interna entre servicios.' },
  { id: '8.24', name: 'Uso de criptografía', theme: 'Tecnológico', evidence: 2, fixed: 'CONFORME',
    practice: 'BCrypt para contraseñas, HMAC-SHA256 para tokens, TLS en tránsito y SHA-256 para los respaldos.' },
  { id: '8.28', name: 'Codificación segura', theme: 'Tecnológico', evidence: 3, from: 3,
    practice: 'Bean Validation en los DTO, consultas parametrizadas (JPA/JDBC) y restricciones únicas en BD.' },
  { id: '8.29', name: 'Pruebas de seguridad', theme: 'Tecnológico', evidence: 2, fixed: 'CONFORME',
    practice: 'Pruebas automatizadas (JUnit) y batería de pruebas de seguridad ejecutable desde el módulo.' },
  { id: '8.32', name: 'Gestión de cambios', theme: 'Tecnológico', evidence: 5, from: 5,
    practice: 'Historial de cambios de datos por triggers, historial Git del código y despliegue manual (autoDeploy off).' },
];

/** Estado de un control: el del punto en vivo (EN_VIVO cuenta como conforme) o el fijo. */
export function isoStatus(c: IsoControl, points: Record<number, AuditStatus>): Exclude<AuditStatus, null | undefined> {
  if (c.fixed) return c.fixed;
  const s = c.from ? points[c.from] : null;
  if (!s || s === 'EN_VIVO') return 'CONFORME';
  return s;
}
