import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../../core/services/audit.service';
import { parseApiError } from '../../../core/utils/error.utils';
import { AudHeaderComponent, AuditStatus } from '../audit-kit';

const ROLE: Record<string, string> = {
  'eureka-server': 'Registro de servicios',
  'api-gateway': 'Punto de entrada, JWT, bitácora',
  'auth-service': 'Login y emisión de tokens',
  'personal-service': 'Empleados, roles, asistencia',
  'vehiculos-service': 'Flota y estados',
  'cargas-service': 'Cargas en planta',
  'rutas-service': 'Despachos y puntos de entrega',
  'reportes-service': 'KPIs, auditoría y respaldos',
};

@Component({
  selector: 'app-aud-disponibilidad',
  standalone: true,
  imports: [CommonModule, ButtonModule, AudHeaderComponent],
  template: `
  <section class="aud">
    <aud-header [n]="9" [status]="status()" [headline]="headline()" />
    @if (error()) { <div class="aud-banner aud-banner--bad"><i class="pi pi-exclamation-triangle"></i>{{ error() }}</div> }

    <div class="aud-sec">
      <div class="aud-sec__head">
        <h2 class="aud-sec__title">Estado de los componentes</h2>
        <div class="aud-actions">
          <span class="aud-mono aud-text-muted" style="font-size:.72rem">Monitoreo automático cada 60 s · esta vista se refresca cada 30 s</span>
          <p-button label="Verificar ahora" icon="pi pi-heart" size="small" (onClick)="check()" [loading]="loading()" />
        </div>
      </div>
      <div class="aud-svc-grid">
        @for (s of services(); track s.service) {
          <article class="aud-svc" [class.is-down]="s.status === 'DOWN'" [class.is-unknown]="s.status !== 'UP' && s.status !== 'DOWN'">
            <h3><span class="aud-dot" [class.is-down]="s.status === 'DOWN'" [class.is-unknown]="s.status !== 'UP' && s.status !== 'DOWN'"></span>{{ s.service }}</h3>
            <p class="aud-text-muted" style="font-size:.74rem;margin:-.3rem 0 .6rem">{{ role[s.service] }}</p>
            <dl>
              <dt>Estado</dt><dd [class.aud-text-bad]="s.status !== 'UP'">{{ s.status }}</dd>
              <dt>Latencia</dt><dd>{{ s.latencyMs ?? '—' }} ms</dd>
              <dt>Uptime 24 h</dt><dd [class.aud-text-bad]="s.uptime?.uptime_24h < 99">{{ s.uptime?.uptime_24h ?? '—' }} %</dd>
              <dt>Uptime 7 d</dt><dd>{{ s.uptime?.uptime_7d ?? '—' }} %</dd>
              <dt>Última caída</dt><dd>{{ s.uptime?.last_down ? (s.uptime.last_down | date:'dd/MM HH:mm') : '—' }}</dd>
              <dt>Compilado</dt><dd>{{ s.buildTime ? (s.buildTime | date:'dd/MM/yy HH:mm') : '—' }}</dd>
            </dl>
            @if (s.detail) { <p class="aud-text-warn aud-mono" style="font-size:.7rem;margin:.5rem 0 0">{{ s.detail }}</p> }
            <div class="aud-spark" [title]="'Últimas ' + s.history.length + ' verificaciones'">
              @for (h of s.history; track $index) { <i [class.d]="h.status === 'DOWN'" [class.u]="h.status !== 'UP' && h.status !== 'DOWN'"></i> }
            </div>
          </article>
        }
      </div>
    </div>

    <div class="aud-cols aud-sec">
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Circuit breakers (Resilience4j)</h2></div>
        <div class="aud-scroll">
          <table class="aud-table">
            <thead><tr><th>Dependencia</th><th>Estado</th><th class="num">Tasa de fallo</th><th class="num">OK</th><th class="num">Fallidas</th><th class="num">Rechazadas</th></tr></thead>
            <tbody>
              @for (c of data()?.circuitBreakers ?? []; track c.name) {
                <tr [class.is-bad]="c.state === 'OPEN'" [class.is-warn]="c.state === 'HALF_OPEN'">
                  <td class="mono">{{ c.name }}</td>
                  <td><span class="aud-pill" [class.aud-pill--ok]="c.state === 'CLOSED'" [class.aud-pill--bad]="c.state === 'OPEN'" [class.aud-pill--warn]="c.state === 'HALF_OPEN'">{{ c.state }}</span></td>
                  <td class="num">{{ c.failureRate < 0 ? '—' : c.failureRate + ' %' }}</td>
                  <td class="num">{{ c.successfulCalls }}</td><td class="num">{{ c.failedCalls }}</td><td class="num">{{ c.notPermittedCalls }}</td>
                </tr>
              } @empty { <tr><td colspan="6" class="aud-empty">Sin llamadas registradas todavía</td></tr> }
            </tbody>
          </table>
        </div>
      </div>
      <div>
        <div class="aud-sec__head"><h2 class="aud-sec__title">Mecanismos de disponibilidad</h2></div>
        <ul class="aud-controls aud-card">
          <li><i class="pi pi-check-circle aud-text-ok"></i><div><b>Descubrimiento dinámico</b><span>Eureka: si un servicio cambia de IP o se reinicia, el gateway lo vuelve a encontrar.</span></div></li>
          <li><i class="pi pi-check-circle aud-text-ok"></i><div><b>Circuit breaker</b><span>Ventana de 5 llamadas, abre con 50 % de fallos y reintenta a los 10 s; el dashboard responde con datos parciales.</span></div></li>
          <li><i class="pi pi-check-circle aud-text-ok"></i><div><b>Health checks</b><span>Render reinicia el servicio si /actuator/health falla; este monitor guarda el historial.</span></div></li>
          <li><i class="pi pi-exclamation-triangle aud-text-warn"></i><div><b class="aud-text-warn">Observación: sin redundancia</b><span>Una instancia por servicio en el plan gratuito; tras 15 min sin tráfico Render apaga el servicio y el primer acceso tarda ~1 min.</span></div></li>
        </ul>
      </div>
    </div>
  </section>`,
})
export class DisponibilidadComponent implements OnInit, OnDestroy {
  private audit = inject(AuditService);
  readonly role = ROLE;
  data = signal<any>(null);
  loading = signal(false);
  error = signal<string | null>(null);
  private timer?: ReturnType<typeof setInterval>;

