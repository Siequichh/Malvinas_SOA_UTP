import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, callApi, downloadCsv, liveLog } from '../audit-kit';

/** Matriz de permisos: lo que aplica el frontend (rutas) y el backend (SecurityConfig de cada servicio). */
const MATRIX: { module: string; backend: string; roles: string[] }[] = [
  { module: 'Dashboard', backend: 'GET /api/reports/dashboard → ADM, SUP', roles: ['ADM', 'SUP'] },
  { module: 'Vehículos', backend: 'Escritura /api/vehicles → ADM, SUP', roles: ['ADM', 'SUP'] },
  { module: 'Cargas', backend: 'Escritura /api/loads → ADM, SUP, MOV', roles: ['ADM', 'SUP', 'MOV'] },
  { module: 'Personal', backend: 'Escritura /api/employees → ADM', roles: ['ADM'] },
  { module: 'Rutas y despachos', backend: '/api/dispatches → ADM, SUP, DRV, SEC', roles: ['ADM', 'SUP', 'DRV', 'SEC'] },
  { module: 'Reportes y KPIs', backend: '/api/reports, /api/kpis → ADM, SUP', roles: ['ADM', 'SUP'] },
  { module: 'Auditoría', backend: '/api/audit/** → ADM', roles: ['ADM'] },
];

