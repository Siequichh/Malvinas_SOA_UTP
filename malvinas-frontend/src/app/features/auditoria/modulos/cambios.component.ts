import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { RouterModule } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudHeaderComponent, AuditStatus } from '../audit-kit';

const OP_LABEL: Record<string, string> = { INSERT: 'Alta', UPDATE: 'Modificación', DELETE: 'Eliminación' };
const KIND_LABEL: Record<string, string> = { config: 'Configuración', code: 'Programa', db: 'Base de datos', docs: 'Documento' };
const IGNORED = new Set(['modified_at']);

@Component({
  selector: 'app-aud-cambios',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ButtonModule, AudHeaderComponent],
  template: `
  <section class="aud">
    <aud-header [n]="5" [status]="status()" [headline]="headline()" />
    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    <nav class="aud-tabs">
      <button [class.active]="tab() === 'data'" (click)="tab.set('data')">Cambios en datos</button>
      <button [class.active]="tab() === 'code'" (click)="tab.set('code')">Programas y configuración</button>
      <button [class.active]="tab() === 'cov'" (click)="tab.set('cov')">Cobertura de trazabilidad</button>
    </nav>

    @if (tab() === 'data') {
      <div class="aud-sec">
        <p class="aud-sec__note">Un trigger de PostgreSQL en cada tabla guarda el antes y el después de toda alta, modificación o eliminación, con el empleado que la hizo.
          Si el cambio no vino de la aplicación (psql, pgAdmin, scripts) queda marcado como <b>DIRECTO_BD</b>. El hash de contraseña nunca se copia al historial.</p>
        <div class="aud-filters">
          <label>Tabla
            <select [(ngModel)]="f.table"><option value="">Todas</option>
              @for (t of data()?.byTable ?? []; track t.table_name) { <option [value]="t.table_name">{{ t.table_name }}</option> }
            </select></label>
          <label>Actor <input [(ngModel)]="f.actor" placeholder="nombre o id" style="width:9rem"></label>
          <label>Operación <select [(ngModel)]="f.op"><option value="">Todas</option><option value="INSERT">Alta</option><option value="UPDATE">Modificación</option><option value="DELETE">Eliminación</option></select></label>
          <label>Origen <select [(ngModel)]="f.source"><option value="">Todos</option><option value="APP">Aplicación</option><option value="DIRECTO_BD">Directo en BD</option></select></label>
          <p-button label="Filtrar" icon="pi pi-search" size="small" (onClick)="load(0)" [loading]="loading()" />
        </div>

        @for (c of data()?.rows ?? []; track c.id) {
          <details class="aud-details">
            <summary>
              <span class="aud-details__code">#{{ c.id }}</span>
              <span class="aud-details__title">
                <span class="aud-pill" [class.aud-pill--ok]="c.operation === 'INSERT'" [class.aud-pill--warn]="c.operation === 'UPDATE'" [class.aud-pill--bad]="c.operation === 'DELETE'">{{ opLabel[c.operation] }}</span>
                {{ c.table_name }} · registro {{ c.row_id }}
                <span class="aud-details__sub">
                  {{ c.ts | date:'dd/MM/yy HH:mm:ss' }} ·
                  @if (c.actor_name) { <b>{{ c.actor_name }}</b> ({{ c.actor_role }}) } @else { actor {{ c.actor ?? 'desconocido' }} }
                  · {{ changedFields(c).length }} campo(s)
                </span>
              </span>
              @if (c.source === 'DIRECTO_BD') { <span class="aud-pill aud-pill--solid-bad" [title]="c.client_app">DIRECTO BD</span> }
              @else { <span class="aud-pill">APP</span> }
            </summary>
            <div class="aud-details__body">
              <div class="aud-diff">
                <div class="h">Campo</div><div class="h">Antes</div><div class="h">Después</div>
                @for (k of changedFields(c); track k) {
                  <div class="aud-mono">{{ k }}</div>
                  <div class="old">{{ val(c, 'old', k) }}</div>
                  <div class="new">{{ val(c, 'new', k) }}</div>
                }
              </div>
              <p class="aud-mono aud-text-muted" style="font-size:.7rem;margin:.6rem 0 0">Usuario de BD: {{ c.db_user }} · cliente: {{ c.client_app || '—' }}</p>
            </div>
          </details>
        } @empty {
          <div class="aud-card aud-empty aud-mono">{{ loading() ? 'Cargando…' : 'Sin cambios registrados para el filtro. Ejecuta la prueba de la pestaña Integridad para generar movimientos.' }}</div>
        }
        <div class="aud-pager">
          <span>{{ data()?.total ?? 0 }} cambios · página {{ pageNo() + 1 }} de {{ pages() }}</span>
          <span class="aud-actions">
            <p-button icon="pi pi-chevron-left" size="small" [text]="true" [disabled]="pageNo() === 0" (onClick)="load(pageNo() - 1)" ariaLabel="Anterior" />
            <p-button icon="pi pi-chevron-right" size="small" [text]="true" [disabled]="pageNo() + 1 >= pages()" (onClick)="load(pageNo() + 1)" ariaLabel="Siguiente" />
          </span>
        </div>
      </div>
    }

    @if (tab() === 'code') {
      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">Versión desplegada de cada componente</h2></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Componente</th><th>Artefacto</th><th>Versión</th><th>Compilado</th><th>Estado</th></tr></thead>
            <tbody>
              @for (d of deploys(); track d.service) {
                <tr><td class="mono">{{ d.service }}</td><td class="mono">{{ d.artifact ?? '—' }}</td><td class="mono">{{ d.version ?? '—' }}</td>
                  <td class="mono">{{ d.buildTime ? (d.buildTime | date:'dd/MM/yy HH:mm') : '—' }}</td>
                  <td><span class="aud-pill" [class.aud-pill--ok]="d.status === 'UP'" [class.aud-pill--bad]="d.status !== 'UP'">{{ d.status }}</span></td></tr>
              } @empty { <tr><td colspan="5" class="aud-empty">Consultando…</td></tr> }
            </tbody>
          </table>
        </div>
      </div>

      <div class="aud-sec">
        <div class="aud-sec__head">
          <h2 class="aud-sec__title">Historial de cambios en programas y configuración (Git)</h2>
          <span class="aud-mono aud-text-muted" style="font-size:.72rem">Generado {{ changelog()?.generatedAt | date:'dd/MM/yy HH:mm' }}</span>
        </div>
        <div class="aud-kpis">
          @for (a of authors(); track a.author) {
            <div class="aud-kpi"><label>{{ a.author }}</label><b>{{ a.commits }}</b><small>commits · {{ a.config }} con config.</small></div>
          }
        </div>
        <div class="aud-filters">
          <label>Autor <select [(ngModel)]="authorFilter"><option value="">Todos</option>@for (a of authors(); track a.author) { <option>{{ a.author }}</option> }</select></label>
          <label>Tipo <select [(ngModel)]="kindFilter"><option value="">Todos</option><option value="config">Configuración</option><option value="code">Programa</option><option value="db">Base de datos</option></select></label>
        </div>
        @for (c of commits(); track c.hash) {
          <details class="aud-details">
            <summary>
              <span class="aud-details__code">{{ c.hash }}</span>
              <span class="aud-details__title">{{ c.message }}
                <span class="aud-details__sub">{{ c.author }} · {{ c.date | date:'dd/MM/yy HH:mm' }} · {{ c.files.length }} archivo(s)</span></span>
              @if (hasKind(c, 'config')) { <span class="aud-pill aud-pill--warn">CONFIG</span> } @else { <span class="aud-pill">CÓDIGO</span> }
            </summary>
            <div class="aud-details__body aud-scroll">
              <table class="aud-table">
                <thead><tr><th>Archivo</th><th>Módulo</th><th>Tipo</th></tr></thead>
                <tbody>@for (f of c.files; track f.path) {
                  <tr [class.is-warn]="f.kind === 'config'"><td class="mono">{{ f.path }}</td><td class="mono">{{ f.module }}</td><td>{{ kindLabel[f.kind] }}</td></tr>
                }</tbody>
              </table>
            </div>
          </details>
        }
      </div>
    }

    @if (tab() === 'cov') {
      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">Tablas con trigger de auditoría</h2></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Esquema</th><th>Tabla</th><th>Trigger</th><th class="num">Altas</th><th class="num">Modif.</th><th class="num">Elim.</th><th class="num">Directos</th><th>Último cambio</th></tr></thead>
            <tbody>
              @for (t of coverage(); track t.schema_name + t.table_name) {
                <tr [class.is-bad]="!t.has_trigger">
                  <td class="mono">{{ t.schema_name }}</td><td class="mono">{{ t.table_name }}</td>
                  <td>@if (t.has_trigger) { <span class="aud-check">✓ trg_audit</span> } @else { <span class="aud-cross">✗ pendiente</span> }</td>
                  <td class="num">{{ t.stats?.inserts ?? 0 }}</td><td class="num">{{ t.stats?.updates ?? 0 }}</td><td class="num">{{ t.stats?.deletes ?? 0 }}</td>
                  <td class="num" [class.aud-text-bad]="t.stats?.direct > 0">{{ t.stats?.direct ?? 0 }}</td>
                  <td class="mono">{{ t.stats?.last_change ? (t.stats.last_change | date:'dd/MM/yy HH:mm') : '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    }
  </section>`,
})
export class CambiosComponent implements OnInit {
  private audit = inject(AuditService);
  private http = inject(HttpClient);
  readonly opLabel = OP_LABEL;
  readonly kindLabel = KIND_LABEL;
  tab = signal<'data' | 'code' | 'cov'>('data');
  data = signal<any>(null);
  deploys = signal<any[]>([]);
  changelog = signal<any>(null);
  loading = signal(false);
  error = signal<string | null>(null);
  pageNo = signal(0);
  f = { table: '', actor: '', op: '', source: '' };
  private authorSel = signal('');
  private kindSel = signal('');
  get authorFilter() { return this.authorSel(); } set authorFilter(v: string) { this.authorSel.set(v); }
  get kindFilter() { return this.kindSel(); } set kindFilter(v: string) { this.kindSel.set(v); }
  private readonly size = 30;
  private parsed = new Map<number, { old: any; new: any }>();

