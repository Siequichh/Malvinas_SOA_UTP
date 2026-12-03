import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { ChartModule } from 'primeng/chart';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, LiveResult, callApi, liveLog } from '../audit-kit';

const SLOW_MS = 1000;

/** Diagnostico de por que un endpoint es lento, segun la arquitectura del sistema. */
function diagnose(endpoint: string): string {
  if (endpoint.startsWith('/api/reports') || endpoint.startsWith('/api/kpis'))
    return 'Agrega datos de vehiculos, cargas y rutas en serie (3 llamadas HTTP por petición).';
  if (endpoint.startsWith('/api/auth/login'))
    return 'BCrypt es lento a propósito y además consulta a personal-service.';
  if (endpoint.startsWith('/api/dispatches') || endpoint.startsWith('/api/loads'))
    return 'Valida contra otros servicios (vehículos/personal) antes de responder.';
  return 'Revisar la consulta y el arranque en frío del servicio (Render free).';
}

const LOAD_TARGETS = [
  '/api/vehicles', '/api/vehicle-types', '/api/loads', '/api/dispatches',
  '/api/employees', '/api/delivery-points', '/api/kpis', '/api/reports/dashboard',
];

@Component({
  selector: 'app-aud-rendimiento',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule, ChartModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="8" [status]="status()" [headline]="headline()" />
    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    <div class="aud-sec__head">
      <div class="aud-filters" style="margin:0">
        <label>Ventana
          <select [ngModel]="hours()" (ngModelChange)="hours.set(+$event); load()">
            <option [value]="1">Última hora</option><option [value]="6">6 horas</option>
            <option [value]="24">24 horas</option><option [value]="168">7 días</option>
          </select></label>
      </div>
      <p-button label="Actualizar" icon="pi pi-refresh" size="small" [outlined]="true" (onClick)="load()" [loading]="loading()" />
    </div>

    @if (data(); as d) {
      <div class="aud-kpis" style="margin-top:.8rem">
        <div class="aud-kpi"><label>Peticiones</label><b>{{ d.overall.requests }}</b></div>
        <div class="aud-kpi"><label>Promedio</label><b>{{ d.overall.avg_ms ?? '—' }}</b><small>ms</small></div>
        <div class="aud-kpi"><label>Percentil 95</label><b [class.aud-text-bad]="d.overall.p95_ms > slow">{{ d.overall.p95_ms ?? '—' }}</b><small>ms</small></div>
        <div class="aud-kpi"><label>Máximo</label><b>{{ d.overall.max_ms ?? '—' }}</b><small>ms</small></div>
        <div class="aud-kpi"><label>Errores 5xx</label><b [class.aud-text-bad]="d.overall.error_pct > 1">{{ d.overall.error_pct }}</b><small>%</small></div>
      </div>

      <div class="aud-cols aud-sec">
        <div class="aud-card">
          <div class="aud-sec__head"><h3 class="aud-sec__title">Tráfico y latencia (bloques de 5 min)</h3></div>
          <p-chart type="line" [data]="timelineChart()" [options]="lineOpts" height="240px" />
        </div>
        <div class="aud-card">
          <div class="aud-sec__head"><h3 class="aud-sec__title">Base de datos</h3></div>
          <dl class="aud-ledger">
            <dt>Tamaño</dt><dd class="aud-mono">{{ d.db.size }}</dd>
            <dt>Conexiones</dt><dd class="aud-mono">{{ d.db.connections }} / {{ d.db.max_connections }}</dd>
            <dt>Aciertos de caché</dt><dd class="aud-mono" [class.aud-text-bad]="d.db.cache_hit_pct < 95">{{ d.db.cache_hit_pct }} %</dd>
          </dl>
          <div class="aud-sec__head" style="margin-top:1.25rem"><h3 class="aud-sec__title">Peticiones más lentas</h3></div>
          <table class="aud-table">
            <tbody>@for (s of d.slowest.slice(0, 6); track $index) {
              <tr><td class="mono">{{ s.method }} {{ s.path }}</td><td class="num" [class.aud-text-bad]="s.duration_ms > slow">{{ s.duration_ms }} ms</td></tr>
            }</tbody>
          </table>
        </div>
      </div>

      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">Tiempos por endpoint y cuellos de botella</h2></div>
        <p class="aud-sec__note">Medido en el gateway para cada petición real de la operación (no incluye las consultas de este módulo). Se marca como cuello de botella todo endpoint con p95 mayor a {{ slow }} ms.</p>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Endpoint</th><th class="num">Peticiones</th><th class="num">Prom.</th><th class="num">p50</th><th class="num">p95</th><th class="num">Máx.</th><th style="min-width:110px">p95</th><th>Diagnóstico</th></tr></thead>
            <tbody>
              @for (e of d.endpoints; track e.method + e.endpoint) {
                <tr [class.is-bad]="e.p95_ms > slow">
                  <td class="mono">{{ e.method }} {{ e.endpoint }}</td>
                  <td class="num">{{ e.requests }}</td><td class="num">{{ e.avg_ms }}</td><td class="num">{{ e.p50_ms }}</td>
                  <td class="num">{{ e.p95_ms }}</td><td class="num">{{ e.max_ms }}</td>
                  <td><div class="aud-bar" [class.is-bad]="e.p95_ms > slow" [class.is-ok]="e.p95_ms <= slow"><i [style.width.%]="barPct(e.p95_ms)"></i></div></td>
                  <td>@if (e.p95_ms > slow) { <span class="aud-text-bad">{{ diagnose(e.endpoint) }}</span> } @else { <span class="aud-text-muted">—</span> }</td>
                </tr>
              } @empty { <tr><td colspan="8" class="aud-empty">Sin tráfico en la ventana elegida</td></tr> }
            </tbody>
          </table>
        </div>
      </div>

      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">Uso de tablas (pg_stat_user_tables)</h2></div>
        <p class="aud-sec__note">Muchas lecturas secuenciales sobre tablas grandes indican que falta un índice.</p>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Tabla</th><th class="num">Filas</th><th class="num">Lect. secuenciales</th><th class="num">Lect. por índice</th><th class="num">Altas</th><th class="num">Modif.</th><th class="num">Tamaño</th></tr></thead>
            <tbody>@for (t of d.tables; track t.table_name) {
              <tr [class.is-warn]="t.rows > 1000 && t.seq_scan > t.idx_scan">
                <td class="mono">{{ t.table_name }}</td><td class="num">{{ t.rows }}</td><td class="num">{{ t.seq_scan }}</td><td class="num">{{ t.idx_scan }}</td>
                <td class="num">{{ t.inserts }}</td><td class="num">{{ t.updates }}</td><td class="num">{{ t.size }}</td>
              </tr>
            }</tbody>
          </table>
        </div>
      </div>
    }

    <div class="aud-sec">
      <div class="aud-sec__head"><h2 class="aud-sec__title">Prueba de carga</h2></div>
      <div class="aud-cols">
        <div class="aud-card">
          <div class="aud-filters">
            <label>Endpoint <select [(ngModel)]="target">@for (t of targets; track t) { <option>{{ t }}</option> }</select></label>
            <label>Peticiones <input type="number" [(ngModel)]="total" min="5" max="60" style="width:5rem"></label>
            <label>Concurrencia <input type="number" [(ngModel)]="concurrency" min="1" max="10" style="width:5rem"></label>
          </div>
          <div class="aud-actions">
            <p-button label="Ejecutar carga" icon="pi pi-play" (onClick)="runLoad()" [loading]="running()" />
            <p-button label="Comparar endpoints" icon="pi pi-sort-amount-down" severity="secondary" [outlined]="true" (onClick)="compare()" [loading]="running()" />
          </div>
          @if (loadStats(); as s) {
            <div class="aud-kpis" style="margin:1rem 0 0">
              <div class="aud-kpi"><label>p50</label><b>{{ s.p50 }}</b><small>ms</small></div>
              <div class="aud-kpi"><label>p95</label><b [class.aud-text-bad]="s.p95 > slow">{{ s.p95 }}</b><small>ms</small></div>
              <div class="aud-kpi"><label>Rendimiento</label><b>{{ s.rps }}</b><small>req/s</small></div>
              <div class="aud-kpi"><label>Errores</label><b [class.aud-text-bad]="s.errors > 0">{{ s.errors }}</b></div>
            </div>
            <p-chart type="bar" [data]="loadChart()" [options]="barOpts" height="180px" />
          }
          <p class="aud-sec__note" style="margin:.8rem 0 0">Máximo 60 peticiones para no disparar el límite de 120/min del gateway. Las peticiones quedan en la bitácora y en la tabla 8.1.</p>
        </div>
        <aud-console [lines]="log.lines()" title="Prueba de carga · navegador → gateway" />
      </div>
    </div>
  </section>`,
})
export class RendimientoComponent implements OnInit {
  private audit = inject(AuditService);
  readonly slow = SLOW_MS;
  readonly targets = LOAD_TARGETS;
  readonly diagnose = diagnose;
  readonly log = liveLog();
  hours = signal(24);
  data = signal<any>(null);
  loading = signal(false);
  running = signal(false);
  error = signal<string | null>(null);
  results = signal<LiveResult[]>([]);
  private lastSpan = 1;
  target = '/api/vehicles';
  total = 30;
  concurrency = 5;

  private ink = getComputedStyle(document.documentElement).getPropertyValue('--p-text-muted-color') || '#94a3b8';
  lineOpts = {
    maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: { legend: { labels: { color: this.ink, boxWidth: 12 } } },
    scales: {
      x: { ticks: { color: this.ink, maxTicksLimit: 8 }, grid: { display: false } },
      y: { position: 'left', ticks: { color: this.ink }, title: { display: true, text: 'peticiones', color: this.ink } },
      y1: { position: 'right', ticks: { color: this.ink }, grid: { display: false }, title: { display: true, text: 'ms', color: this.ink } },
    },
  };
  barOpts = {
    maintainAspectRatio: false, plugins: { legend: { display: false } },
    scales: { x: { ticks: { display: false }, grid: { display: false } }, y: { ticks: { color: this.ink } } },
  };

  timelineChart = computed(() => {
    const t = this.data()?.timeline ?? [];
    return {
      labels: t.map((b: any) => new Date(b.bucket).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })),
      datasets: [
        { label: 'Peticiones', data: t.map((b: any) => b.requests), borderColor: '#64748b', backgroundColor: 'rgba(100,116,139,.15)', fill: true, tension: .3, yAxisID: 'y', pointRadius: 0 },
        { label: 'p95 (ms)', data: t.map((b: any) => b.p95_ms), borderColor: '#dc2626', tension: .3, yAxisID: 'y1', pointRadius: 2 },
      ],
    };
  });

  loadStats = computed(() => {
    const r = this.results();
    if (!r.length) return null;
    const ms = r.map(x => x.ms).sort((a, b) => a - b);
    const pct = (p: number) => ms[Math.min(ms.length - 1, Math.ceil(p * ms.length) - 1)];
    const span = this.lastSpan || 1;
    return { p50: pct(0.5), p95: pct(0.95), rps: (r.length / (span / 1000)).toFixed(1), errors: r.filter(x => x.status === 0 || x.status >= 400).length };
  });
  loadChart = computed(() => ({
    labels: this.results().map((_, i) => i + 1),
    datasets: [{ data: this.results().map(r => r.ms), backgroundColor: this.results().map(r => r.status >= 400 || r.status === 0 ? '#dc2626' : r.ms > SLOW_MS ? '#d97706' : '#475569') }],
  }));

  status = computed<AuditStatus>(() => {
    const d = this.data();
    if (!d) return null;
    if (!d.overall.requests) return 'OBSERVACION';
    return d.overall.p95_ms > SLOW_MS || d.endpoints.some((e: any) => e.p95_ms > SLOW_MS) ? 'OBSERVACION' : 'CONFORME';
  });
  headline = computed(() => {
    const d = this.data();
    if (!d) return null;
    const slow = d.endpoints.filter((e: any) => e.p95_ms > SLOW_MS).length;
    return `p95 global ${d.overall.p95_ms ?? '—'} ms en ${d.overall.requests} peticiones · ${slow} endpoint(s) sobre ${SLOW_MS} ms`;
  });

  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.audit.performance(this.hours()).subscribe({
      next: d => { this.data.set(d); this.loading.set(false); this.error.set(null); },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  barPct(ms: number) {
    const max = Math.max(...(this.data()?.endpoints ?? []).map((e: any) => e.p95_ms), 1);
    return Math.max(2, (100 * ms) / max);
  }

  private async fire(path: string, n: number, conc: number): Promise<LiveResult[]> {
    const out: LiveResult[] = [];
    let next = 0;
    const worker = async () => {
      while (next < n) { next++; out.push(await callApi('GET', path)); }
    };
    await Promise.all(Array.from({ length: Math.min(conc, n) }, worker));
    return out;
  }

  async runLoad() {
    const n = Math.min(Math.max(+this.total || 5, 5), 60);
    const c = Math.min(Math.max(+this.concurrency || 1, 1), 10);
    this.running.set(true);
    this.log.add('head', `${n} peticiones GET ${this.target} con ${c} en paralelo`);
    const t0 = performance.now();
    const r = await this.fire(this.target, n, c);
    this.lastSpan = performance.now() - t0;
    this.results.set(r);
    const s = this.loadStats()!;
    this.log.add(s.p95 > SLOW_MS ? 'warn' : 'ok', `p50 ${s.p50} ms · p95 ${s.p95} ms · ${s.rps} req/s · ${s.errors} errores`);
    this.running.set(false);
    this.load();
  }

  async compare() {
    this.running.set(true);
    this.log.add('head', 'Comparación: 3 peticiones secuenciales a cada endpoint');
    const rows: { path: string; avg: number }[] = [];
    for (const p of LOAD_TARGETS) {
      const r = await this.fire(p, 3, 1);
      const ok = r.filter(x => x.status > 0 && x.status < 400);
      const avg = Math.round(r.reduce((s, x) => s + x.ms, 0) / r.length);
      rows.push({ path: p, avg });
      this.log.add(ok.length === r.length ? 'info' : 'warn', `${p.padEnd(24)} promedio ${avg} ms`);
    }
    const worst = rows.sort((a, b) => b.avg - a.avg)[0];
    this.log.add('warn', `Cuello de botella: ${worst.path} (${worst.avg} ms). ${diagnose(worst.path)}`);
    this.running.set(false);
    this.load();
  }
}
