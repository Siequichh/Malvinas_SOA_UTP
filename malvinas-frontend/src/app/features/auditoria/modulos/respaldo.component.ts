import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, liveLog } from '../audit-kit';

@Component({
  selector: 'app-aud-respaldo',
  standalone: true,
  imports: [CommonModule, ButtonModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="10" [status]="status()" [headline]="headline()" />
    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    <div class="aud-cols aud-sec">
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Política de respaldo</h2></div>
        <dl class="aud-ledger aud-card">
          <dt>Alcance</dt><dd>Las 4 bases de negocio: staff, vehicles, loads y routes (todas sus tablas)</dd>
          <dt>Formato</dt><dd>ZIP con un CSV por tabla (COPY de PostgreSQL) y manifest.json con filas y SHA-256 de cada archivo</dd>
          <dt>Frecuencia</dt><dd>Automático todos los días a las 02:00 (hora de Lima) y manual cuando se necesite</dd>
          <dt>Retención</dt><dd>Últimos 10 respaldos en audit.backup; cada uno se puede descargar para guardarlo fuera</dd>
          <dt>Integridad</dt><dd>Se recalcula el SHA-256 del ZIP y de cada tabla y se compara con lo registrado</dd>
          <dt>Restauración</dt><dd>Prueba en un esquema temporal (audit_restore): no toca los datos reales y se borra al terminar</dd>
        </dl>
      </div>
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Hallazgos</h2></div>
        <ul class="aud-controls aud-card">
          <li><i class="pi pi-exclamation-triangle aud-text-warn"></i><div><b class="aud-text-warn">Observación</b><span>Los respaldos se guardan en la misma instancia de PostgreSQL; si se pierde la instancia se pierden también, salvo los descargados.</span></div></li>
          <li><i class="pi pi-exclamation-triangle aud-text-warn"></i><div><b class="aud-text-warn">Observación</b><span>La BD gratuita de Render no tiene respaldos automáticos ni recuperación a un punto en el tiempo, y vence a los 30 días.</span></div></li>
          <li><i class="pi pi-exclamation-triangle aud-text-warn"></i><div><b class="aud-text-warn">Observación</b><span>El respaldo programado solo corre si reportes-service está encendido a las 02:00 (Render apaga los servicios sin tráfico).</span></div></li>
        </ul>
      </div>
    </div>

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Respaldos generados</h2>
        <div class="aud-actions">
          <p-button label="Generar respaldo ahora" icon="pi pi-save" (onClick)="create()" [loading]="busy() === 'create'" [disabled]="!!busy()" />
          <p-button icon="pi pi-refresh" [text]="true" (onClick)="load()" ariaLabel="Actualizar" />
        </div>
      </div>
      <div class="aud-scroll">
        <table class="aud-table">
          <thead><tr><th>#</th><th>Fecha</th><th>Tipo</th><th>Generado por</th><th class="num">Tamaño</th><th class="num">Filas</th><th>SHA-256</th><th>Verificado</th><th>Restaurado</th><th>Acciones</th></tr></thead>
          <tbody>
            @for (b of backups(); track b.id) {
              <tr>
                <td class="mono">{{ b.id }}</td>
                <td class="mono">{{ b.ts | date:'dd/MM/yy HH:mm:ss' }}</td>
                <td><span class="aud-pill" [class.aud-pill--live]="b.kind === 'AUTO'">{{ b.kind }}</span></td>
                <td>{{ b.created_by }}</td>
                <td class="num">{{ kb(b.size_bytes) }}</td>
                <td class="num" [title]="b.tableCount + ' tablas'">{{ b.rows }}</td>
                <td class="mono" [title]="b.sha256">{{ b.sha256.slice(0, 12) }}…</td>
                <td>@if (b.verified_at) { <span class="aud-check">✓</span> <span class="aud-mono" style="font-size:.7rem">{{ b.verified_at | date:'dd/MM HH:mm' }}</span> } @else { <span class="aud-text-muted">—</span> }</td>
                <td>@if (b.restored_at) { <span class="aud-check">✓</span> <span class="aud-mono" style="font-size:.7rem">{{ b.restored_at | date:'dd/MM HH:mm' }}</span> } @else { <span class="aud-text-muted">—</span> }</td>
                <td><span class="aud-actions" style="flex-wrap:nowrap">
                  <p-button icon="pi pi-download" size="small" [text]="true" (onClick)="download(b)" [disabled]="!!busy()" ariaLabel="Descargar" />
                  <p-button label="Verificar" size="small" [outlined]="true" (onClick)="verify(b)" [loading]="busy() === 'v' + b.id" [disabled]="!!busy()" />
                  <p-button label="Restaurar" size="small" severity="secondary" (onClick)="restore(b)" [loading]="busy() === 'r' + b.id" [disabled]="!!busy()" />
                </span></td>
              </tr>
            } @empty { <tr><td colspan="10" class="aud-empty">No hay respaldos. Genera el primero.</td></tr> }
          </tbody>
        </table>
      </div>
    </div>

    @if (detail(); as d) {
      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">{{ d.title }}</h2>
          <span class="aud-pill" [class.aud-pill--ok]="d.ok" [class.aud-pill--bad]="!d.ok">{{ d.ok ? 'CORRECTO' : 'CON ERRORES' }}</span></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Tabla</th><th class="num">Filas esperadas</th><th class="num">{{ d.kind === 'verify' ? 'SHA-256' : 'Filas restauradas' }}</th><th>Resultado</th></tr></thead>
            <tbody>@for (t of d.tables; track t.table) {
              <tr [class.is-bad]="!t.ok">
                <td class="mono">{{ t.table }}</td>
                <td class="num">{{ t.rows ?? t.expectedRows }}</td>
                <td class="num mono">{{ d.kind === 'verify' ? (t.actualSha ?? '').slice(0, 16) + '…' : t.restoredRows }}</td>
                <td>@if (t.ok) { <span class="aud-check">✓ coincide</span> } @else { <span class="aud-cross">✗ {{ t.error ?? 'no coincide' }}</span> }</td>
              </tr>
            }</tbody>
          </table>
        </div>
      </div>
    }

    <div class="aud-sec"><aud-console [lines]="log.lines()" title="Operaciones de respaldo" placeholder="Genera, verifica o restaura un respaldo para ver el detalle aquí." /></div>
  </section>`,
})
export class RespaldoComponent implements OnInit {
  private audit = inject(AuditService);
  readonly log = liveLog();
  backups = signal<any[]>([]);
  busy = signal<string | null>(null);
  error = signal<string | null>(null);
  detail = signal<{ title: string; kind: 'verify' | 'restore'; ok: boolean; tables: any[] } | null>(null);

  status = computed<AuditStatus>(() => {
    const b = this.backups();
    if (!b.length) return 'NO_CONFORME';
    const last = b[0];
    const hours = (Date.now() - new Date(last.ts).getTime()) / 36e5;
    const tested = b.some(x => x.verified_at) && b.some(x => x.restored_at);
    return hours <= 26 && tested ? 'CONFORME' : 'OBSERVACION';
  });
  headline = computed(() => {
    const b = this.backups();
    if (!b.length) return 'No hay respaldos generados';
    const hours = Math.round((Date.now() - new Date(b[0].ts).getTime()) / 36e5);
    return `${b.length} respaldos · el último hace ${hours} h · ${b.filter(x => x.verified_at).length} verificados · ${b.filter(x => x.restored_at).length} con restauración probada`;
  });

  ngOnInit() { this.load(); }

  load() {
    this.audit.backups().subscribe({
      next: list => this.backups.set(list.map(b => {
        const tables = JSON.parse(b.tables ?? '[]');
        return { ...b, tableCount: tables.length, rows: tables.reduce((s: number, t: any) => s + t.rows, 0) };
      })),
      error: e => this.error.set(parseApiError(e)),
    });
  }

  kb(bytes: number) { return bytes > 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : (bytes / 1024).toFixed(1) + ' KB'; }

  create() {
    this.busy.set('create');
    this.log.add('head', 'Generando respaldo de staff, vehicles, loads y routes…');
    const t0 = performance.now();
    this.audit.createBackup().subscribe({
      next: b => {
        const tables = JSON.parse(b.tables);
        this.log.add('ok', `Respaldo #${b.id}: ${tables.length} tablas, ${this.kb(b.size_bytes)} en ${Math.round(performance.now() - t0)} ms`);
        this.log.add('info', `SHA-256 ${b.sha256}`);
        this.busy.set(null); this.load();
      },
      error: e => { this.log.add('fail', parseApiError(e)); this.busy.set(null); },
    });
  }

  download(b: any) {
    this.audit.downloadBackup(b.id).subscribe({
      next: blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `malvinas-respaldo-${b.id}.zip`;
        a.click();
        URL.revokeObjectURL(a.href);
        this.log.add('info', `Respaldo #${b.id} descargado (${this.kb(blob.size)})`);
      },
      error: e => this.log.add('fail', parseApiError(e)),
    });
  }

  verify(b: any) {
    this.busy.set('v' + b.id);
    this.log.add('head', `Verificando integridad del respaldo #${b.id}`);
    this.audit.verifyBackup(b.id).subscribe({
      next: r => {
        this.log.add(r.ok ? 'ok' : 'fail', `SHA-256 del ZIP ${r.ok ? 'coincide' : 'NO coincide'} con el registrado`);
        r.tables.forEach((t: any) => this.log.add(t.ok ? 'ok' : 'fail', `${t.table}: ${t.rows} filas, hash ${t.ok ? 'íntegro' : 'alterado'}`));
        this.detail.set({ title: `Verificación de integridad del respaldo #${b.id}`, kind: 'verify', ok: r.ok, tables: r.tables });
        this.busy.set(null); this.load();
      },
      error: e => { this.log.add('fail', parseApiError(e)); this.busy.set(null); },
    });
  }

  restore(b: any) {
    this.busy.set('r' + b.id);
    this.log.add('head', `Prueba de restauración del respaldo #${b.id} en el esquema temporal audit_restore`);
    this.audit.restoreTest(b.id).subscribe({
      next: r => {
        r.tables.forEach((t: any) => this.log.add(t.ok ? 'ok' : 'fail', `${t.table}: ${t.restoredRows}/${t.expectedRows} filas restauradas${t.error ? ' · ' + t.error : ''}`));
        this.log.add(r.ok ? 'ok' : 'fail', `Restauración ${r.ok ? 'exitosa' : 'con errores'} en ${r.durationMs} ms; esquema temporal eliminado`);
        this.detail.set({ title: `Prueba de restauración del respaldo #${b.id}`, kind: 'restore', ok: r.ok, tables: r.tables });
        this.busy.set(null); this.load();
      },
      error: e => { this.log.add('fail', parseApiError(e)); this.busy.set(null); },
    });
  }
}
