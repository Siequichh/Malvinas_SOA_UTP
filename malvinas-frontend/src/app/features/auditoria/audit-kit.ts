import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { TagModule } from 'primeng/tag';
import { environment } from '../../../environments/environment';
import { AuditService } from '../../core/services/audit.service';

/** Areas del modulo de auditoria, en el orden en que se recorren. */
export interface AuditArea {
  n: number; slug: string; title: string; short: string; icon: string;
}

export const POINTS: AuditArea[] = [
  { n: 1, slug: 'accesos', title: 'Accesos', short: 'Contraseñas, roles y bloqueos', icon: 'pi pi-key' },
  { n: 2, slug: 'seguridad', title: 'Seguridad', short: 'Controles y pruebas de intrusión', icon: 'pi pi-shield' },
  { n: 3, slug: 'base-datos', title: 'Calidad de datos', short: 'Duplicados, inconsistencias y datos sin validar', icon: 'pi pi-database' },
  { n: 4, slug: 'logs', title: 'Bitácora', short: 'Actividad y operaciones sospechosas', icon: 'pi pi-list' },
  { n: 5, slug: 'cambios', title: 'Cambios', short: 'Datos, programas y configuración', icon: 'pi pi-history' },
  { n: 6, slug: 'crud', title: 'Integridad', short: 'Prueba de alta, lectura, edición y baja', icon: 'pi pi-check-square' },
  { n: 7, slug: 'iso27001', title: 'Cumplimiento', short: 'ISO/IEC 27001:2022, Anexo A', icon: 'pi pi-verified' },
  { n: 8, slug: 'rendimiento', title: 'Rendimiento', short: 'Tiempos de respuesta y cuellos de botella', icon: 'pi pi-gauge' },
  { n: 9, slug: 'disponibilidad', title: 'Disponibilidad', short: 'Servicios, uptime y circuit breakers', icon: 'pi pi-server' },
  { n: 10, slug: 'respaldo', title: 'Respaldos', short: 'Copias, verificación y restauración', icon: 'pi pi-cloud-download' },
];

export type AuditStatus = 'CONFORME' | 'OBSERVACION' | 'NO_CONFORME' | 'EN_VIVO' | null | undefined;
type Severity = 'success' | 'warn' | 'danger' | 'info' | 'secondary';

export const STATUS: Record<string, { label: string; severity: Severity; cls: string }> = {
  CONFORME: { label: 'Conforme', severity: 'success', cls: 'ok' },
  OBSERVACION: { label: 'Observación', severity: 'warn', cls: 'warn' },
  NO_CONFORME: { label: 'No conforme', severity: 'danger', cls: 'bad' },
  EN_VIVO: { label: 'Por ejecutar', severity: 'info', cls: 'live' },
};

// ── Llamadas "en crudo" para las pruebas en vivo ─────────────────────────────────────────
// Se usa fetch (no HttpClient) a proposito: los interceptores renovarian el token o cerrarian
// la sesion ante un 401, y aqui el 401 es justamente el resultado esperado.

export interface LiveResult { status: number; ms: number; body: any; }

export function storedToken(kind: 'access_token' | 'refresh_token' = 'access_token'): string | null {
  return localStorage.getItem(kind) ?? sessionStorage.getItem(kind);
}

export async function callApi(method: string, path: string,
                              opts: { token?: string | null; body?: any; headers?: Record<string, string> } = {}): Promise<LiveResult> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const token = opts.token === undefined ? storedToken() : opts.token;
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const t0 = performance.now();
  try {
    const res = await fetch(`${environment.apiUrl}${path}`, {
      method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const ms = Math.round(performance.now() - t0);
    const text = await res.text();
    let body: any = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* texto plano */ }
    return { status: res.status, ms, body };
  } catch {
    return { status: 0, ms: Math.round(performance.now() - t0), body: null };
  }
}

// ── Registro de ejecucion de las pruebas ────────────────────────────────────────────────
export type LineLevel = 'info' | 'ok' | 'fail' | 'warn' | 'head';
export interface ConsoleLine { t: Date; level: LineLevel; text: string; }

