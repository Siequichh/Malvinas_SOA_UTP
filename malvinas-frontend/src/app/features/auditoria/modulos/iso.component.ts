import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudHeaderComponent, AudStampComponent, AuditStatus, POINTS } from '../audit-kit';
import { ISO_CONTROLS, isoStatus } from '../iso-controls';

@Component({
  selector: 'app-aud-iso',
  standalone: true,
  imports: [CommonModule, RouterModule, ButtonModule, AudHeaderComponent, AudStampComponent],
  template: `
  <section class="aud">
    <aud-header [n]="7" [status]="status()" [headline]="headline()" />
    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    <div class="aud-kpis">
      <div class="aud-kpi"><label>Controles evaluados</label><b>{{ rows().length }}</b></div>
      <div class="aud-kpi"><label>Conformidades</label><b class="aud-text-ok">{{ n('CONFORME') }}</b></div>
      <div class="aud-kpi"><label>Observaciones</label><b class="aud-text-warn">{{ n('OBSERVACION') }}</b></div>
      <div class="aud-kpi"><label>No conformidades</label><b class="aud-text-bad">{{ n('NO_CONFORME') }}</b></div>
      <div class="aud-kpi"><label>Grado de cumplimiento</label><b>{{ pct() }}<small>%</small></b>
        <div class="aud-bar is-ok" style="margin-top:.5rem"><i [style.width.%]="pct()"></i></div></div>
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Matriz de cumplimiento — Anexo A de ISO/IEC 27001:2022</h2>
        <div class="aud-actions">
          <div class="aud-filters" style="margin:0">
            <label>Mostrar
              <select [value]="filter()" (change)="filter.set($any($event.target).value)">
                <option value="">Todos</option><option value="CONFORME">Conformes</option>
                <option value="OBSERVACION">Observaciones</option><option value="NO_CONFORME">No conformes</option>
              </select></label>
          </div>
          <p-button icon="pi pi-refresh" [text]="true" (onClick)="load()" [loading]="loading()" ariaLabel="Actualizar" />
        </div>
      </div>
      <p class="aud-sec__note">Los controles marcados “automático” toman su estado de la evaluación actual del área de evidencia; el resto se evaluó revisando la configuración y el código.
        Grado de cumplimiento = conformidades + ½ observaciones, sobre el total.</p>
      <div class="aud-scroll">
        <table class="aud-table">
          <thead><tr><th>Control</th><th>Tema</th><th>Práctica en el sistema</th><th>Brecha</th><th>Evidencia</th><th>Resultado</th></tr></thead>
          <tbody>
            @for (c of shown(); track c.id) {
              <tr [class.is-bad]="c.status === 'NO_CONFORME'" [class.is-warn]="c.status === 'OBSERVACION'">
                <td><b class="aud-mono">A.{{ c.id }}</b><br>{{ c.name }}</td>
                <td class="mono">{{ c.theme }}</td>
                <td>{{ c.practice }}</td>
                <td>{{ c.gap ?? '—' }}</td>
                <td class="mono"><a [routerLink]="['/auditoria', slug(c.evidence)]">{{ areaTitle(c.evidence) }}</a>
                  @if (c.from) { <br><span class="aud-pill aud-pill--live">automático</span> }</td>
                <td><aud-stamp [status]="c.status" [small]="true" /></td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  </section>`,
})
export class IsoComponent implements OnInit {
  private audit = inject(AuditService);
  loading = signal(false);
  error = signal<string | null>(null);
  filter = signal('');
  private points = signal<Record<number, AuditStatus>>({});

  rows = computed(() => ISO_CONTROLS.map(c => ({ ...c, status: isoStatus(c, this.points()) })));
  shown = computed(() => this.rows().filter(r => !this.filter() || r.status === this.filter()));
  n = (s: string) => this.rows().filter(r => r.status === s).length;
  pct = computed(() => Math.round(100 * (this.n('CONFORME') + this.n('OBSERVACION') / 2) / this.rows().length));
  status = computed<AuditStatus>(() => this.n('NO_CONFORME') ? 'NO_CONFORME' : this.n('OBSERVACION') ? 'OBSERVACION' : 'CONFORME');
  headline = computed(() => `${this.n('CONFORME')} conformidades, ${this.n('OBSERVACION')} observaciones y ${this.n('NO_CONFORME')} no conformidades en ${this.rows().length} controles · cumplimiento ${this.pct()}%`);

  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.audit.summary().subscribe({
      next: r => {
        const m: Record<number, AuditStatus> = {};
        r.points.forEach((p: any) => m[p.n] = p.status);
        this.points.set(m);
        this.loading.set(false);
      },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }

  slug(n: number) { return POINTS.find(p => p.n === n)?.slug; }
  areaTitle(n: number) { return POINTS.find(p => p.n === n)?.title; }
}
