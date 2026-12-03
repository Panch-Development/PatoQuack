import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { readBool, writePref } from '../../core/media/preferences';
import { ChatMessageDto } from '../../core/signaling/voice.models';
import { VoiceSignalingService } from '../../core/signaling/voice-signaling.service';
import { errorMessage } from '../../core/util/error-message';
import { STREAM_LABELS, VoiceRoomStore } from '../voice/data/voice-room.store';
import { ChannelRef } from '../voice/data/voice-room.models';

export const MAX_CHAT_LENGTH = 2000;
const TYPING_SEND_MS = 3000; // avisa "digitando" no máximo a cada 3 s
const TYPING_SHOW_MS = 5000; // some 5 s depois do último aviso

/** Item da lista: mensagem guardada ou linha de sistema ("Ana entrou", gerada aqui, não guardada). */
export type ChatItem =
  | { kind: 'message'; key: string; id: number; author: string; text: string; sentAt: Date; mine: boolean }
  | { kind: 'system'; key: string; text: string; sentAt: Date };

/**
 * Chat de texto de um canal: histórico paginado, mensagens ao vivo, "digitando", não lidas e
 * linhas de sistema. É separado da chamada: fora dela a tela do canal mostra o chat dele, e na
 * chamada dá para ler o chat de outro canal (o ícone de chat na lista de canais). Ao entrar numa
 * chamada (ou trocar de canal nela), o chat passa a ser o do canal da chamada.
 */
@Injectable({ providedIn: 'root' })
export class ChatStore {
  private readonly voice = inject(VoiceRoomStore);
  private readonly signaling = inject(VoiceSignalingService);

  /** Canal cujo chat está aberto (ou sendo aberto). */
  private readonly _channel = signal<ChannelRef | null>(null);
  /** O servidor confirmou a abertura nesta conexão. */
  private readonly _ready = signal(false);
  private readonly _items = signal<readonly ChatItem[]>([]);
  private readonly _hasMore = signal(false);
  private readonly _loading = signal(false);
  private readonly _error = signal<string | null>(null);
  /** Quem está digitando: connectionId → nome e o timer que apaga o aviso. */
  private readonly _typing = signal<ReadonlyMap<string, { name: string; timer: number }>>(new Map());
  private readonly _unread = signal(0);
  private readonly _open = signal(false);
  private readonly _sound = signal(readBool('pq.chatSound', true));
  /** Muda quando alguém pede para mostrar o painel do chat (ícone de chat na lista de canais). */
  private readonly _revealRequest = signal(0);
  private seen = new Set<number>();
  private systemSeq = 0;
  private lastTypingSent = 0;
  /** Muda a cada abertura de chat: respostas atrasadas do chat anterior são ignoradas. */
  private generation = 0;

  readonly channel = this._channel.asReadonly();
  readonly ready = this._ready.asReadonly();
  readonly items = this._items.asReadonly();
  readonly hasMore = this._hasMore.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();
  readonly unread = this._unread.asReadonly();
  readonly open = this._open.asReadonly();
  readonly sound = this._sound.asReadonly();
  readonly revealRequest = this._revealRequest.asReadonly();
  /** "Ana está digitando…" (ou vazio). */
  readonly typingText = computed(() => {
    const names = [...this._typing().values()].map((t) => t.name);
    return names.length === 0 ? ''
      : names.length === 1 ? `${names[0]} está digitando…`
      : names.length === 2 ? `${names[0]} e ${names[1]} estão digitando…`
      : 'Várias pessoas estão digitando…';
  });

