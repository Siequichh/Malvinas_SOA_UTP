import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { environment } from '../../../../environments/environment';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, callApi, liveLog, storedToken } from '../audit-kit';

const CONTROLS = [
  ['Punto único de entrada', 'Todo el tráfico entra por el API Gateway; los servicios rechazan peticiones sin X-Internal-Key (comparación en tiempo constante).'],
  ['Autenticación por JWT', 'Tokens firmados con HMAC-SHA256; el gateway valida firma y expiración antes de enrutar.'],
  ['Identidad no falsificable', 'El gateway borra cualquier X-Employee-* que mande el cliente y escribe los del token.'],
  ['Endpoints internos ocultos', '/api/employees/auth/** y /active solo los usa auth-service; desde fuera responden 404.'],
  ['CORS restringido', 'Solo localhost:4200 y *.onrender.com pueden llamar a la API desde un navegador.'],
  ['Límite de peticiones', '120 peticiones por minuto por IP; el exceso recibe 429.'],
  ['Cifrado en tránsito', 'HTTPS en Render (TLS terminado por la plataforma).'],
  ['Superficie mínima', 'Swagger deshabilitado en producción; actuator solo expone health e info.'],
  ['Errores sin detalles internos', 'Las respuestas 500 no incluyen mensajes de excepción ni trazas.'],
  ['Secretos fuera del código', 'JWT_SECRET, INTERNAL_KEY y credenciales de BD se inyectan como variables de entorno.'],
];

const FINDINGS = [
  ['OBSERVACIÓN', 'El logout no revoca los tokens: un access token robado sirve hasta que vence (1 h).'],
  ['OBSERVACIÓN', 'El rate limit identifica la IP por el primer valor de X-Forwarded-For, que el cliente puede alterar.'],
  ['OBSERVACIÓN', 'El frontend guarda los tokens en localStorage/sessionStorage (expuestos ante un XSS).'],
  ['OBSERVACIÓN', 'El perfil dev tiene un secreto JWT por defecto en el repositorio (no se usa en producción).'],
];

