import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { AuditService } from '../../core/services/audit.service';
import { POINTS, STATUS } from './audit-kit';

/** Marco del modulo: encabezado, pestanas por area y el contenido de la pestana activa. */
@Component({
  selector: 'app-auditoria-shell',
  standalone: true,
  imports: [CommonModule, RouterModule, ButtonModule],
  template: `
  <div class="aud">
    <div class="page-header aud-page-header">
      <div>
        <h2 class="page-title">Auditoría</h2>
        <p class="aud-subtitle">Controles de acceso, seguridad, datos y continuidad del sistema</p>
      </div>
      <div class="page-actions aud-no-print">
        <p-button label="Exportar informe" icon="pi pi-print" severity="secondary" [outlined]="true" size="small"
                  (onClick)="print()" />
      </div>
    </div>

    <nav class="aud-nav aud-no-print" aria-label="Áreas de auditoría">
      <a routerLink="/auditoria" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }" class="aud-nav__item">
        <i class="pi pi-th-large"></i><span>Resumen</span>
      </a>
      @for (a of areas; track a.n) {
        <a [routerLink]="['/auditoria', a.slug]" routerLinkActive="active" class="aud-nav__item">
          <i [class]="a.icon"></i><span>{{ a.title }}</span>
          @if (statuses()[a.n]; as s) { <span class="aud-nav__dot" [class]="'aud-nav__dot aud-nav__dot--' + cls(s)" [title]="label(s)"></span> }
        </a>
      }
    </nav>

    <router-outlet />
  </div>`,
})
export class AuditoriaShellComponent {
  readonly areas = POINTS;
  readonly statuses = inject(AuditService).statuses;
  cls(s: string) { return STATUS[s]?.cls ?? 'none'; }
  label(s: string) { return STATUS[s]?.label ?? ''; }
  print() { window.print(); }
}
