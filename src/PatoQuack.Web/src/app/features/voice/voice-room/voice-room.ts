import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked,
} from '@angular/core';
import { readBool, writePref } from '../../../core/media/preferences';
import { errorMessage } from '../../../core/util/error-message';
import { MediaStreamDirective } from '../../../shared/media/media-stream';
import { Avatar, Icon } from '../../../shared/ui';
import { ChatPanel } from '../../chat/chat-panel/chat-panel';
import { ChatStore } from '../../chat/chat.store';
import { CallBar, StageOptions } from '../call-bar/call-bar';
import { StreamView } from '../data/voice-room.models';
import { LOCAL_ID, VoiceRoomStore } from '../data/voice-room.store';
import { Stage, StreamQuality } from '../stage/stage';
import { StatsPanel } from '../stats-panel/stats-panel';
import { StreamPreviewDialog } from '../stream-preview/stream-preview-dialog';

/**
 * Tela da chamada: cabeçalho (canal, quem transmite, qualidade), palco (grade/ampliado), chat no
 * palco, estatísticas e barra de controles. O estado da voz fica no VoiceRoomStore; aqui só a
 * disposição da tela (bloco ampliado, chat aberto, opções de exibição).
 */
@Component({
  selector: 'pq-voice-room',
  imports: [Avatar, CallBar, ChatPanel, Icon, MediaStreamDirective, Stage, StatsPanel, StreamPreviewDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './voice-room.html',
  styleUrl: './voice-room.css',
})
export class VoiceRoom {
  protected readonly store = inject(VoiceRoomStore);
  protected readonly chat = inject(ChatStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected readonly focus = signal<string | null>(null);
  protected readonly chatOpen = signal(false);
  protected readonly showNonVideo = signal(readBool('pq.showNonVideo', true));
  protected readonly statsOpen = signal(false);
  /** Rótulo de resolução/FPS medido em cada bloco de transmissão (por chave do bloco). */
  private readonly qualityLabels = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly fullscreen = signal(false);
  protected readonly narrow = signal(false);
  protected readonly now = signal(Date.now());

  protected readonly canPip = typeof document !== 'undefined' && !!document.pictureInPictureEnabled;
  protected readonly canFullscreen = typeof document !== 'undefined' && !!document.fullscreenEnabled;

  protected readonly options = computed<StageOptions>(() => ({
    grid: this.focus() === null,
    showNonVideo: this.showNonVideo(),
    stats: this.statsOpen(),
  }));

  protected readonly remoteAudio = computed(() => this.store.participants().filter((p) => p.audio));

  /**
   * A transmissão de que o cabeçalho fala (título, qualidade, janela flutuante): a ampliada; senão a
   * nossa; senão a primeira que estamos assistindo; senão a primeira do canal.
   */
  protected readonly current = computed<StreamView | null>(() => {
    const views = this.store.streamViews();
    return views.find((v) => v.key === this.focus())
      ?? views.find((v) => v.local)
      ?? views.find((v) => v.watching)
      ?? views[0] ?? null;
  });

  protected readonly streamTitle = computed(() => {
    const view = this.current();
    if (!view) return null;
    if (!view.local) return `Transmissão de ${view.name}`;
    return view.camera && view.screen ? 'Sua tela e câmera' : view.camera ? 'Sua câmera' : 'Sua tela';
  });

  protected readonly qualityLabel = computed(() => {
    const view = this.current();
    return view?.watching ? this.qualityLabels().get(view.key) ?? '' : '';
  });

  protected readonly viewersText = computed(() => {
    const n = this.store.viewerCount();
    return n === 0 ? 'Ninguém assistindo ainda' : n === 1 ? '1 pessoa assistindo' : `${n} pessoas assistindo`;
  });

  protected readonly elapsed = computed(() => {
    const since = this.store.joinedAt();
    if (!since) return '';
    const total = Math.max(0, Math.floor((this.now() - since) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  });

  constructor() {
    const timer = window.setInterval(() => this.now.set(Date.now()), 1000);
    const media = window.matchMedia('(max-width: 720px)');
    const onMedia = () => this.narrow.set(media.matches);
    const onFullscreen = () => this.fullscreen.set(document.fullscreenElement === this.host);
    onMedia();
    media.addEventListener('change', onMedia);
    document.addEventListener('fullscreenchange', onFullscreen);

    // Ícone de chat na lista de canais: mostra o painel (com o chat que o ChatStore abriu).
    const revealedAt = this.chat.revealRequest();
    effect(() => {
      if (this.chat.revealRequest() !== revealedAt) this.chatOpen.set(true);
    });

    // "Assistir" no cartão da lista de participantes: amplia o bloco (e recolhe o chat).
    const focusAtStart = this.store.focusRequest();
    effect(() => {
      const request = this.store.focusRequest();
      if (!request || request === focusAtStart) return;
      untracked(() => {
        this.chatOpen.set(false);
        this.focus.set(request.key);
      });
    });

    // Quem está fora desta tela (o cartão de prévia) precisa saber o que está ampliado. Com o chat
    // cobrindo o palco, nada está ampliado (os blocos viram miniaturas).
    effect(() => this.store.setStageFocus(this.chatOpen() ? null : this.focus()));

    // A transmissão ampliada acabou: volta para a grade.
    effect(() => {
      const focus = this.focus();
      if (focus?.startsWith('stream:') && !this.store.streamViews().some((v) => v.key === focus)) this.focus.set(null);
    });

    inject(DestroyRef).onDestroy(() => {
      this.store.setStageFocus(null);
      clearInterval(timer);
      media.removeEventListener('change', onMedia);
      document.removeEventListener('fullscreenchange', onFullscreen);
      if (document.fullscreenElement === this.host) void document.exitFullscreen().catch(() => {});
    });
  }

  /**
   * Clique num bloco: na transmissão que ainda não assistimos, começa a assistir (e amplia);
   * com o chat aberto, amplia o bloco e recolhe o chat; senão alterna ampliado/grade.
   */
  protected onTileClick(key: string): void {
    const view = this.store.streamViews().find((v) => v.key === key);
    if (view && !view.watching) {
      void this.store.setWatchingAsync(view.id, true);
      this.chatOpen.set(false);
      this.focus.set(key);
      return;
    }
    if (this.chatOpen()) {
      this.chatOpen.set(false);
      this.focus.set(key);
      return;
    }
    this.focus.set(this.focus() === key ? null : key);
  }

  protected onOptionsChange(change: Partial<StageOptions>): void {
    if (change.showNonVideo !== undefined) {
      this.showNonVideo.set(change.showNonVideo);
      writePref('pq.showNonVideo', change.showNonVideo);
    }
    if (change.stats !== undefined) this.statsOpen.set(change.stats);
    if (change.grid !== undefined) {
      this.chatOpen.set(false);
      // Sem grade = um bloco em destaque: uma transmissão, se houver; senão outra pessoa.
      const others = this.store.participants().filter((p) => p.id !== LOCAL_ID);
      this.focus.set(change.grid ? null : this.current()?.key ?? others[0]?.id ?? LOCAL_ID);
    }
  }

  protected toggleChat(): void {
    this.chatOpen.update((open) => !open);
  }

  protected onQuality(quality: StreamQuality): void {
    if (this.qualityLabels().get(quality.key) === quality.label) return;
    this.qualityLabels.update((map) => new Map(map).set(quality.key, quality.label));
  }

  protected async stopWatchingAsync(view: StreamView): Promise<void> {
    const pip = document.pictureInPictureElement as HTMLVideoElement | null;
    if (pip?.dataset['key'] === view.key) await document.exitPictureInPicture().catch(() => {});
    if (this.focus() === view.key) this.focus.set(null);
    await this.store.setWatchingAsync(view.id, false);
  }

  protected async togglePipAsync(): Promise<void> {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return;
      }
      const key = this.current()?.key;
      const video = key ? this.host.querySelector<HTMLVideoElement>(`video.stream-video[data-key="${CSS.escape(key)}"]`) : null;
      if (video?.srcObject) await video.requestPictureInPicture();
    } catch (error) {
      this.store.setStatus(`Não foi possível abrir a janela flutuante: ${errorMessage(error)}`, 'warn');
    }
  }

  protected async toggleFullscreenAsync(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await this.host.requestFullscreen();
    } catch (error) {
      this.store.setStatus(`Não foi possível usar a tela cheia: ${errorMessage(error)}`, 'warn');
    }
  }
}
