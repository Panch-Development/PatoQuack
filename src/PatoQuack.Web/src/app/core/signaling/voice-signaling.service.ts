import { Injectable, effect, inject } from '@angular/core';
import { Router } from '@angular/router';
import * as signalR from '@microsoft/signalr';
import { AuthStore } from '../auth/auth.store';
import { VOICE_CONFIG } from '../config/voice.config';
import { StreamKind } from '../media/quality';
import {
  ChatClientHandlers, ChatHistoryDto, ChatMessageDto, JoinChannelResultDto, SessionDescriptionDto, SignalingChannel,
  VoiceClientHandlers,
} from './voice.models';

const RETRY_FIRST_MS = 3000;
const RETRY_MAX_MS = 30000;

/**
 * Camada fina sobre o HubConnection do SignalR. Concentra os nomes dos métodos e eventos do
 * VoiceHub num lugar só; o resto do app não conhece o SignalR.
 *
 * A conexão não pertence à chamada: é por ela que chega o chat, que dá para ler sem entrar na voz.
 * Quem precisa dela chama {@link ensureConnectedAsync}; depois disso ela fica ligada (com
 * reconexão automática e, se o SignalR desistir, novas tentativas espaçadas) até o logout.
 */
@Injectable({ providedIn: 'root' })
export class VoiceSignalingService implements SignalingChannel {
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly connection = new signalR.HubConnectionBuilder()
    .withUrl(inject(VOICE_CONFIG).hubUrl)
    .withAutomaticReconnect()
    .configureLogging(signalR.LogLevel.Warning)
    .build();

