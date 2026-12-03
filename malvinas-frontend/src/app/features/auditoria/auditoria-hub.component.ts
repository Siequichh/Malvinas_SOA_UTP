import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { SkeletonModule } from 'primeng/skeleton';
import { TagModule } from 'primeng/tag';
import { AuditService } from '../../core/services/audit.service';
import { parseApiError } from '../../core/utils/error.utils';
import { AudStampComponent, AuditStatus, POINTS } from './audit-kit';
import { ISO_CONTROLS, isoStatus } from './iso-controls';

const SEVERITY: Record<string, 'danger' | 'warn' | 'secondary'> = { ALTA: 'danger', MEDIA: 'warn', BAJA: 'secondary' };

@Component({
  selector: 'app-auditoria-hub',
  standalone: true,
  imports: [CommonModule, RouterModule, ButtonModule, SkeletonModule, TagModule, AudStampComponent],
  template: `
  <div class="aud">
  @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

  <div class="aud-kpis">
    @if (loading() && !facts()) {
      @for (i of [1,2,3,4,5,6]; track i) { <div class="aud-kpi"><p-skeleton height="58px" /></div> }
    } @else {
      <div class="aud-kpi"><label>Cumplimiento ISO 27001</label><b>{{ isoPct() }}<small>%</small></b><span>{{ isoOk() }} de {{ isoTotal }} controles</span></div>
      <div class="aud-kpi"><label>Áreas conformes</label><b [class.aud-text-ok]="count('CONFORME') >= 7">{{ count('CONFORME') }}<small>/ 10</small></b><span>{{ count('NO_CONFORME') }} no conformes</span></div>
      <div class="aud-kpi"><label>Alertas activas</label><b [class.aud-text-bad]="highAlerts() > 0">{{ activeAlerts().length }}</b><span>{{ highAlerts() }} de severidad alta</span></div>
      <div class="aud-kpi"><label>Eventos registrados</label><b>{{ facts()?.requests_24h ?? '—' }}</b><span>últimas 24 h · {{ facts()?.blocked_24h ?? 0 }} rechazados</span></div>
      <div class="aud-kpi"><label>Servicios en línea</label><b [class.aud-text-bad]="facts()?.servicesUp < facts()?.servicesTotal">{{ facts()?.servicesUp ?? '—' }}<small>/ {{ facts()?.servicesTotal ?? 8 }}</small></b><span>monitoreo cada minuto</span></div>
      <div class="aud-kpi"><label>Último respaldo</label><b [class.aud-text-bad]="!facts()?.last_backup">{{ backupAge() }}</b><span>{{ facts()?.backups ?? 0 }} respaldos guardados</span></div>
    }
  </div>

  <div class="aud-overview">
    <section class="aud-sec">
      <div class="aud-sec__head">
        <h3 class="aud-sec__title">Estado por área</h3>
        <span class="aud-muted-sm">Actualizado {{ generatedAt() ? (generatedAt() | date:'HH:mm:ss') : '—' }}
          <p-button icon="pi pi-refresh" [text]="true" [rounded]="true" size="small" severity="secondary" (onClick)="load()" [loading]="loading()" ariaLabel="Actualizar" /></span>
      </div>
      <div class="aud-scroll">
        <table class="aud-table aud-table--areas">
          <thead><tr><th>Área</th><th>Resultado</th><th>Estado</th><th></th></tr></thead>
          <tbody>
            @for (p of points; track p.n) {
              <tr class="aud-row-link" [routerLink]="['/auditoria', p.slug]">
                <td>
                  <span class="aud-area"><i [class]="p.icon"></i>
                    <span><b>{{ p.title }}</b><small>{{ p.short }}</small></span></span>
                </td>
                <td class="aud-area__headline">
                  @if (loading() && !headline(p.n)) { <p-skeleton width="80%" height="0.9rem" /> } @else { {{ headline(p.n) }} }
                </td>
                <td><aud-stamp [status]="status(p.n)" /></td>
                <td class="num"><i class="pi pi-chevron-right aud-text-muted"></i></td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </section>

    <section class="aud-sec">
      <div class="aud-sec__head">
        <h3 class="aud-sec__title">Alertas de los últimos 7 días</h3>
        <a routerLink="/auditoria/logs" class="aud-link">Ver bitácora</a>
      </div>
      @for (a of activeAlerts(); track a.code) {
        <a class="aud-alert" routerLink="/auditoria/logs">
          <p-tag [value]="a.severity" [severity]="sev(a.severity)" />
          <span class="aud-alert__text"><b>{{ a.title }}</b><small>{{ a.description }}</small></span>
          <span class="aud-alert__count">{{ a.count }}</span>
        </a>
      } @empty {
        <div class="empty-state"><i class="pi pi-check-circle"></i><p>{{ loading() ? 'Evaluando reglas…' : 'Sin operaciones sospechosas' }}</p></div>
      }
    </section>
  </div>
  </div>`,
})
export class AuditoriaHubComponent implements OnInit {
  private audit = inject(AuditService);
  readonly points = POINTS;
  readonly isoTotal = ISO_CONTROLS.length;

