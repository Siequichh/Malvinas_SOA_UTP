import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { AudConsoleComponent, AudHeaderComponent, AuditStatus, LiveResult, callApi, liveLog } from '../audit-kit';

interface Step { verb: string; name: string; state: 'idle' | 'run' | 'ok' | 'fail'; detail: string; }

const STEPS: [string, string][] = [
  ['POST', 'Alta del registro'], ['GET', 'Lectura y comparación'], ['PUT', 'Modificación'], ['GET', 'Relectura y comparación'],
  ['DELETE', 'Baja lógica'], ['GET', 'Verificación de la baja'], ['LOG', 'Rastro en Cambios'],
];

const FIELDS = ['name', 'address', 'district', 'reference', 'contact', 'phone'];

@Component({
  selector: 'app-aud-crud',
  standalone: true,
  imports: [CommonModule, RouterModule, ButtonModule, AudHeaderComponent, AudConsoleComponent],
  template: `
  <section class="aud">
    <aud-header [n]="6" [status]="status()" [headline]="headline()" />

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Prueba de alta, lectura, modificación y baja (Puntos de entrega)</h2>
        <p-button label="Ejecutar prueba" icon="pi pi-play" (onClick)="run()" [loading]="running()" />
      </div>
      <p class="aud-sec__note">Se crea un registro real a través del gateway, se lee y se compara campo por campo con lo enviado, se modifica, se vuelve a comparar,
        se da de baja y se confirma que ya no aparece entre los activos. Al final se buscan en el historial de Cambios las filas que dejó cada paso.</p>
      <ol class="aud-steps">
        @for (s of steps(); track $index) {
          <li class="aud-step" [class.is-ok]="s.state === 'ok'" [class.is-fail]="s.state === 'fail'" [class.is-run]="s.state === 'run'">
            <div class="aud-step__top">
              <span class="aud-step__verb">{{ s.verb }}</span>
              <i class="aud-step__icon" [class]="'aud-step__icon pi ' + icon(s.state)"></i>
            </div>
            <div class="aud-step__name">{{ $index + 1 }}. {{ s.name }}</div>
            <div class="aud-step__res">{{ s.state === 'idle' ? 'Pendiente' : s.state === 'run' ? 'Ejecutando…' : s.detail }}</div>
          </li>
        }
      </ol>
    </div>

    @if (trail().length) {
      <div class="aud-sec">
        <div class="aud-sec__head"><h2 class="aud-sec__title">Rastro que dejó la prueba (routes.delivery_points)</h2>
          <a routerLink="/auditoria/cambios" class="aud-link">Ver en Cambios</a></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>#</th><th>Fecha</th><th>Operación</th><th>Actor</th><th>Origen</th><th>Campos cambiados</th></tr></thead>
            <tbody>@for (t of trail(); track t.id) {
              <tr><td class="mono">{{ t.id }}</td><td class="mono">{{ t.ts | date:'HH:mm:ss' }}</td><td class="mono">{{ t.operation }}</td>
                <td>{{ t.actor_name ?? t.actor }}</td><td class="mono">{{ t.source }}</td><td class="mono">{{ t.fields }}</td></tr>
            }</tbody>
          </table>
        </div>
      </div>
    }

    <div class="aud-sec">
      <div class="aud-sec__head"><h2 class="aud-sec__title">Registro de la prueba</h2></div>
      <aud-console [lines]="log.lines()" title="Ejecución · /api/delivery-points" />
    </div>
  </section>`,
})
export class CrudComponent {
  private audit = inject(AuditService);
  readonly log = liveLog();
  running = signal(false);
  steps = signal<Step[]>(STEPS.map(([verb, name]) => ({ verb, name, state: 'idle', detail: '' })));
  trail = signal<any[]>([]);

  status = computed<AuditStatus>(() => {
    const s = this.steps();
    if (s.some(x => x.state === 'fail')) return 'NO_CONFORME';
    if (s.every(x => x.state === 'ok')) return 'CONFORME';
    return 'EN_VIVO';
  });
  headline = computed(() => {
    const s = this.steps();
    const ok = s.filter(x => x.state === 'ok').length;
    return ok || s.some(x => x.state === 'fail') ? `${ok} de ${s.length} pasos verificados` : 'Sin ejecutar en esta sesión';
  });

  icon(state: Step['state']) {
    return { idle: 'pi-circle', run: 'pi-spin pi-spinner', ok: 'pi-check-circle', fail: 'pi-times-circle' }[state];
  }

  private set(i: number, state: Step['state'], detail = '') {
    this.steps.update(a => a.map((s, j) => j === i ? { ...s, state, detail } : s));
  }

  private compare(sent: any, got: any): string[] {
    return FIELDS.filter(f => (sent[f] ?? null) !== (got?.[f] ?? null));
  }

