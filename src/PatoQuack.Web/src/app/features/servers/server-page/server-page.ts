import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { ChannelDto, MemberDto } from '../../../core/api/servers-api.models';
import {
  Avatar, Button, Card, ConfirmDialog, Icon, Label, Menu, MenuItem, MenuSeparator, PromptDialog,
} from '../../../shared/ui';
import { ChatStore } from '../../chat/chat.store';
import { VoiceRoomStore } from '../../voice/data/voice-room.store';
import { ParticipantList } from '../../voice/participant-list/participant-list';
import { ServerListStore } from '../data/server-list.store';
import { ServerStore } from '../data/server.store';
import { InviteDialog } from '../invite-dialog/invite-dialog';

/** Placeholder do servidor quando nenhum canal está aberto (rota filha vazia). */
@Component({
  selector: 'pq-no-channel',
  imports: [Label],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<pq-label tone="muted">Escolha um canal ao lado para entrar na chamada ou conversar.</pq-label>`,
  styles: `:host { display: grid; place-items: center; height: 100%; padding: var(--pq-space-4); text-align: center; }`,
})
export class NoChannelSelected {}

type DialogState =
  | { kind: 'invite' }
  | { kind: 'create-channel' }
  | { kind: 'leave-server' }
  | { kind: 'rename-server' }
  | { kind: 'delete-server' }
  | { kind: 'rename-channel'; channel: ChannelDto }
  | { kind: 'delete-channel'; channel: ChannelDto };

/** Largura a partir da qual a lista de membros começa aberta ao lado do conteúdo. */
const MEMBERS_INLINE_QUERY = '(min-width: 1100px)';

/**
 * Tela do servidor: na coluna lateral, o menu do servidor e os canais (com quem está na chamada);
 * no conteúdo, a faixa do canal, o canal aberto e a lista de membros. As ações de gestão só
 * aparecem para quem tem a permissão (hoje, o dono); o servidor confere de novo em cada uma.
 */
@Component({
  selector: 'pq-server-page',
  imports: [
    RouterLink, RouterLinkActive, RouterOutlet,
    Avatar, Button, Card, ConfirmDialog, Icon, InviteDialog, Label, Menu, MenuItem, MenuSeparator,
    ParticipantList, PromptDialog,
  ],
  // Fornecido no componente (e não na rota): o injetor de rota sobrevive à navegação e
  // reaproveitaria os dados de outra sessão. O canal (no router-outlet filho) enxerga este store.
  providers: [ServerStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './server-page.html',
  styleUrl: './server-page.css',
})
export class ServerPage {
  /** Parâmetro :serverId da rota. */
  readonly serverId = input.required<string>();

  protected readonly store = inject(ServerStore);
  protected readonly voice = inject(VoiceRoomStore);
  protected readonly chat = inject(ChatStore);
  private readonly router = inject(Router);
  private readonly serverList = inject(ServerListStore);

  protected readonly serverMenu = signal(false);

  protected readonly dialog = signal<DialogState | null>(null);
  protected readonly dialogBusy = signal(false);
  protected readonly dialogError = signal<string | null>(null);
  protected readonly dialogChannel = computed(() => {
    const d = this.dialog();
    return d && 'channel' in d ? d.channel : null;
  });

  /**
   * Lista de membros à direita. Em telas estreitas fica fechada e abre por cima do conteúdo; ao
   * cruzar a largura (redimensionar a janela) volta ao padrão daquela largura.
   */
  private readonly membersQuery = window.matchMedia?.(MEMBERS_INLINE_QUERY) ?? null;
  protected readonly membersOpen = signal(this.membersQuery?.matches ?? true);
  protected readonly members = signal<MemberDto[] | null>(null);
  protected readonly membersError = signal<string | null>(null);
  private membersSeq = 0;

  /** :channelId da rota filha (o canal aberto), para a faixa de título. */
  private readonly url = toSignal(
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)),
    { initialValue: this.router.url });
  protected readonly activeChannel = computed(() => {
    const match = /\/c\/([^/?#]+)/.exec(this.url());
    return match ? this.store.channelById(decodeURIComponent(match[1]!)) : null;
  });

  constructor() {
    effect(() => void this.store.loadAsync(this.serverId()));

    const onWidthChange = (e: MediaQueryListEvent) => this.membersOpen.set(e.matches);
    this.membersQuery?.addEventListener('change', onWidthChange);
    inject(DestroyRef).onDestroy(() => this.membersQuery?.removeEventListener('change', onWidthChange));

    // Carrega os membros quando a lista abre (e de novo a cada abertura ou troca de servidor).
    effect(() => {
      const serverId = this.store.server()?.id;
      const show = this.membersOpen() && this.store.can('viewMembers');
      untracked(() => {
        const seq = ++this.membersSeq;
        this.members.set(null);
        this.membersError.set(null);
        if (serverId && show) void this.loadMembersAsync(seq);
      });
    });
  }

  /** A pessoa está na chamada deste canal. */
  protected inCall(channelId: string): boolean {
    return this.voice.inRoom() && this.voice.channel()?.id === channelId;
  }

  protected menuAction(state: DialogState): void {
    this.serverMenu.set(false);
    this.openDialog(state);
  }

  protected createChannelAsync(name: string): Promise<void> {
    return this.runDialogAsync(async () => {
      const channel = await this.store.createChannelAsync(name);
      await this.router.navigate(['/s', this.serverId(), 'c', channel.id]);
    });
  }

  private async loadMembersAsync(seq: number): Promise<void> {
    try {
      const members = await this.store.listMembersAsync();
      if (seq === this.membersSeq) this.members.set(members);
    } catch (error) {
      if (seq === this.membersSeq) this.membersError.set((error as Error).message);
    }
  }

  // ---- diálogos --------------------------------------------------------

  /**
   * Ícone de chat do canal. Na chamada, abre o chat dele no painel sem sair da chamada (pode ser
   * outro canal). Fora dela, a tela do canal já é o chat: só abre o canal.
   */
  protected openChat(channel: ChannelDto): void {
    if (this.voice.inRoom()) {
      void this.chat.openAsync({ id: channel.id, name: channel.name });
      this.chat.reveal();
    } else {
      void this.router.navigate(['/s', this.serverId(), 'c', channel.id]);
    }
  }

  protected openDialog(state: DialogState): void {
    this.dialogError.set(null);
    this.dialog.set(state);
  }

  protected closeDialog(): void {
    if (!this.dialogBusy()) this.dialog.set(null);
  }

  protected leaveServerAsync(): Promise<void> {
    return this.runDialogAsync(async () => {
      await this.store.leaveServerAsync();
      void this.serverList.refreshAsync();
      await this.router.navigate(['/']);
    });
  }

  protected renameServerAsync(name: string): Promise<void> {
    return this.runDialogAsync(async () => {
      await this.store.renameServerAsync(name);
      void this.serverList.refreshAsync();
    });
  }

  protected deleteServerAsync(): Promise<void> {
    return this.runDialogAsync(async () => {
      await this.store.deleteServerAsync();
      void this.serverList.refreshAsync();
      await this.router.navigate(['/']);
    });
  }

  protected renameChannelAsync(name: string): Promise<void> {
    const channel = this.dialogChannel();
    return channel ? this.runDialogAsync(() => this.store.renameChannelAsync(channel.id, name)) : Promise.resolve();
  }

  protected deleteChannelAsync(): Promise<void> {
    const channel = this.dialogChannel();
    if (!channel) return Promise.resolve();
    return this.runDialogAsync(async () => {
      await this.store.deleteChannelAsync(channel.id);
      // Estava aberto: volta para o servidor (sair da tela do canal desliga a voz).
      if (this.router.url.includes(`/c/${channel.id}`)) {
        await this.router.navigate(['/s', this.serverId()]);
      }
    });
  }

  private async runDialogAsync(action: () => Promise<void>): Promise<void> {
    this.dialogBusy.set(true);
    this.dialogError.set(null);
    try {
      await action();
      this.dialogBusy.set(false);
      this.dialog.set(null);
    } catch (error) {
      this.dialogBusy.set(false);
      this.dialogError.set((error as Error).message);
    }
  }
}