/** Bitacora de una prueba en vivo (signal). */
export function liveLog() {
  const lines = signal<ConsoleLine[]>([]);
  return {
    lines,
    add: (level: LineLevel, text: string) => lines.update(a => [...a, { t: new Date(), level, text }]),
    clear: () => lines.set([]),
    /** Registra OK/FALLO comparando el status obtenido con los esperados. */
    expect: (label: string, r: LiveResult, expected: number[]) => {
      const ok = expected.includes(r.status);
      lines.update(a => [...a, { t: new Date(), level: ok ? 'ok' : 'fail',
        text: `${label} → HTTP ${r.status || 'sin respuesta'} (esperado ${expected.join('/')}) · ${r.ms} ms` }]);
      return ok;
    },
  };
}

/** Formatea una celda de resultados SQL (nulos, fechas ISO o en milisegundos). */
export function fmtCell(v: any): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString('es-PE');
  if (typeof v === 'number' && v > 1e12) return new Date(v).toLocaleString('es-PE');
  return String(v);
}

/** Descarga filas como CSV (separador ; para que Excel en espanol lo abra en columnas). */
export function downloadCsv(name: string, rows: Record<string, any>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const esc = (v: any) => `"${fmtCell(v).replace(/"/g, '""')}"`;
  const csv = [cols.join(';'), ...rows.map(r => cols.map(c => esc(r[c])).join(';'))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── Componentes compartidos ──────────────────────────────────────────────────────────────

/** Estado de un control como p-tag, igual que los estados del resto del sistema. */
@Component({
  selector: 'aud-stamp',
  standalone: true,
  imports: [TagModule],
  template: `@if (meta(); as m) { <p-tag [value]="m.label" [severity]="m.severity" /> }`,
})
export class AudStampComponent {
  status = input<AuditStatus>();
  small = input(false);
  meta = computed(() => STATUS[this.status() ?? ''] ?? null);
}

/** Franja con el resultado de la evaluacion del area (va arriba de cada pestana). */
@Component({
  selector: 'aud-header',
  standalone: true,
  imports: [CommonModule, AudStampComponent],
  template: `
    @if (area(); as a) {
      <div class="aud-result" [class]="'aud-result aud-result--' + cls()">
        <div class="aud-result__icon"><i [class]="a.icon"></i></div>
        <div class="aud-result__text">
          <span class="aud-result__label">Resultado de la evaluación · {{ a.short }}</span>
          <span class="aud-result__headline">{{ headline() ?? 'Evaluando…' }}</span>
        </div>
        <aud-stamp [status]="status()" />
      </div>
    }`,
})
export class AudHeaderComponent {
  n = input.required<number>();
  status = input<AuditStatus>();
  headline = input<string | null>(null);
  area = computed(() => POINTS.find(p => p.n === this.n()));
  cls = computed(() => STATUS[this.status() ?? '']?.cls ?? 'none');
  private audit = inject(AuditService);

  constructor() {
    // publica el estado para el punto de color de la pestana
    effect(() => {
      const s = this.status();
      if (s) this.audit.setStatus(this.n(), s);
    });
  }
}

@Component({
  selector: 'aud-console',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="aud-console">
      <div class="aud-console__bar">
        <i class="pi pi-code"></i>
        <span>{{ title() }}</span>
        @if (lines().length) {
          <span class="aud-console__count"><b class="ok">{{ passed() }} OK</b> · <b [class.fail]="failed() > 0">{{ failed() }} fallos</b></span>
        }
      </div>
      <div class="aud-console__body">
        @for (l of lines(); track $index) {
          <div class="aud-console__line" [class]="'aud-console__line aud-console__line--' + l.level">
            <span class="aud-console__t">{{ l.t | date:'HH:mm:ss' }}</span>
            <span class="aud-console__lvl">{{ symbol(l.level) }}</span>
            <span class="aud-console__msg">{{ l.text }}</span>
          </div>
        } @empty {
          <p class="aud-console__empty">{{ placeholder() }}</p>
        }
      </div>
    </div>`,
})
export class AudConsoleComponent {
  lines = input<ConsoleLine[]>([]);
  title = input('Registro de ejecución');
  placeholder = input('Sin ejecuciones todavía. Usa el botón Ejecutar para lanzar la prueba.');
  passed = computed(() => this.lines().filter(l => l.level === 'ok').length);
  failed = computed(() => this.lines().filter(l => l.level === 'fail').length);
  symbol(l: LineLevel) { return { info: '', ok: 'OK', fail: 'FALLO', warn: 'AVISO', head: '›' }[l]; }
}
