import { Routes } from '@angular/router';
import { authGuard, roleGuard, homeGuard } from './core/guards/auth.guard';

export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login/login.component').then(m => m.LoginComponent)
  },
  {
    path: '',
    loadComponent: () => import('./layout/app.layout.component').then(m => m.AppLayoutComponent),
    canActivate: [authGuard],
    children: [
      // Root '' always redirects to the role's home page
      {
        path: '',
        pathMatch: 'full',
        canActivate: [homeGuard],
        loadComponent: () => import('./features/dashboard/dashboard.component').then(m => m.DashboardComponent)
      },
      {
        path: 'dashboard',
        canActivate: [roleGuard],
        data: { roles: ['ADM', 'SUP'] },
        loadComponent: () => import('./features/dashboard/dashboard.component').then(m => m.DashboardComponent)
      },
      {
        path: 'vehiculos',
        canActivate: [roleGuard],
        data: { roles: ['ADM', 'SUP'] },
        loadComponent: () => import('./features/vehiculos/vehiculos.component').then(m => m.VehiculosComponent)
      },
      {
        path: 'cargas',
        canActivate: [roleGuard],
        data: { roles: ['ADM', 'SUP', 'MOV'] },
        loadComponent: () => import('./features/cargas/cargas.component').then(m => m.CargasComponent)
      },
      {
        path: 'personal',
        canActivate: [roleGuard],
        data: { roles: ['ADM'] },
        loadComponent: () => import('./features/personal/personal.component').then(m => m.PersonalComponent)
      },
      {
        path: 'rutas',
        canActivate: [roleGuard],
        data: { roles: ['ADM', 'SUP', 'DRV', 'SEC'] },
        loadComponent: () => import('./features/rutas/rutas.component').then(m => m.RutasComponent)
      },
      {
        path: 'reportes',
        canActivate: [roleGuard],
        data: { roles: ['ADM', 'SUP'] },
        loadComponent: () => import('./features/reportes/reportes.component').then(m => m.ReportesComponent)
      },
      // Modulo de auditoria (solo ADM): resumen + una pestana por area
      {
        path: 'auditoria',
        canActivate: [roleGuard],
        data: { roles: ['ADM'] },
        loadComponent: () => import('./features/auditoria/auditoria-shell.component').then(m => m.AuditoriaShellComponent),
        children: [
          { path: '', loadComponent: () => import('./features/auditoria/auditoria-hub.component').then(m => m.AuditoriaHubComponent) },
          { path: 'accesos', loadComponent: () => import('./features/auditoria/modulos/accesos.component').then(m => m.AccesosComponent) },
          { path: 'seguridad', loadComponent: () => import('./features/auditoria/modulos/seguridad.component').then(m => m.SeguridadComponent) },
          { path: 'base-datos', loadComponent: () => import('./features/auditoria/modulos/base-datos.component').then(m => m.BaseDatosComponent) },
          { path: 'logs', loadComponent: () => import('./features/auditoria/modulos/logs.component').then(m => m.LogsComponent) },
          { path: 'cambios', loadComponent: () => import('./features/auditoria/modulos/cambios.component').then(m => m.CambiosComponent) },
          { path: 'crud', loadComponent: () => import('./features/auditoria/modulos/crud.component').then(m => m.CrudComponent) },
          { path: 'iso27001', loadComponent: () => import('./features/auditoria/modulos/iso.component').then(m => m.IsoComponent) },
          { path: 'rendimiento', loadComponent: () => import('./features/auditoria/modulos/rendimiento.component').then(m => m.RendimientoComponent) },
          { path: 'disponibilidad', loadComponent: () => import('./features/auditoria/modulos/disponibilidad.component').then(m => m.DisponibilidadComponent) },
          { path: 'respaldo', loadComponent: () => import('./features/auditoria/modulos/respaldo.component').then(m => m.RespaldoComponent) },
        ]
      }
    ]
  },
  { path: '**', redirectTo: '/login' }
];