function b64url(o: object) {
  return btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

@Component({
  selector: 'app-aud-seguridad',
  standalone: true,
  imports: [CommonModule, ButtonModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="2" [status]="status()" [headline]="headline()" />

    <div class="aud-cols aud-sec">
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Controles implementados</h2></div>
        <ul class="aud-controls aud-card">
          @for (c of controls; track c[0]) {
            <li><i class="pi pi-check-circle aud-text-ok"></i><div><b>{{ c[0] }}</b><span>{{ c[1] }}</span></div></li>
          }
        </ul>
      </div>
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Hallazgos</h2></div>
        <ul class="aud-controls aud-card">
          @for (f of findings; track f[1]) {
            <li><i class="pi pi-exclamation-triangle aud-text-warn"></i><div><b class="aud-text-warn">{{ f[0] }}</b><span>{{ f[1] }}</span></div></li>
          }
        </ul>
      </div>
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Batería de pruebas de intrusión controladas</h2>
        <div class="aud-actions">
          <p-button label="Ejecutar pruebas" icon="pi pi-play" (onClick)="run()" [loading]="running()" />
          <p-button label="Probar límite de peticiones" severity="warn" [outlined]="true" size="small" (onClick)="runRateLimit()" [loading]="running()" />
        </div>
      </div>
      <p class="aud-sec__note">Cada prueba intenta un ataque real contra el gateway desplegado y compara la respuesta con la esperada. La prueba del límite envía 130 peticiones y bloquea tu IP hasta 1 minuto: déjala para el final.</p>
      <aud-console [lines]="log.lines()" title="Pruebas de seguridad · {{ api }}" />
    </div>

    @if (direct().length) {
      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">Acceso directo a microservicios (sin gateway)</h2></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Servicio</th><th>URL interna</th><th class="num">HTTP</th><th>Resultado</th></tr></thead>
            <tbody>
              @for (d of direct(); track d.service) {
                <tr [class.is-bad]="d.ok === false">
                  <td class="mono">{{ d.service }}</td><td class="mono">{{ d.url ?? d.detail }}</td>
                  <td class="num">{{ d.status ?? '—' }}</td>
                  <td>@if (d.ok) { <span class="aud-pill aud-pill--ok">Rechazado</span> } @else if (d.ok === false) { <span class="aud-pill aud-pill--bad">Expuesto</span> } @else { <span class="aud-pill">{{ d.detail }}</span> }</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    }
  </section>`,
})
export class SeguridadComponent {
  private audit = inject(AuditService);
  readonly controls = CONTROLS;
  readonly findings = FINDINGS;
  readonly api = environment.apiUrl;
  readonly log = liveLog();
  running = signal(false);
  direct = signal<any[]>([]);

  status = computed<AuditStatus>(() => this.log.lines().some(l => l.level === 'fail') ? 'NO_CONFORME' : 'OBSERVACION');
  headline = computed(() => {
    const l = this.log.lines();
    const ok = l.filter(x => x.level === 'ok').length, ko = l.filter(x => x.level === 'fail').length;
    return ok + ko ? `${ok} de ${ok + ko} ataques bloqueados · 4 observaciones de diseño` : 'Controles activos · 4 observaciones de diseño';
  });

  async run() {
    this.running.set(true);
    this.log.clear();
    const token = storedToken() ?? '';
    const L = this.log;

    L.add('head', 'Autenticación');
    L.expect('Petición sin token', await callApi('GET', '/api/vehicles', { token: null }), [401]);
    const tampered = token.slice(0, -3) + (token.endsWith('AAA') ? 'BBB' : 'AAA');
    L.expect('Token con la firma alterada', await callApi('GET', '/api/vehicles', { token: tampered }), [401]);
    const none = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: '1', role: 'ADM', name: 'Atacante', exp: 9999999999 })}.`;
    L.expect('Token falsificado con alg "none" y rol ADM', await callApi('GET', '/api/employees', { token: none }), [401]);
    const refresh = storedToken('refresh_token');
    if (refresh) L.expect('Refresh token usado como access token', await callApi('GET', '/api/vehicles', { token: refresh }), [401]);
    L.expect('Login con credenciales inválidas', await callApi('POST', '/api/auth/login', { token: null, body: { dni: '9' + String(Date.now()).slice(-7), password: 'x' } }), [401]);

    L.add('head', 'Superficie expuesta');
    L.expect('Endpoint interno /api/employees/auth/{dni} (devuelve el hash)', await callApi('GET', '/api/employees/auth/00000001'), [404]);
    L.expect('Endpoint interno /api/employees/{id}/active', await callApi('GET', '/api/employees/1/active'), [404]);

    L.add('head', 'Inyección');
    L.expect(`Inyección SQL en la ruta: /api/vehicles/' OR '1'='1`, await callApi('GET', `/api/vehicles/${encodeURIComponent("' OR '1'='1")}`), [404, 400]);
    L.expect('Inyección SQL en el login', await callApi('POST', '/api/auth/login', { token: null, body: { dni: "' OR 1=1--", password: "' OR '1'='1" } }), [400]);
    L.expect('Script en un campo (XSS) con DNI inválido', await callApi('POST', '/api/employees', { body: { dni: '<script>', firstName: '<img src=x onerror=alert(1)>', lastName: 'x', roleId: 1 } }), [400]);

    L.add('head', 'Transporte');
    if (this.api.startsWith('https://')) L.add('ok', `HTTPS activo en ${this.api}`);
    else L.add('warn', `Entorno local sin HTTPS (${this.api}); en Render la API usa HTTPS`);

    L.add('head', 'Acceso directo a cada microservicio, sin X-Internal-Key y con rol ADM falsificado');
    try {
      const rows = await firstValueFrom(this.audit.directAccess());
      this.direct.set(rows);
      rows.forEach(r => {
        if (r.ok === null) L.add('warn', `${r.service}: ${r.detail}`);
        else L.add(r.ok ? 'ok' : 'fail', `${r.service} directo → HTTP ${r.status} (esperado 401)`);
      });
    } catch {
      L.add('warn', 'No se pudo ejecutar la prueba de acceso directo (reportes-service)');
    }
    this.running.set(false);
  }

  async runRateLimit() {
    this.running.set(true);
    this.log.add('head', 'Límite de peticiones: 130 peticiones en ráfaga a /api/vehicle-types');
    const results = await Promise.all(Array.from({ length: 130 }, () => callApi('GET', '/api/vehicle-types')));
    const blocked = results.filter(r => r.status === 429).length;
    this.log.add(blocked > 0 ? 'ok' : 'fail', `${blocked} de 130 peticiones rechazadas con 429 (límite 120/min por IP)`);
    this.log.add('info', 'Tu IP queda limitada hasta que termine la ventana de 1 minuto.');
    this.running.set(false);
  }
}
