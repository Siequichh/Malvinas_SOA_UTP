import { Injectable, signal } from '@angular/core';
import { tap } from 'rxjs/operators';
import { HttpClient, HttpParams } from '@angular/common/http';
import { environment } from '../../../environments/environment';

/** Endpoints del modulo de auditoria (reportes-service, solo ADM). */
@Injectable({ providedIn: 'root' })
export class AuditService {
  private api = `${environment.apiUrl}/api/audit`;

  /** Ultimo estado conocido de cada area (n -> CONFORME | OBSERVACION | ...), para las pestanas. */
  readonly statuses = signal<Record<number, string>>({});

  constructor(private http: HttpClient) {}

  setStatus(n: number, status: string) {
    if (this.statuses()[n] !== status) this.statuses.update(s => ({ ...s, [n]: status }));
  }

  summary() {
    return this.http.get<any>(`${this.api}/summary`).pipe(tap(r => {
      const m: Record<number, string> = {};
      r.points.forEach((p: any) => { if (p.status) m[p.n] = p.status; });
      this.statuses.update(s => ({ ...s, ...m }));
    }));
  }
  access() { return this.http.get<any>(`${this.api}/access`); }
  directAccess() { return this.http.post<any[]>(`${this.api}/security/direct-access`, {}); }

  database() { return this.http.get<any>(`${this.api}/database`); }
  simulate() { return this.http.post<any>(`${this.api}/database/simulation`, {}); }
  clearSimulation() { return this.http.delete<any>(`${this.api}/database/simulation`); }

  logs(filters: Record<string, any>) { return this.http.get<any>(`${this.api}/logs`, { params: clean(filters) }); }
  alerts() { return this.http.get<any[]>(`${this.api}/logs/alerts`); }

  changes(filters: Record<string, any>) { return this.http.get<any>(`${this.api}/changes`, { params: clean(filters) }); }
  deploys() { return this.http.get<any[]>(`${this.api}/changes/deploys`); }

  performance(hours: number) { return this.http.get<any>(`${this.api}/performance`, { params: { hours } }); }

  availability() { return this.http.get<any>(`${this.api}/availability`); }
  checkNow() { return this.http.post<any>(`${this.api}/availability/check`, {}); }

  backups() { return this.http.get<any[]>(`${this.api}/backups`); }
  createBackup() { return this.http.post<any>(`${this.api}/backups`, {}); }
  verifyBackup(id: number) { return this.http.post<any>(`${this.api}/backups/${id}/verify`, {}); }
  restoreTest(id: number) { return this.http.post<any>(`${this.api}/backups/${id}/restore-test`, {}); }
  downloadBackup(id: number) {
    return this.http.get(`${this.api}/backups/${id}/download`, { responseType: 'blob' });
  }
}

function clean(f: Record<string, any>): HttpParams {
  let p = new HttpParams();
  Object.entries(f).forEach(([k, v]) => {
    if (v !== null && v !== undefined && v !== '') p = p.set(k, String(v));
  });
  return p;
}
