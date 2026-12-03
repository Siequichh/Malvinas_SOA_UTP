import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, callApi, downloadCsv, fmtCell, liveLog } from '../audit-kit';

@Component({
  selector: 'app-aud-logs',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="4" [status]="status()" [headline]="headline()" />
    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    @if (page()?.stats; as s) {
      <div class="aud-kpis">
        <div class="aud-kpi"><label>Eventos 24 h</label><b>{{ s.total_24h }}</b></div>
        <div class="aud-kpi"><label>Errores 4xx 24 h</label><b class="aud-text-warn">{{ s.client_errors_24h }}</b></div>
        <div class="aud-kpi"><label>Errores 5xx 24 h</label><b [class.aud-text-bad]="s.server_errors_24h > 0">{{ s.server_errors_24h }}</b></div>
        <div class="aud-kpi"><label>Actores 24 h</label><b>{{ s.actors_24h }}</b></div>
        <div class="aud-kpi"><label>Registro desde</label><b style="font-size:1rem">{{ s.retentionOldest ? (s.retentionOldest | date:'dd/MM/yy HH:mm') : '—' }}</b></div>
      </div>
    }

    <nav class="aud-tabs">
      <button [class.active]="tab() === 'alerts'" (click)="tab.set('alerts')">Operaciones sospechosas ({{ activeAlerts() }})</button>
      <button [class.active]="tab() === 'log'" (click)="tab.set('log')">Bitácora de accesos</button>
      <button [class.active]="tab() === 'sim'" (click)="tab.set('sim')">Simular ataque</button>
    </nav>

    @if (tab() === 'alerts') {
      <div class="aud-sec">
        <div class="aud-sec__head">
          <h2 class="aud-sec__title">Reglas de detección (últimos 7 días)</h2>
          <p-button label="Reevaluar" icon="pi pi-refresh" size="small" [outlined]="true" (onClick)="loadAlerts()" [loading]="loadingAlerts()" />
        </div>
        @for (a of alerts(); track a.code) {
          <details class="aud-details" [open]="a.count > 0 && a.severity === 'ALTA'">
            <summary>
              <span class="aud-details__code">{{ a.code }}</span>
              <span class="aud-details__title">{{ a.title }}
                <span class="aud-details__sub"><span class="aud-pill" [class.aud-pill--bad]="a.severity === 'ALTA'" [class.aud-pill--warn]="a.severity === 'MEDIA'">{{ a.severity }}</span> {{ a.description }}</span></span>
              <span class="aud-count" [class.is-zero]="a.count === 0" [class.is-hit]="a.count > 0">{{ a.count === 0 ? '✓' : a.count }}</span>
            </summary>
            <div class="aud-details__body">
              @if (a.count > 0) {
                <div class="aud-scroll"><table class="aud-table">
                  <thead><tr>@for (k of keys(a.hits[0]); track k) { <th>{{ k }}</th> }</tr></thead>
                  <tbody>@for (h of a.hits; track $index) {
                    <tr>@for (k of keys(h); track k) { <td class="mono">{{ fmt(h[k]) }}</td> }</tr>
                  }</tbody>
                </table></div>
              } @else { <p class="aud-text-ok aud-mono" style="font-size:.78rem;margin:0">Sin eventos que cumplan la regla.</p> }
            </div>
          </details>
        }
      </div>
    }

    @if (tab() === 'log') {
      <div class="aud-sec">
        <div class="aud-filters">
          <label>Desde <input type="date" [(ngModel)]="f.from"></label>
          <label>Hasta <input type="date" [(ngModel)]="f.to"></label>
          <label>Usuario / DNI <input [(ngModel)]="f.user" placeholder="nombre, id o DNI" style="width:10rem"></label>
          <label>Resultado
            <select [(ngModel)]="f.status">
              <option value="">Todos</option><option value="2xx">2xx éxito</option><option value="4xx">4xx rechazos</option>
              <option value="5xx">5xx errores</option><option value="401">401 sin autenticar</option><option value="403">403 prohibido</option>
              <option value="423">423 bloqueado</option><option value="429">429 límite</option>
            </select></label>
          <label>Método
            <select [(ngModel)]="f.method"><option value="">Todos</option><option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option></select></label>
          <label>Ruta / IP <input [(ngModel)]="f.q" placeholder="/api/…" style="width:9rem"></label>
          <p-button label="Filtrar" icon="pi pi-search" size="small" (onClick)="search(0)" [loading]="loading()" />
          <p-button label="Exportar CSV" icon="pi pi-download" size="small" severity="secondary" [outlined]="true" (onClick)="exportCsv()" />
        </div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Fecha y hora</th><th>Usuario</th><th>Rol</th><th>IP</th><th>Operación</th><th class="num">HTTP</th><th class="num">ms</th></tr></thead>
            <tbody>
              @for (r of page()?.rows ?? []; track r.id) {
                <tr [class.is-bad]="r.status >= 500 || r.status === 423 || r.status === 429" [class.is-warn]="r.status >= 400 && r.status < 500 && r.status !== 423 && r.status !== 429">
                  <td class="mono">{{ r.ts | date:'dd/MM/yy HH:mm:ss' }}</td>
                  <td>{{ r.employee_name ?? (r.login_dni ? 'login DNI ' + r.login_dni : 'anónimo') }}</td>
                  <td class="mono">{{ r.role ?? '—' }}</td>
                  <td class="mono">{{ r.ip }}</td>
                  <td class="mono">{{ r.method }} {{ r.path }}{{ r.query ? '?' + r.query : '' }}</td>
                  <td class="num"><span class="aud-pill" [class.aud-pill--ok]="r.status < 400" [class.aud-pill--warn]="r.status >= 400 && r.status < 500" [class.aud-pill--bad]="r.status >= 500">{{ r.status }}</span></td>
                  <td class="num">{{ r.duration_ms }}</td>
                </tr>
              } @empty { <tr><td colspan="7" class="aud-empty">{{ loading() ? 'Cargando…' : 'Sin eventos para el filtro' }}</td></tr> }
            </tbody>
          </table>
        </div>
        <div class="aud-pager">
          <span>{{ page()?.total ?? 0 }} eventos · página {{ pageNo() + 1 }} de {{ pages() }}</span>
          <span class="aud-actions">
            <p-button icon="pi pi-chevron-left" size="small" [text]="true" [disabled]="pageNo() === 0" (onClick)="search(pageNo() - 1)" ariaLabel="Anterior" />
            <p-button icon="pi pi-chevron-right" size="small" [text]="true" [disabled]="pageNo() + 1 >= pages()" (onClick)="search(pageNo() + 1)" ariaLabel="Siguiente" />
          </span>
        </div>
      </div>
    }

    @if (tab() === 'sim') {
      <div class="aud-sec">
        <div class="aud-sec__head">
          <h2 class="aud-sec__title">Generar actividad sospechosa y detectarla</h2>
          <p-button label="Simular ataque" icon="pi pi-bolt" severity="danger" (onClick)="simulate()" [loading]="running()" />
        </div>
        <p class="aud-sec__note">Se lanzan desde este navegador: fuerza bruta contra un DNI ficticio, uso de tokens falsificados y sondeo de endpoints internos. Luego se reevalúan las reglas y deben aparecer las alertas L1, L3, L5 y L7.</p>
        <aud-console [lines]="log.lines()" title="Simulación de ataque" />
      </div>
    }
  </section>`,
})
export class LogsComponent implements OnInit {
  private audit = inject(AuditService);
  readonly log = liveLog();
  tab = signal<'alerts' | 'log' | 'sim'>('alerts');
  alerts = signal<any[]>([]);
  page = signal<any>(null);
  pageNo = signal(0);
  loading = signal(false);
  loadingAlerts = signal(false);
  running = signal(false);
  error = signal<string | null>(null);
  f = { from: '', to: '', user: '', status: '', method: '', q: '' };
  private readonly size = 50;

  activeAlerts = computed(() => this.alerts().filter(a => a.count > 0).length);
  pages = computed(() => Math.max(1, Math.ceil((this.page()?.total ?? 0) / this.size)));
  status = computed<AuditStatus>(() => {
    if (!this.page()) return null;
    return this.alerts().some(a => a.count > 0 && a.severity === 'ALTA') ? 'OBSERVACION' : 'CONFORME';
  });
  headline = computed(() => {
    const s = this.page()?.stats;
    const high = this.alerts().filter(a => a.count > 0 && a.severity === 'ALTA').length;
    return s ? `Registro activo: ${s.total_24h} eventos en 24 h · ${this.activeAlerts()} reglas con alertas (${high} de severidad alta)` : null;
  });

  ngOnInit() { this.search(0); this.loadAlerts(); }

  loadAlerts() {
    this.loadingAlerts.set(true);
    this.audit.alerts().subscribe({
      next: a => { this.alerts.set(a); this.loadingAlerts.set(false); },
      error: e => { this.error.set(parseApiError(e)); this.loadingAlerts.set(false); },
    });
  }

  search(p: number) {
    this.loading.set(true);
    this.pageNo.set(p);
    this.audit.logs({ ...this.f, page: p, size: this.size }).subscribe({
      next: r => { this.page.set(r); this.loading.set(false); this.error.set(null); },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  keys(o: any) { return o ? Object.keys(o) : []; }
  fmt = fmtCell;

  /** Exporta hasta 200 eventos con los filtros actuales (evidencia para el informe). */
  exportCsv() {
    this.audit.logs({ ...this.f, page: 0, size: 200 }).subscribe(r => downloadCsv('bitacora-accesos', r.rows));
  }

  async simulate() {
    this.running.set(true);
    const L = this.log;
    const dni = '8' + String(Date.now()).slice(-7);
    L.add('head', `Fuerza bruta: 7 contraseñas contra el DNI ficticio ${dni}`);
    for (let i = 1; i <= 7; i++) {
      const r = await callApi('POST', '/api/auth/login', { token: null, body: { dni, password: `clave${i}` } });
      L.add(r.status === 423 ? 'warn' : 'info', `Intento ${i} → HTTP ${r.status}${r.status === 423 ? ' (cuenta bloqueada)' : ''}`);
    }
    L.add('head', 'Tokens falsificados');
    for (let i = 0; i < 3; i++) {
      const r = await callApi('GET', '/api/employees', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIiwicm9sZSI6IkFETSJ9.firma-falsa' });
      L.add('info', `GET /api/employees con token falso → HTTP ${r.status}`);
    }
    L.add('head', 'Sondeo de endpoints internos');
    for (const p of ['/api/employees/auth/00000001', '/api/employees/1/active']) {
      const r = await callApi('GET', p);
      L.add('info', `GET ${p} → HTTP ${r.status}`);
    }
    L.add('head', 'Reevaluando reglas…');
    await new Promise(res => setTimeout(res, 1500)); // la bitacora se escribe de forma asincrona
    this.audit.alerts().subscribe(a => {
      this.alerts.set(a);
      a.filter(x => ['L1', 'L3', 'L5', 'L7'].includes(x.code))
        .forEach(x => L.add(x.count > 0 ? 'ok' : 'fail', `${x.code} ${x.title}: ${x.count > 0 ? 'DETECTADO' : 'no detectado'}`));
      this.running.set(false);
      this.search(0);
    });
  }
}
