import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { ServerSummaryDto } from '../../../core/api/servers-api.models';
import { ServersApiService } from '../../../core/api/servers-api.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { errorMessage } from '../../../core/util/error-message';

/**
 * Servidores de que o usuário logado participa (barra de servidores e início). Recarrega quando a
 * conta muda e esvazia no logout; quem cria, entra, renomeia, sai ou exclui avisa com refreshAsync.
 */
@Injectable({ providedIn: 'root' })
export class ServerListStore {
  private readonly api = inject(ServersApiService);
  private readonly auth = inject(AuthStore);

  private readonly _servers = signal<ServerSummaryDto[] | null>(null);
  private readonly _error = signal<string | null>(null);
  /** Descarta respostas de uma carga antiga (outra conta ou refresh mais novo). */
  private seq = 0;

  readonly servers = this._servers.asReadonly();
  readonly error = this._error.asReadonly();

  constructor() {
    let lastUserId: string | null = null;
    effect(() => {
      const userId = this.auth.user()?.id ?? null;
      if (userId === lastUserId) return;
      lastUserId = userId;
      untracked(() => {
        if (userId) {
          void this.refreshAsync();
        } else {
          this.seq++;
          this._servers.set(null);
          this._error.set(null);
        }
      });
    });
  }

  async refreshAsync(): Promise<void> {
    const seq = ++this.seq;
    try {
      const servers = await this.api.listServersAsync();
      if (seq !== this.seq) return;
      this._servers.set(servers);
      this._error.set(null);
    } catch (error) {
      if (seq !== this.seq) return;
      this._error.set(errorMessage(error));
    }
  }
}