  constructor() {
    // Entrou numa chamada (ou trocou de canal nela): o chat passa a ser o do canal da chamada.
    const callChannelId = computed(() => (this.voice.inRoom() ? this.voice.channel()?.id ?? null : null));
    effect(() => {
      if (!callChannelId()) return;
      untracked(() => {
        const channel = this.voice.channel();
        if (channel) void this.openAsync(channel);
      });
    });

    this.signaling.setChatHandlers({
      chatMessage: (message) => { if (this._ready()) this.add(message); },
      userTyping: (id, name) => { if (this._ready()) this.onTyping(id, name); },
      channelDeleted: (channelId) => { if (this._channel()?.id === channelId) this.closeLocally(); },
      kicked: (_reason, _call, chat) => { if (chat) this.closeLocally(); }, // o servidor já fechou o chat
    });
    // Conexão nova (caiu e voltou): ela não está em grupo nenhum; reabre o mesmo chat.
    this.signaling.onRestored(() => {
      const channel = this._channel();
      if (channel) void this.openAsync(channel, true);
    });

    const subscription = this.voice.events.subscribe((event) => {
      switch (event.type) {
        case 'joined': this.system(`${event.name} entrou no canal`); break;
        case 'left': this.system(`${event.name} saiu do canal`); this.clearTyping(event.id); break;
        case 'stream-started': if (!event.self) this.system(`${event.name} começou a transmitir ${STREAM_LABELS[event.kind]}`); break;
        case 'stream-stopped': if (!event.self) this.system(`${event.name} parou de transmitir ${STREAM_LABELS[event.kind]}`); break;
      }
    });
    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.markRead(); });
  }

  /**
   * Abre o chat do canal (sem entrar na chamada) e carrega o histórico. Já aberto (ou abrindo), não
   * faz nada (a não ser com `force`, depois de reconectar). Se a abertura anterior falhou, tenta de novo.
   */
  async openAsync(channel: ChannelRef, force = false): Promise<void> {
    if (!force && this._channel()?.id === channel.id && (this._ready() || this._loading())) {
      if (this._channel()!.name !== channel.name) this._channel.set(channel);
      return;
    }

    this.reset();
    const generation = this.generation;
    this._channel.set(channel);
    this._loading.set(true);
    try {
      await this.signaling.ensureConnectedAsync();
      if (generation !== this.generation) return;
      await this.signaling.openChatAsync(channel.id);
    } catch (error) {
      if (generation !== this.generation) return;
      this._loading.set(false);
      this._error.set(`Não foi possível abrir o chat de #${channel.name}: ${errorMessage(error)}`);
      return;
    }
    if (generation !== this.generation) return; // trocou de canal no meio
    this._ready.set(true);
    this._loading.set(false);
    await this.loadOlderAsync();
  }

  /** Fecha o chat (saiu da tela do canal). A conexão continua ligada. */
  close(): void {
    if (!this._channel()) return;
    this.closeLocally();
    if (this.signaling.isConnected) this.signaling.closeChatAsync().catch(() => {});
  }

  /** Pede para a tela mostrar o painel do chat (na chamada, ele pode estar recolhido). */
  reveal(): void {
    this._revealRequest.update((n) => n + 1);
  }

  setOpen(open: boolean): void {
    this._open.set(open);
    if (open) this.markRead();
  }

  setSound(on: boolean): void {
    this._sound.set(on);
    writePref('pq.chatSound', on);
  }

  /** A pessoa está vendo o fim da lista: zera as não lidas. */
  markRead(): void {
    if (this._open() && !document.hidden) this._unread.set(0);
  }

  async sendAsync(text: string): Promise<boolean> {
    const value = text.trim();
    if (!value) return false;
    if (value.length > MAX_CHAT_LENGTH) {
      this._error.set(`A mensagem passou de ${MAX_CHAT_LENGTH} caracteres.`);
      return false;
    }
    this.lastTypingSent = 0;
    try {
      this.add(await this.signaling.sendChatMessageAsync(value));
      this._error.set(null);
      return true;
    } catch (error) {
      this._error.set(errorMessage(error));
      return false;
    }
  }

  /** Avisa que está digitando (no máximo a cada 3 s). */
  notifyTyping(): void {
    const now = Date.now();
    if (now - this.lastTypingSent < TYPING_SEND_MS) return;
    this.lastTypingSent = now;
    this.signaling.typingAsync().catch(() => {});
  }

  clearError(): void {
    this._error.set(null);
  }

  /** Busca a página anterior do histórico e põe no topo. */
  async loadOlderAsync(): Promise<void> {
    if (!this._ready() || this._loading()) return;
    const generation = this.generation;
    const oldest = this._items().find((i) => i.kind === 'message');
    this._loading.set(true);
    try {
      const page = await this.signaling.getChatHistoryAsync(oldest?.kind === 'message' ? oldest.id : null);
      if (generation !== this.generation) return;
      const fresh = page.messages.filter((m) => !this.seen.has(m.id));
      fresh.forEach((m) => this.seen.add(m.id));
      this._items.update((items) => [...fresh.map((m) => this.toItem(m)), ...items]);
      this._hasMore.set(page.hasMore);
    } catch (error) {
      if (generation === this.generation) this._error.set(`Não foi possível carregar o histórico: ${errorMessage(error)}`);
    } finally {
      if (generation === this.generation) this._loading.set(false);
    }
  }

  private closeLocally(): void {
    this.reset();
    this._channel.set(null);
  }

  private reset(): void {
    this.generation++;
    this._ready.set(false);
    this.seen = new Set();
    this._items.set([]);
    this._hasMore.set(false);
    this._loading.set(false);
    this._error.set(null);
    this._unread.set(0);
    for (const typing of this._typing().values()) clearTimeout(typing.timer);
    this._typing.set(new Map());
  }

  private add(message: ChatMessageDto): void {
    if (this.seen.has(message.id)) return;
    this.seen.add(message.id);
    const item = this.toItem(message);
    this._items.update((items) => [...items, item]);
    if (message.authorConnectionId) this.clearTyping(message.authorConnectionId);
    if (item.kind === 'message' && !item.mine) {
      const unseen = !this._open() || document.hidden;
      if (unseen) {
        this._unread.update((n) => n + 1);
        if (this._sound()) playMessageSound();
      }
    }
  }

  /** Linha de sistema da chamada ("Ana entrou"): só se o chat aberto é o do canal da chamada. */
  private system(text: string): void {
    if (!this._ready() || !this.voice.inRoom() || this.voice.channel()?.id !== this._channel()?.id) return;
    this._items.update((items) => [...items, { kind: 'system', key: `s${++this.systemSeq}`, text, sentAt: new Date() }]);
  }

  private toItem(message: ChatMessageDto): ChatItem {
    return {
      kind: 'message',
      key: `m${message.id}`,
      id: message.id,
      author: message.authorName,
      text: message.text,
      sentAt: new Date(message.sentAt),
      mine: message.authorConnectionId !== null && message.authorConnectionId === this.signaling.connectionId,
    };
  }

  private onTyping(connectionId: string, name: string): void {
    const typing = new Map(this._typing());
    clearTimeout(typing.get(connectionId)?.timer);
    typing.set(connectionId, { name, timer: window.setTimeout(() => this.clearTyping(connectionId), TYPING_SHOW_MS) });
    this._typing.set(typing);
  }

  private clearTyping(connectionId: string): void {
    const typing = this._typing();
    if (!typing.has(connectionId)) return;
    clearTimeout(typing.get(connectionId)!.timer);
    const next = new Map(typing);
    next.delete(connectionId);
    this._typing.set(next);
  }
}

/** Bipe curto para mensagem fora da vista (sem arquivo de áudio). */
function playMessageSound(): void {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
    osc.onended = () => void ctx.close();
  } catch { /* sem áudio */ }
}
