import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, callApi, fmtCell, liveLog } from '../audit-kit';

const CATEGORIES = [
  { key: 'DUPLICADOS', title: 'Registros duplicados' },
  { key: 'INCONSISTENCIAS', title: 'Inconsistencias entre bases (staff · vehicles · loads · routes)' },
  { key: 'SIN VALIDAR', title: 'Datos sin validar' },
];

@Component({
  selector: 'app-aud-base-datos',
  standalone: true,
  imports: [CommonModule, ButtonModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="3" [status]="status()" [headline]="headline()" />

    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }
    @if (data()?.simulationActive) {
      <div class="aud-banner aud-banner--bad"><i class="pi pi-flag"></i>
        Hay datos corruptos de simulación cargados directamente en la BD (marcados SIMULACION-AUDITORIA). Usa “Limpiar simulación” al terminar.</div>
    }

    @if (data(); as d) {
      <div class="aud-kpis">
        <div class="aud-kpi"><label>Empleados</label><b>{{ d.counts.employees }}</b></div>
        <div class="aud-kpi"><label>Vehículos</label><b>{{ d.counts.vehicles }}</b></div>
        <div class="aud-kpi"><label>Cargas</label><b>{{ d.counts.loads }}</b></div>
        <div class="aud-kpi"><label>Despachos</label><b>{{ d.counts.dispatches }}</b></div>
        <div class="aud-kpi"><label>Controles con hallazgos</label><b [class.aud-text-bad]="hits() > 0" [class.aud-text-ok]="hits() === 0">{{ hits() }}<small>/ {{ d.checks.length }}</small></b></div>
      </div>
    }

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Controles sobre la base de datos</h2>
        <div class="aud-actions">
          <p-button label="Volver a revisar" icon="pi pi-refresh" size="small" [outlined]="true" (onClick)="load()" [loading]="loading()" />
          <p-button label="Simular datos corruptos" icon="pi pi-bolt" size="small" severity="danger" (onClick)="simulate()" [loading]="busy()" />
          <p-button label="Limpiar simulación" icon="pi pi-eraser" size="small" severity="secondary" (onClick)="clear()" [loading]="busy()" [disabled]="!data()?.simulationActive" />
        </div>
      </div>
      <p class="aud-sec__note">Cada control es una consulta SQL de solo lectura sobre los 4 esquemas. “Simular” inserta filas inválidas directamente en PostgreSQL, sin pasar por la API, para mostrar que la auditoría las detecta.</p>

      @for (cat of categories; track cat.key) {
        <h4 class="aud-group-title">{{ cat.title }}</h4>
        @for (c of byCategory(cat.key); track c.code) {
          <details class="aud-details">
            <summary>
              <span class="aud-details__code">{{ c.code }}</span>
              <span class="aud-details__title">{{ c.title }}<span class="aud-details__sub">Criterio: {{ c.criterion }} · Severidad {{ c.severity }}</span></span>
              <span class="aud-count" [class.is-zero]="c.count === 0" [class.is-hit]="c.count > 0">{{ c.count === 0 ? '✓' : c.count }}</span>
            </summary>
            <div class="aud-details__body">
              @if (c.count > 0) {
                <div class="aud-scroll">
                  <table class="aud-table">
                    <thead><tr>@for (k of keys(c.sample[0]); track k) { <th>{{ k }}</th> }</tr></thead>
                    <tbody>
                      @for (row of c.sample; track $index) {
                        <tr class="is-bad">@for (k of keys(row); track k) { <td class="mono">{{ fmt(row[k]) }}</td> }</tr>
                      }
                    </tbody>
                  </table>
                </div>
              } @else if (c.count === 0) {
                <p class="aud-text-ok aud-mono" style="font-size:.78rem;margin:0">Sin hallazgos: ningún registro incumple el criterio.</p>
              } @else {
                <p class="aud-text-bad aud-mono" style="font-size:.78rem;margin:0">{{ c.error }}</p>
              }
              <details class="aud-sql-toggle"><summary><i class="pi pi-code"></i> Ver consulta SQL</summary><pre class="aud-sql">{{ c.sql }}</pre></details>
            </div>
          </details>
        }
      }
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Validación en la entrada (la API rechaza datos inválidos)</h2>
        <p-button label="Ejecutar" icon="pi pi-play" (onClick)="runValidation()" [loading]="busy()" />
      </div>
      <p class="aud-sec__note">Ninguna de estas peticiones debe guardar datos: se esperan respuestas 400 (validación) o 409 (duplicado).</p>
      <aud-console [lines]="log.lines()" />
    </div>
  </section>`,
})
export class BaseDatosComponent implements OnInit {
  private audit = inject(AuditService);
  readonly categories = CATEGORIES;
  readonly log = liveLog();
  data = signal<any>(null);
  loading = signal(false);
  busy = signal(false);
  error = signal<string | null>(null);

  hits = computed(() => (this.data()?.checks ?? []).filter((c: any) => c.count > 0).length);
  status = computed<AuditStatus>(() => {
    const checks = this.data()?.checks;
    if (!checks) return null;
    const hit = checks.filter((c: any) => c.count > 0);
    if (hit.some((c: any) => c.category !== 'SIN VALIDAR')) return 'NO_CONFORME';
    return hit.length ? 'OBSERVACION' : 'CONFORME';
  });
  headline = computed(() => {
    const checks = this.data()?.checks;
    if (!checks) return null;
    const n = (cat: string) => checks.filter((c: any) => c.category === cat && c.count > 0).length;
    return `Duplicados: ${n('DUPLICADOS')} · Inconsistencias: ${n('INCONSISTENCIAS')} · Sin validar: ${n('SIN VALIDAR')} (controles con hallazgos)`;
  });

  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.audit.database().subscribe({
      next: d => { this.data.set(d); this.loading.set(false); this.error.set(null); },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  byCategory(cat: string) { return (this.data()?.checks ?? []).filter((c: any) => c.category === cat); }
  keys(o: any) { return o ? Object.keys(o) : []; }
  fmt = fmtCell;

  simulate() {
    this.busy.set(true);
    this.audit.simulate().subscribe({
      next: r => {
        this.log.add('head', 'Simulación: filas inválidas insertadas directo en PostgreSQL');
        r.inserted.forEach((t: string) => this.log.add('warn', t));
        this.busy.set(false); this.load();
      },
      error: e => { this.log.add('fail', parseApiError(e)); this.busy.set(false); },
    });
  }

  clear() {
    this.busy.set(true);
    this.audit.clearSimulation().subscribe({
      next: r => { this.log.add('info', `Simulación eliminada (${r.deleted} filas)`); this.busy.set(false); this.load(); },
      error: e => { this.log.add('fail', parseApiError(e)); this.busy.set(false); },
    });
  }

  async runValidation() {
    this.busy.set(true);
    const L = this.log;
    L.add('head', 'Validación en la entrada de la API');
    const roles = await callApi('GET', '/api/roles');
    const mov = (roles.body ?? []).find((r: any) => r.code === 'MOV')?.id ?? 1;
    const ok = { firstName: 'Prueba', lastName: 'Validacion', roleId: mov, password: 'Valida123' };
    L.expect('Empleado con DNI de 7 dígitos', await callApi('POST', '/api/employees', { body: { ...ok, dni: '1234567' } }), [400]);
    L.expect('Empleado con DNI con letras', await callApi('POST', '/api/employees', { body: { ...ok, dni: '1234567A' } }), [400]);
    L.expect('Empleado con correo inválido', await callApi('POST', '/api/employees', { body: { ...ok, dni: '9' + String(Date.now()).slice(-7), email: 'no-es-correo' } }), [400]);
    L.expect('Empleado sin nombre', await callApi('POST', '/api/employees', { body: { ...ok, dni: '9' + String(Date.now()).slice(-7), firstName: '' } }), [400]);
    L.expect('Empleado con DNI duplicado (00000001)', await callApi('POST', '/api/employees', { body: { ...ok, dni: '00000001' } }), [400, 409]);
    L.expect('Punto de entrega sin nombre', await callApi('POST', '/api/delivery-points', { body: { name: '' } }), [400]);
    L.expect('Punto de entrega con teléfono "abc-xyz"', await callApi('POST', '/api/delivery-points', { body: { name: 'Prueba', phone: 'abc-xyz' } }), [400]);
    L.expect('Carga sin placa ni movilizador', await callApi('POST', '/api/loads', { body: { remarks: 'x' } }), [400]);
    L.expect('Carga con una placa que no existe (ZZZ-999)', await callApi('POST', '/api/loads', { body: { vehiclePlate: 'ZZZ-999', mobilizerId: 21, details: [] } }), [400, 404, 409, 422]);
    L.expect('JSON mal formado', await callApi('POST', '/api/delivery-points', { body: undefined, headers: { 'Content-Type': 'application/json' } }), [400]);
    this.busy.set(false);
  }
}