  /** Alguém pediu a conexão e ninguém a desligou de propósito (logout): manter ligada. */
  private wanted = false;
  /** A página foi para o segundo plano do histórico (bfcache): sem novas tentativas até voltar. */
  private suspended = false;
  private starting: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private retryTimer = 0;
  private retryDelay = RETRY_FIRST_MS;
  private readonly restoredCallbacks: Array<() => void> = [];
  private reconnectWaiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];

  constructor() {
    this.connection.onreconnected(() => {
      this.settleWaiters();
      this.notifyRestored();
    });
    this.connection.onclose((error) => {
      this.settleWaiters(error ?? new Error('Conexão com o servidor encerrada.'));
      // A reconexão automática desistiu (ou o servidor fechou): continua tentando, mais espaçado.
      if (this.wanted && !this.suspended) this.scheduleRetry();
    });

    // Logout ou sessão expirada: a conexão é da conta antiga, desliga.
    effect(() => {
      if (!this.auth.isLoggedIn()) void this.disconnectAsync();
    });

    window.addEventListener('pagehide', () => {
      this.suspended = true;
      clearTimeout(this.retryTimer);
      void this.stopConnectionAsync();
    });
    // Voltou do bfcache (botão voltar): religa e avisa quem precisa reabrir o que tinha aberto.
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted || !this.wanted) return;
      this.suspended = false;
      void this.ensureConnectedAsync().then(() => this.notifyRestored(), () => this.scheduleRetry());
    });
  }

  get connectionId(): string | null {
    return this.connection.connectionId;
  }

  get isConnected(): boolean {
    return this.connection.state === signalR.HubConnectionState.Connected;
  }

  setHandlers(handlers: VoiceClientHandlers): void {
    this.connection.on('UserJoined', handlers.userJoined);
    this.connection.on('UserLeft', handlers.userLeft);
    this.connection.on('UserMuted', handlers.userMuted);
    this.connection.on('StreamStarted', handlers.streamStarted);
    this.connection.on('StreamStopped', handlers.streamStopped);
    this.connection.on('ChannelDeleted', handlers.channelDeleted);
    this.connection.on('ViewerChanged', handlers.viewerChanged);
    this.connection.on('Kicked', handlers.kicked);
    this.connection.on('ReceiveOffer', handlers.receiveOffer);
    this.connection.on('ReceiveAnswer', handlers.receiveAnswer);
    this.connection.on('ReceiveIceCandidate', handlers.receiveIceCandidate);
  }

  /** Eventos do chat. ChannelDeleted e Kicked também chegam aqui (o SignalR aceita vários ouvintes). */
  setChatHandlers(handlers: ChatClientHandlers): void {
    this.connection.on('ChatMessage', handlers.chatMessage);
    this.connection.on('UserTyping', handlers.userTyping);
    this.connection.on('ChannelDeleted', handlers.channelDeleted);
    this.connection.on('Kicked', handlers.kicked);
  }

  /** Reconexão automática em andamento (o servidor já nos tirou da chamada). Só a chamada usa. */
  onReconnecting(callback: (error?: Error) => void): void { this.connection.onreconnecting(callback); }
  /** A reconexão automática deu certo (conexão nova, sem chamada). Só a chamada usa. */
  onReconnected(callback: (connectionId?: string) => void): void { this.connection.onreconnected(callback); }
  /** A conexão fechou (a reconexão automática desistiu, ou logout). */
  onClose(callback: (error?: Error) => void): void { this.connection.onclose(callback); }

  /**
   * Há de novo uma conexão depois de perdê-la: pela reconexão automática, por uma nova tentativa
   * depois que ela desistiu, ou ao voltar do bfcache. A conexão é outra (outro connectionId) e não
   * está em grupo nenhum: quem tinha algo aberto (o chat) precisa abrir de novo.
   */
  onRestored(callback: () => void): void {
    this.restoredCallbacks.push(callback);
  }

  /** Liga a conexão se ainda não estiver ligada (chamadas simultâneas esperam a mesma). */
  async ensureConnectedAsync(): Promise<void> {
    this.wanted = true;
    this.suspended = false;
    clearTimeout(this.retryTimer);
    if (this.stopping) await this.stopping;

    switch (this.connection.state) {
      case signalR.HubConnectionState.Connected:
        return;
      case signalR.HubConnectionState.Reconnecting:
        return new Promise((resolve, reject) => this.reconnectWaiters.push({ resolve, reject }));
    }

    this.starting ??= this.connection.start().finally(() => { this.starting = null; });
    try {
      await this.starting;
      this.retryDelay = RETRY_FIRST_MS;
    } catch (error) {
      if (isUnauthorized(error)) this.sessionExpired();
      // Falha ao ligar (servidor fora, rede): o SignalR não chama onclose nesse caso, então a nova
      // tentativa é agendada aqui. Quando der certo, quem tinha algo aberto é avisado (onRestored).
      else if (this.wanted && !this.suspended) this.scheduleRetry();
      throw error;
    }
  }

  /** Entra no canal com o usuário da sessão (o nome vem da conta). */
  joinChannelAsync(channelId: string): Promise<JoinChannelResultDto> {
    return this.connection.invoke<JoinChannelResultDto>('JoinChannel', channelId);
  }

  leaveChannelAsync(): Promise<void> { return this.connection.invoke('LeaveChannel'); }
  setMutedAsync(muted: boolean): Promise<void> { return this.connection.invoke('SetMuted', muted); }
  startStreamAsync(kind: StreamKind): Promise<void> { return this.connection.invoke('StartStream', kind); }
  stopStreamAsync(kind: StreamKind): Promise<void> { return this.connection.invoke('StopStream', kind); }
  /** Avisa `streamerId` que começamos (true) ou paramos (false) de assistir (câmera e tela juntas). */
  watchStreamAsync(streamerId: string, watching: boolean): Promise<void> {
    return this.connection.invoke('WatchStream', streamerId, watching);
  }

  /** Passa a ler o chat do canal (deixando o anterior). Não precisa estar na chamada. */
  openChatAsync(channelId: string): Promise<void> { return this.connection.invoke('OpenChat', channelId); }
  closeChatAsync(): Promise<void> { return this.connection.invoke('CloseChat'); }

  sendChatMessageAsync(text: string): Promise<ChatMessageDto> {
    return this.connection.invoke<ChatMessageDto>('SendChatMessage', text);
  }

  /** Página do histórico do chat aberto: as mais recentes antes de `beforeId` (ou as mais recentes, se null). */
  getChatHistoryAsync(beforeId: number | null): Promise<ChatHistoryDto> {
    return this.connection.invoke<ChatHistoryDto>('GetChatHistory', beforeId);
  }

  typingAsync(): Promise<void> { return this.connection.invoke('Typing'); }

  sendOffer(targetId: string, offer: RTCSessionDescriptionInit): Promise<void> {
    return this.connection.invoke('SendOffer', targetId, toDescription(offer));
  }

  sendAnswer(targetId: string, answer: RTCSessionDescriptionInit): Promise<void> {
    return this.connection.invoke('SendAnswer', targetId, toDescription(answer));
  }

  sendIceCandidate(targetId: string, candidate: RTCIceCandidateInit): Promise<void> {
    return this.connection.invoke('SendIceCandidate', targetId, candidate);
  }

  /** Desliga de propósito (logout): sem novas tentativas até alguém pedir a conexão de novo. */
  private async disconnectAsync(): Promise<void> {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    await this.stopConnectionAsync();
  }

  private stopConnectionAsync(): Promise<void> {
    if (this.connection.state === signalR.HubConnectionState.Disconnected) return Promise.resolve();
    this.stopping ??= this.connection.stop().catch(() => {}).finally(() => { this.stopping = null; });
    return this.stopping;
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    const delay = this.retryDelay;
    this.retryDelay = Math.min(delay * 2, RETRY_MAX_MS);
    this.retryTimer = window.setTimeout(async () => {
      if (!this.wanted || this.suspended) return;
      try {
        await this.ensureConnectedAsync();
        this.notifyRestored();
      } catch {
        // ensureConnectedAsync já agendou a próxima tentativa (ou a sessão acabou).
      }
    }, delay);
  }

  private notifyRestored(): void {
    for (const callback of this.restoredCallbacks) callback();
  }

  private settleWaiters(error?: Error): void {
    const waiters = this.reconnectWaiters;
    this.reconnectWaiters = [];
    for (const waiter of waiters) {
      if (error) waiter.reject(error);
      else waiter.resolve();
    }
  }

  /** A negociação respondeu 401: a sessão acabou no servidor (como no interceptor da API). */
  private sessionExpired(): void {
    this.wanted = false;
    this.auth.clearSession();
    void this.router.navigate(['/entrar'], { queryParams: { voltar: this.router.url } });
  }
}

function isUnauthorized(error: unknown): boolean {
  return /\b401\b|Unauthorized/.test(String((error as Error | undefined)?.message ?? error));
}

// RTCSessionDescription não serializa bem em todos os navegadores; mandamos só o necessário.
function toDescription(description: RTCSessionDescriptionInit): SessionDescriptionDto {
  return { type: description.type, sdp: description.sdp ?? '' };
}