  pages = computed(() => Math.max(1, Math.ceil((this.data()?.total ?? 0) / this.size)));
  coverage = computed(() => {
    const stats = new Map<string, any>((this.data()?.byTable ?? []).map((t: any) => [t.table_name, t]));
    return (this.data()?.coverage ?? []).map((c: any) => ({ ...c, stats: stats.get(`${c.schema_name}.${c.table_name}`) }));
  });
  status = computed<AuditStatus>(() => {
    const cov = this.data()?.coverage;
    if (!cov) return null;
    const missing = cov.some((c: any) => !c.has_trigger);
    const direct = (this.data()?.byTable ?? []).some((t: any) => t.direct > 0);
    return missing || direct ? 'OBSERVACION' : 'CONFORME';
  });
  headline = computed(() => {
    const cov = this.data()?.coverage;
    if (!cov) return null;
    const direct = (this.data()?.byTable ?? []).reduce((s: number, t: any) => s + Number(t.direct), 0);
    return `${cov.filter((c: any) => c.has_trigger).length}/${cov.length} tablas con trazabilidad · ${this.data().total} cambios registrados · ${direct} hechos directo en la BD · ${this.changelog()?.commits?.length ?? 0} commits auditados`;
  });
  authors = computed(() => {
    const m = new Map<string, { author: string; commits: number; config: number }>();
    for (const c of this.changelog()?.commits ?? []) {
      const a = m.get(c.author) ?? { author: c.author, commits: 0, config: 0 };
      a.commits++;
      if (this.hasKind(c, 'config')) a.config++;
      m.set(c.author, a);
    }
    return [...m.values()].sort((a, b) => b.commits - a.commits);
  });
  commits = computed(() => (this.changelog()?.commits ?? [])
    .filter((c: any) => !this.authorSel() || c.author === this.authorSel())
    .filter((c: any) => !this.kindSel() || this.hasKind(c, this.kindSel())));