  loading = signal(false);
  error = signal<string | null>(null);
  generatedAt = signal<string | null>(null);
  facts = signal<any>(null);
  alerts = signal<any[]>([]);
  private summary = signal<Record<number, { status: AuditStatus; headline: string }>>({});

  /** El area de cumplimiento (7) se calcula aqui a partir de las demas. */
  private statuses = computed(() => {
    const s: Record<number, AuditStatus> = {};
    Object.entries(this.summary()).forEach(([n, v]) => s[+n] = v.status);
    if (Object.keys(s).length) s[7] = this.isoOverall(s);
    return s;
  });
  private isoEval = computed(() => ISO_CONTROLS.map(c => isoStatus(c, this.statuses())));
  isoOk = computed(() => this.isoEval().filter(s => s === 'CONFORME').length);
  isoPct = computed(() => {
    const e = this.isoEval();
    return Math.round(100 * (this.isoOk() + e.filter(s => s === 'OBSERVACION').length / 2) / e.length);
  });
  activeAlerts = computed(() => this.alerts().filter(a => a.count > 0)
    .sort((a, b) => ['ALTA', 'MEDIA', 'BAJA'].indexOf(a.severity) - ['ALTA', 'MEDIA', 'BAJA'].indexOf(b.severity)));
  highAlerts = computed(() => this.activeAlerts().filter(a => a.severity === 'ALTA').length);
  backupAge = computed(() => {
    const t = this.facts()?.last_backup;
    if (!t) return 'Ninguno';
    const h = Math.floor((Date.now() - new Date(t).getTime()) / 36e5);
    return h < 1 ? '< 1 h' : h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
  });

  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.error.set(null);
    this.audit.alerts().subscribe({ next: a => this.alerts.set(a), error: () => {} });
    this.audit.summary().subscribe({
      next: r => {
        const m: Record<number, { status: AuditStatus; headline: string }> = {};
        r.points.forEach((p: any) => m[p.n] = { status: p.status, headline: p.headline });
        this.summary.set(m);
        this.facts.set(r.facts);
        this.generatedAt.set(r.generatedAt);
        this.audit.setStatus(7, this.statuses()[7] as string);
        this.loading.set(false);
      },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  private isoOverall(s: Record<number, AuditStatus>): AuditStatus {
    const e = ISO_CONTROLS.map(c => isoStatus(c, s));
    return e.includes('NO_CONFORME') ? 'NO_CONFORME' : e.includes('OBSERVACION') ? 'OBSERVACION' : 'CONFORME';
  }

  status(n: number): AuditStatus { return this.statuses()[n]; }
  sev(s: string) { return SEVERITY[s] ?? 'secondary'; }

  headline(n: number): string {
    if (n === 7 && Object.keys(this.summary()).length) return `${this.isoOk()} de ${this.isoTotal} controles del Anexo A conformes · ${this.isoPct()} % de cumplimiento`;
    return this.summary()[n]?.headline ?? '';
  }

  count(status: string) { return Object.values(this.statuses()).filter(s => s === status).length; }
}
