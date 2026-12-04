import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { ServerListStore } from '../../features/servers/data/server-list.store';
import { VoiceRoomStore } from '../../features/voice/data/voice-room.store';
import { Icon } from '../../shared/ui';

/** Iniciais das palavras do nome (até duas), para o ícone do servidor: "Amigos do Pato" → "AD". */
export function serverInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/**
 * Coluna da esquerda: início, servidores do usuário (o aberto fica marcado; o da chamada ganha um
 * alto-falante) e o atalho para criar ou entrar em um servidor.
 */
@Component({
  selector: 'pq-server-rail',
  imports: [Icon, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav aria-label="Servidores">
      <a class="item home" routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"
         #home="routerLinkActive" [attr.aria-current]="home.isActive ? 'page' : null"
         aria-label="Início do PatoQuack" title="Início">
        <span class="pill" aria-hidden="true"></span>
        <span class="tile">PQ</span>
      </a>
      <span class="divider" aria-hidden="true"></span>

      <ul>
        @for (server of list.servers() ?? []; track server.id) {
          <li>
            <a class="item" [routerLink]="['/s', server.id]" routerLinkActive="active" #rla="routerLinkActive"
               [attr.aria-current]="rla.isActive ? 'page' : null"
               [attr.aria-label]="server.name + (voiceServerId() === server.id ? ' (chamada ativa)' : '')"
               [title]="server.name">
              <span class="pill" aria-hidden="true"></span>
              <span class="tile">{{ initials(server.name) }}</span>
              @if (voiceServerId() === server.id) {
                <span class="voice" aria-hidden="true"><pq-icon name="volume" /></span>
              }
            </a>
          </li>
        }
      </ul>

      <a class="item add" routerLink="/" aria-label="Criar ou entrar em um servidor" title="Criar ou entrar em um servidor">
        <span class="tile"><pq-icon name="plus" /></span>
      </a>
    </nav>
  `,
  styles: `
    :host { display: block; min-height: 0; overflow-y: auto; scrollbar-width: none; background: var(--pq-rail); }
    nav { display: flex; flex-direction: column; align-items: center; gap: var(--pq-space-2); padding: var(--pq-space-3) 0; }
    ul { display: contents; list-style: none; }
    li { display: contents; }
    .divider { width: 32px; height: 2px; border-radius: 1px; background: var(--pq-surface-2); }

    .item { position: relative; display: grid; place-items: center; width: 72px; color: var(--pq-text); text-decoration: none; }
    .tile {
      display: grid; place-items: center; width: 48px; height: 48px; border-radius: 50%;
      background: var(--pq-surface-2); font-weight: 700; font-size: .95rem; user-select: none;
      transition: border-radius .15s ease, background-color .15s ease;
    }
    .item:hover .tile, .item:focus-visible .tile, .item.active .tile { border-radius: 16px; background: var(--pq-accent); }
    .item:focus-visible { outline: none; }
    .item:focus-visible .tile { box-shadow: 0 0 0 2px var(--pq-text); }
    .home .tile { background: var(--pq-surface-2); color: var(--pq-warning); letter-spacing: .02em; }
    .home:hover .tile, .home.active .tile { background: var(--pq-warning); color: var(--pq-on-warning); }
    .add .tile { color: var(--pq-success); --pq-icon-size: 22px; }
    .add:hover .tile, .add:focus-visible .tile { background: var(--pq-success); color: var(--pq-text); }

    .pill {
      position: absolute; left: 0; top: 50%; width: 4px; height: 0; border-radius: 0 4px 4px 0;
      background: var(--pq-text); transform: translateY(-50%); transition: height .15s ease;
    }
    .item:hover .pill { height: 20px; }
    .item.active .pill { height: 40px; }

    .voice {
      position: absolute; right: 10px; bottom: -2px; display: grid; place-items: center;
      width: 20px; height: 20px; border-radius: 50%; background: var(--pq-success); color: var(--pq-text);
      border: 3px solid var(--pq-rail); --pq-icon-size: 11px;
    }

    @media (max-width: 720px) {
      :host { overflow-x: auto; overflow-y: hidden; }
      nav { flex-direction: row; padding: var(--pq-space-2) var(--pq-space-3); }
      .item { width: auto; }
      .divider { width: 2px; height: 32px; }
      .pill { display: none; }
    }
  `,
})
export class ServerRail {
  protected readonly list = inject(ServerListStore);
  private readonly voice = inject(VoiceRoomStore);

  protected readonly initials = serverInitials;
  protected voiceServerId(): string | null {
    return this.voice.inRoom() ? this.voice.channel()?.serverId ?? null : null;
  }
}