  ngOnInit() {
    this.load(0);
    this.audit.deploys().subscribe({ next: d => this.deploys.set(d), error: () => {} });
    this.http.get('assets/audit/changelog.json').subscribe({ next: c => this.changelog.set(c), error: () => {} });
  }

  load(p: number) {
    this.loading.set(true);
    this.pageNo.set(p);
    this.parsed.clear();
    this.audit.changes({ ...this.f, page: p, size: this.size }).subscribe({
      next: d => { this.data.set(d); this.loading.set(false); this.error.set(null); },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  hasKind(c: any, k: string) { return c.files.some((f: any) => f.kind === k); }

  private docs(c: any) {
    let d = this.parsed.get(c.id);
    if (!d) {
      d = { old: c.old_data ? JSON.parse(c.old_data) : {}, new: c.new_data ? JSON.parse(c.new_data) : {} };
      this.parsed.set(c.id, d);
    }
    return d;
  }

  changedFields(c: any): string[] {
    const d = this.docs(c);
    const keys = [...new Set([...Object.keys(d.old), ...Object.keys(d.new)])];
    if (c.operation !== 'UPDATE') return keys.filter(k => !IGNORED.has(k));
    return keys.filter(k => !IGNORED.has(k) && JSON.stringify(d.old[k]) !== JSON.stringify(d.new[k]));
  }

  val(c: any, side: 'old' | 'new', k: string) {
    const v = this.docs(c)[side][k];
    return v === undefined ? '' : v === null ? '∅' : String(v);
  }
}
