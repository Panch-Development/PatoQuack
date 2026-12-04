import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthStore } from '../../core/auth/auth.store';
import { VoiceRoomStore } from '../../features/voice/data/voice-room.store';
import { Avatar, Icon, Menu, MenuItem } from '../../shared/ui';

/**
 * Rodapé da coluna da esquerda: a chamada em andamento (canal, servidor e desligar) e a conta
 * (microfone, áudio e menu com "Sair da conta"). Microfone e áudio só funcionam dentro da chamada.
 */
@Component({
  selector: 'pq-user-panel',
  imports: [Avatar, Icon, Menu, MenuItem, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (voice.phase() !== 'idle') {
      <section class="call" aria-label="Chamada">
        <pq-icon name="signal" class="signal" [class.joining]="!voice.inRoom()" />
        <div class="info">
          <strong class="state" [class.joining]="!voice.inRoom()">{{ voice.inRoom() ? 'Voz conectada' : 'Conectando…' }}</strong>
          @if (callLink(); as link) {
            <a class="where" [routerLink]="link" [title]="where()">{{ where() }}</a>
          } @else {
            <span class="where">{{ where() }}</span>
          }
        </div>
        <button type="button" class="icon-btn hangup" aria-label="Sair da chamada" title="Sair da chamada"
                [disabled]="!voice.inRoom()" (click)="voice.leaveAsync()">
          <pq-icon name="hangup" />
        </button>
      </section>
    }

    @if (auth.user(); as user) {
      <section class="me" aria-label="Sua conta">
        <pq-avatar [name]="user.name" size="sm" />
        <div class="info">
          <strong class="name">{{ user.name }}</strong>
          <span class="username">&#64;{{ user.username }}</span>
        </div>
        <button type="button" class="icon-btn" [class.off]="voice.inRoom() && voice.muted()"
                [disabled]="!voice.inRoom()" [attr.aria-pressed]="voice.inRoom() ? voice.muted() : null"
                [attr.aria-label]="micLabel()" [title]="micLabel()" (click)="voice.toggleMuteAsync()">
          <pq-icon [name]="voice.inRoom() && voice.muted() ? 'mic-off' : 'mic'" />
        </button>
        <button type="button" class="icon-btn" [class.off]="voice.inRoom() && voice.deafened()"
                [disabled]="!voice.inRoom()" [attr.aria-pressed]="voice.inRoom() ? voice.deafened() : null"
                [attr.aria-label]="deafLabel()" [title]="deafLabel()" (click)="voice.setDeafenedAsync(!voice.deafened())">
          <pq-icon [name]="voice.inRoom() && voice.deafened() ? 'headphones-off' : 'headphones'" />
        </button>
        <pq-menu [(open)]="menu" placement="top" align="end" label="Opções da conta">
          <button pqMenuTrigger type="button" class="icon-btn" aria-label="Opções da conta" title="Opções da conta"
                  [attr.aria-expanded]="menu()" (click)="menu.set(!menu())">
            <pq-icon name="settings" />
          </button>
          <button pqMenuItem danger (click)="menu.set(false); logout.emit()"><pq-icon name="logout" />Sair da conta</button>
        </pq-menu>
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--pq-space-2); padding: var(--pq-space-2); background: var(--pq-panel); min-width: 0; }
    section { display: flex; align-items: center; gap: var(--pq-space-2); min-width: 0; }
    .call { padding: var(--pq-space-1) var(--pq-space-1) var(--pq-space-2); border-bottom: 1px solid rgb(255 255 255 / .06); }
    .info { display: grid; flex: 1; min-width: 0; line-height: 1.25; }
    .state { font-size: .9rem; color: var(--pq-success); }
    .state.joining, .signal.joining { color: var(--pq-warning); }
    .signal { color: var(--pq-success); --pq-icon-size: 20px; }
    .where, .username { font-size: .78rem; color: var(--pq-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    a.where { text-decoration: none; }
    a.where:hover { color: var(--pq-text); text-decoration: underline; }
    .name { font-size: .9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .icon-btn {
      display: inline-grid; place-items: center; width: 32px; height: 32px; flex: none; border: 0; border-radius: 6px;
      background: transparent; color: var(--pq-text-muted); cursor: pointer; --pq-icon-size: 18px;
    }
    .icon-btn:hover:not(:disabled) { background: var(--pq-surface-2); color: var(--pq-text); }
    .icon-btn:focus-visible { outline: 2px solid var(--pq-accent); outline-offset: 1px; }
    .icon-btn:disabled { opacity: .4; cursor: default; }
    .icon-btn.off { color: var(--pq-danger); }
    .hangup { color: var(--pq-text); }
    .hangup:hover:not(:disabled) { background: var(--pq-danger); }
  `,
})
export class UserPanel {
  protected readonly auth = inject(AuthStore);
  protected readonly voice = inject(VoiceRoomStore);
  readonly logout = output<void>();

  protected readonly menu = signal(false);

  protected readonly where = computed(() => {
    const channel = this.voice.channel();
    if (!channel) return '';
    return channel.serverName ? `${channel.name} / ${channel.serverName}` : channel.name;
  });
  protected readonly callLink = computed(() => {
    const channel = this.voice.channel();
    return channel?.serverId ? ['/s', channel.serverId, 'c', channel.id] : null;
  });
  protected readonly micLabel = computed(() =>
    !this.voice.inRoom() ? 'Microfone (entre em uma chamada)' : this.voice.muted() ? 'Ativar microfone' : 'Silenciar microfone');
  protected readonly deafLabel = computed(() =>
    !this.voice.inRoom() ? 'Áudio (entre em uma chamada)' : this.voice.deafened() ? 'Ativar áudio' : 'Desativar áudio');
}