  private step(i: number, r: LiveResult, expected: number[], label: string): boolean {
    const ok = this.log.expect(label, r, expected);
    this.set(i, ok ? 'ok' : 'fail', `HTTP ${r.status} · ${r.ms} ms`);
    return ok;
  }

  async run() {
    this.running.set(true);
    this.trail.set([]);
    this.steps.update(a => a.map(s => ({ ...s, state: 'idle', detail: '' })));
    const L = this.log;
    L.clear();
    const stamp = new Date().toLocaleTimeString('es-PE');
    const created = { name: `AUD-CRUD ${stamp}`, address: 'Av. Auditoría 123', district: 'Lima', reference: 'Prueba de integridad', contact: 'Auditor', phone: '987654321' };
    const updated = { ...created, name: `${created.name} (editado)`, district: 'Miraflores', phone: '912345678' };
    try {
      L.add('head', 'CREATE');
      this.set(0, 'run');
      const c = await callApi('POST', '/api/delivery-points', { body: created });
      if (!this.step(0, c, [201], 'POST /api/delivery-points')) return;
      const id = c.body.id;
      L.add('info', `Registro creado con id ${id}`);

      L.add('head', 'READ');
      this.set(1, 'run');
      const r1 = await callApi('GET', `/api/delivery-points/${id}`);
      const diff1 = this.compare(created, r1.body);
      if (!this.step(1, r1, [200], `GET /api/delivery-points/${id}`)) return;
      if (diff1.length) { this.set(1, 'fail', `Difiere: ${diff1.join(', ')}`); L.add('fail', `Campos distintos: ${diff1.join(', ')}`); return; }
      L.add('ok', `Los ${FIELDS.length} campos coinciden con lo enviado`);
      this.set(1, 'ok', `${FIELDS.length}/${FIELDS.length} campos iguales`);

      L.add('head', 'UPDATE');
      this.set(2, 'run');
      if (!this.step(2, await callApi('PUT', `/api/delivery-points/${id}`, { body: updated }), [200], `PUT /api/delivery-points/${id}`)) return;

      L.add('head', 'READ (tras actualizar)');
      this.set(3, 'run');
      const r2 = await callApi('GET', `/api/delivery-points/${id}`);
      const diff2 = this.compare(updated, r2.body);
      if (!this.step(3, r2, [200], `GET /api/delivery-points/${id}`)) return;
      if (diff2.length) { this.set(3, 'fail', `Difiere: ${diff2.join(', ')}`); L.add('fail', `No se persistió: ${diff2.join(', ')}`); return; }
      L.add('ok', 'name, district y phone reflejan la modificación');
      this.set(3, 'ok', 'cambios persistidos');

      L.add('head', 'DELETE');
      this.set(4, 'run');
      if (!this.step(4, await callApi('DELETE', `/api/delivery-points/${id}`), [204], `DELETE /api/delivery-points/${id}`)) return;

      L.add('head', 'Verificación de la baja');
      this.set(5, 'run');
      const r3 = await callApi('GET', `/api/delivery-points/${id}`);
      const list = await callApi('GET', '/api/delivery-points');
      const inactive = r3.body?.active === false || r3.body?.isActive === false;
      const listed = Array.isArray(list.body) && list.body.some((p: any) => p.id === id);
      if (inactive && !listed) {
        L.add('ok', 'El registro quedó inactivo y ya no aparece en el listado de activos (se conserva para trazabilidad)');
        this.set(5, 'ok', 'inactivo, fuera del listado');
      } else {
        L.add('fail', `Estado tras la baja: activo=${!inactive}, en listado=${listed}`);
        this.set(5, 'fail', 'la baja no se reflejó');
        return;
      }

      L.add('head', 'Rastro en la bitácora de cambios');
      this.set(6, 'run');
      await new Promise(res => setTimeout(res, 600));
      const ch = await firstValueFrom(this.audit.changes({ table: 'routes.delivery_points', size: 20 }));
      const rows = (ch.rows ?? []).filter((r: any) => String(r.row_id) === String(id)).reverse();
      this.trail.set(rows.map((r: any) => ({ ...r, fields: this.fields(r) })));
      if (rows.length >= 3) {
        L.add('ok', `${rows.length} cambios registrados por el trigger (alta, modificación y baja) con actor ${rows[0].actor_name ?? rows[0].actor}`);
        this.set(6, 'ok', `${rows.length} filas en change_log`);
      } else {
        L.add('fail', `Solo ${rows.length} cambios en el historial (¿trigger instalado?)`);
        this.set(6, 'fail', `${rows.length} filas`);
      }
    } finally {
      this.running.set(false);
    }
  }

  private fields(r: any): string {
    const o = r.old_data ? JSON.parse(r.old_data) : {};
    const n = r.new_data ? JSON.parse(r.new_data) : {};
    if (r.operation === 'INSERT') return 'registro nuevo';
    return Object.keys(n).filter(k => k !== 'modified_at' && JSON.stringify(o[k]) !== JSON.stringify(n[k])).join(', ') || '—';
  }
}