  services = computed(() => {
    const d = this.data();
    if (!d) return [];
    const uptime = new Map((d.uptime ?? []).map((u: any) => [u.service, u]));
    const hist = new Map<string, any[]>();
    (d.history ?? []).forEach((h: any) => hist.set(h.service, [...(hist.get(h.service) ?? []), h]));
    const order = Object.keys(ROLE);
    return [...d.services]
      .map((s: any) => ({ ...s, uptime: uptime.get(s.service), history: hist.get(s.service) ?? [] }))
      .sort((a: any, b: any) => order.indexOf(a.service) - order.indexOf(b.service));
  });
  status = computed<AuditStatus>(() => {
    const s = this.services();
    if (!s.length) return null;
    if (s.some((x: any) => x.status !== 'UP')) return 'NO_CONFORME';
    return s.some((x: any) => x.uptime?.uptime_24h < 99) ? 'OBSERVACION' : 'CONFORME';
  });
  headline = computed(() => {
    const s = this.services();
    if (!s.length) return null;
    const up = s.filter((x: any) => x.status === 'UP').length;
    const avg = s.map((x: any) => Number(x.uptime?.uptime_24h)).filter((x: number) => !isNaN(x));
    const mean = avg.length ? (avg.reduce((a: number, b: number) => a + b, 0) / avg.length).toFixed(2) : '—';
    return `${up} de ${s.length} componentes UP · disponibilidad promedio 24 h: ${mean} %`;
  });

  ngOnInit() {
    this.load();
    this.timer = setInterval(() => this.load(), 30_000);
  }

  ngOnDestroy() { clearInterval(this.timer); }

  load() {
    this.audit.availability().subscribe({
      next: d => { this.data.set(d); this.error.set(null); },
      error: e => this.error.set(parseApiError(e)),
    });
  }

  check() {
    this.loading.set(true);
    this.audit.checkNow().subscribe({
      next: d => { this.data.set(d); this.loading.set(false); },
      error: e => { this.error.set(parseApiError(e)); this.loading.set(false); },
    });
  }
}