@Component({
  selector: 'app-aud-accesos',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="1" [status]="status()" [headline]="headline()" />

    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    @if (data(); as d) {
      <div class="aud-kpis">
        <div class="aud-kpi"><label>Cuentas</label><b>{{ d.stats.total }}</b></div>
        <div class="aud-kpi"><label>Contraseña débil</label><b [class.aud-text-bad]="d.stats.weak > 0">{{ d.stats.weak }}</b></div>
        <div class="aud-kpi"><label>Sin BCrypt</label><b [class.aud-text-bad]="d.stats.notBcrypt > 0">{{ d.stats.notBcrypt }}</b></div>
        <div class="aud-kpi"><label>Bloqueadas ahora</label><b [class.aud-text-warn]="d.stats.locked > 0">{{ d.stats.locked }}</b></div>
        <div class="aud-kpi"><label>Inactivas con acceso</label><b [class.aud-text-bad]="d.stats.inactiveWithRecentLogin > 0">{{ d.stats.inactiveWithRecentLogin }}</b></div>
      </div>
    }

    <div class="aud-cols aud-sec">
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Política de acceso</h2></div>
        <dl class="aud-ledger aud-card">
          <dt>Almacenamiento</dt><dd>BCrypt (costo 10) — el hash nunca sale de personal-service</dd>
          <dt>Política</dt><dd>8 a 72 caracteres, con letras y números, sin espacios (validada en la API)</dd>
          <dt>Bloqueo</dt><dd>5 intentos fallidos seguidos → cuenta bloqueada 15 min (HTTP 423)</dd>
          <dt>Sesión</dt><dd>JWT HMAC-SHA256: access 1 h, refresh 7 d (el refresh relee rol y estado)</dd>
          <dt>Límite</dt><dd>120 peticiones por minuto por IP en el gateway (HTTP 429)</dd>
          <dt>Cuentas</dt><dd>Solo ADM crea, edita o desactiva empleados; la baja es lógica</dd>
        </dl>
      </div>
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Cuentas por rol</h2></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Rol</th><th>Nombre</th><th class="num">Total</th><th class="num">Activas</th></tr></thead>
            <tbody>
              @for (r of data()?.roles ?? []; track r.code) {
                <tr><td class="mono">{{ r.code }}</td><td>{{ r.name }}</td><td class="num">{{ r.total }}</td><td class="num">{{ r.active }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head"><h2 class="aud-sec__title">Matriz de permisos (rol × módulo)</h2></div>
      <p class="aud-sec__note">Se aplica en tres capas: el menú y las rutas del frontend, el gateway (JWT) y el SecurityConfig de cada microservicio. Si alguien salta el frontend, el backend igual responde 403.</p>
      <div class="aud-scroll">
        <table class="aud-table">
          <thead><tr><th>Módulo</th>@for (r of roles; track r) { <th class="num">{{ r }}</th> }<th>Regla en el backend</th></tr></thead>
          <tbody>
            @for (m of matrix; track m.module) {
              <tr>
                <td><b>{{ m.module }}</b></td>
                @for (r of roles; track r) {
                  <td class="num">@if (m.roles.includes(r)) { <span class="aud-check">✓</span> } @else { <span class="aud-cross">✗</span> }</td>
                }
                <td class="mono">{{ m.backend }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Auditoría de contraseñas</h2>
        <div class="aud-actions">
          <label class="aud-check-label"><input type="checkbox" [ngModel]="onlyWeak()" (ngModelChange)="onlyWeak.set($event)"> Solo débiles</label>
          <p-button label="Exportar CSV" icon="pi pi-download" size="small" severity="secondary" [outlined]="true" (onClick)="exportCsv()" />
          <p-button label="Volver a analizar" icon="pi pi-refresh" size="small" severity="secondary" [outlined]="true" (onClick)="load()" [loading]="loading()" />
        </div>
      </div>
      <p class="aud-sec__note">Cada hash se compara con contraseñas previsibles (de fábrica, igual al DNI, comunes). El sistema nunca muestra la contraseña, solo el motivo.</p>
      <div class="aud-scroll">
        <table class="aud-table">
          <thead><tr><th>DNI</th><th>Empleado</th><th>Rol</th><th>Estado</th><th>Algoritmo</th><th>Hallazgo</th><th>Último acceso</th><th class="num">Fallos 24 h</th></tr></thead>
          <tbody>
            @for (u of users(); track u.id) {
              <tr [class.is-bad]="u.weakReason" [class.is-warn]="u.locked">
                <td class="mono">{{ u.dni }}</td>
                <td>{{ u.name }}</td>
                <td class="mono">{{ u.role }}</td>
                <td>@if (u.active) { <span class="aud-pill aud-pill--ok">Activa</span> } @else { <span class="aud-pill">Inactiva</span> }
                    @if (u.locked) { <span class="aud-pill aud-pill--warn">Bloqueada</span> }</td>
                <td class="mono">{{ u.algorithm }}{{ u.cost ? ' · ' + u.cost : '' }}</td>
                <td>@if (u.weakReason) { <span class="aud-text-bad">{{ u.weakReason }}</span> } @else { <span class="aud-text-ok">Sin hallazgos</span> }</td>
                <td class="mono">{{ u.last_login ? (u.last_login | date:'dd/MM/yy HH:mm') : '—' }}</td>
                <td class="num" [class.aud-text-bad]="u.fails_24h >= 3">{{ u.fails_24h }}</td>
              </tr>
            } @empty {
              <tr><td colspan="8" class="aud-empty">{{ loading() ? 'Analizando hashes BCrypt…' : 'Sin datos' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Pruebas de control de acceso</h2>
      </div>
      <div class="aud-cols">
        <div class="aud-card">
          <div class="aud-filters">
            <label>DNI a bloquear <input [(ngModel)]="lockDni" maxlength="8" style="width:7rem"></label>
            <p-button label="Probar bloqueo" icon="pi pi-lock" size="small" (onClick)="runLockout()" [loading]="running()" />
          </div>
          <div class="aud-filters">
            <label>DNI conductor <input [(ngModel)]="drvDni" maxlength="8" style="width:7rem"></label>
            <label>Contraseña <input [(ngModel)]="drvPass" type="password" style="width:7rem"></label>
            <p-button label="Probar permisos" icon="pi pi-users" size="small" (onClick)="runRoles()" [loading]="running()" />
          </div>
          <p-button label="Probar política de contraseñas" icon="pi pi-key" size="small" severity="secondary" [outlined]="true" (onClick)="runPolicy()" [loading]="running()" />
          <p class="aud-sec__note" style="margin:.8rem 0 0">El bloqueo deja la cuenta inutilizable 15 minutos: usa una cuenta de prueba. Todos los intentos quedan en la Bitácora.</p>
        </div>
        <aud-console [lines]="log.lines()" />
      </div>
    </div>
  </section>`,
})
export class AccesosComponent implements OnInit {
  private audit = inject(AuditService);
  readonly roles = ['ADM', 'SUP', 'MOV', 'DRV', 'SEC'];
  readonly matrix = MATRIX;
  readonly log = liveLog();

  data = signal<any>(null);
  loading = signal(false);
  running = signal(false);
  error = signal<string | null>(null);
  onlyWeak = signal(false);
  lockDni = '00000025';
  drvDni = '00000060';
  drvPass = 'drv12345';

  users = computed(() => (this.data()?.users ?? []).filter((u: any) => !this.onlyWeak() || u.weakReason));
  status = computed<AuditStatus>(() => {
    const s = this.data()?.stats;
    if (!s) return null;
    return s.weak + s.notBcrypt > 0 ? 'NO_CONFORME' : 'CONFORME';
  });
  headline = computed(() => {
    const s = this.data()?.stats;
    return s ? `${s.weak} de ${s.total} cuentas con contraseña débil o de fábrica · ${s.notBcrypt} sin BCrypt` : null;
  });

  ngOnInit() { this.load(); }

  exportCsv() {
    downloadCsv('auditoria-contrasenas', this.users().map((u: any) => ({
      dni: u.dni, empleado: u.name, rol: u.role, activa: u.active ? 'Sí' : 'No', algoritmo: u.algorithm, costo: u.cost,
      hallazgo: u.weakReason ?? 'Sin hallazgos', ultimo_acceso: u.last_login, fallos_24h: u.fails_24h, bloqueada: u.locked ? 'Sí' : 'No',
    })));
  }

  load() {
    this.loading.set(true);
    this.audit.access().subscribe({
      next: d => { this.data.set(d); this.loading.set(false); this.error.set(null); },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  async runLockout() {
    this.running.set(true);
    this.log.add('head', `Bloqueo de cuenta: 6 intentos con contraseña incorrecta al DNI ${this.lockDni}`);
    for (let i = 1; i <= 5; i++) {
      const r = await callApi('POST', '/api/auth/login', { token: null, body: { dni: this.lockDni, password: `incorrecta-${i}` } });
      if (r.status === 423) {
        // Sigue bloqueada por una prueba anterior (15 min): el control funciona, no es un fallo
        this.log.expect('La cuenta sigue bloqueada por una prueba anterior', r, [423]);
        this.log.add('info', r.body?.message ?? '');
        this.running.set(false);
        this.load();
        return;
      }
      this.log.expect(`Intento ${i}`, r, [401]);
    }
    const r = await callApi('POST', '/api/auth/login', { token: null, body: { dni: this.lockDni, password: 'incorrecta-6' } });
    if (this.log.expect('Intento 6 (cuenta ya bloqueada)', r, [423])) this.log.add('info', r.body?.message ?? '');
    this.running.set(false);
    this.load();
  }

  async runRoles() {
    this.running.set(true);
    this.log.add('head', `Permisos por rol: inicio de sesión como conductor (${this.drvDni})`);
    const login = await callApi('POST', '/api/auth/login', { token: null, body: { dni: this.drvDni, password: this.drvPass } });
    if (!this.log.expect('Login DRV', login, [200])) { this.running.set(false); return; }
    const t = login.body.accessToken;
    this.log.add('info', `Rol en el token: ${login.body.employee?.role}`);
    this.log.expect('DRV consulta sus despachos (permitido)', await callApi('GET', '/api/dispatches', { token: t }), [200]);
    this.log.expect('DRV lista empleados (no permitido)', await callApi('GET', '/api/employees', { token: t }), [403]);
    this.log.expect('DRV crea un vehículo (no permitido)', await callApi('POST', '/api/vehicles', { token: t, body: { licensePlate: 'DRV-001' } }), [403]);
    this.log.expect('DRV abre la auditoría (no permitido)', await callApi('GET', '/api/audit/summary', { token: t }), [403]);
    this.log.expect('DRV falsifica X-Employee-Role: ADM', await callApi('GET', '/api/employees', { token: t, headers: { 'X-Employee-Role': 'ADM' } }), [403]);
    this.running.set(false);
  }

  async runPolicy() {
    this.running.set(true);
    this.log.add('head', 'Política de contraseñas al crear un empleado (la API debe rechazar)');
    const roles = await callApi('GET', '/api/roles');
    const roleId = (roles.body ?? []).find((r: any) => r.code === 'MOV')?.id ?? 1;
    const base = { dni: '9' + String(Date.now()).slice(-7), firstName: 'Prueba', lastName: 'Politica', roleId };
    for (const [pwd, why] of [['123', 'muy corta'], ['abcdefgh', 'sin números'], ['12345678', 'sin letras'], ['clave con espacio1', 'con espacios']]) {
      const r = await callApi('POST', '/api/employees', { body: { ...base, password: pwd } });
      this.log.expect(`Contraseña ${why}`, r, [400]);
    }
    this.running.set(false);
  }
}
