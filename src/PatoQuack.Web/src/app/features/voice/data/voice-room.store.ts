import { Injectable, computed, inject, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { VOICE_CONFIG } from '../../../core/config/voice.config';
import { canPickSpeaker, isMissingDevice, saveDevice, savedDevice, withDevice } from '../../../core/media/devices';
import { readBool, readNumber, writePref } from '../../../core/media/preferences';
import {
  CodecChoice, StreamKind, VideoQuality, constraintsFor, loadQuality, loadUploadBudget, normalizeQuality,
  perViewerBitrates, pickVideoCodec, qualityLabel, saveQuality, saveUploadBudget,
} from '../../../core/media/quality';
import { MeshVoiceSession, PeerStats, PerKind, VIDEO_KINDS } from '../../../core/rtc/mesh-voice-session';
import { SpeakingDetector } from '../../../core/rtc/speaking-detector';
import { VoiceSignalingService } from '../../../core/signaling/voice-signaling.service';
import { ParticipantDto } from '../../../core/signaling/voice.models';
import { errorMessage, errorName } from '../../../core/util/error-message';
import { StatusLevel } from '../../../shared/ui';
import {
  ChannelRef, PreviewRequest, RoomParticipant, StatusEntry, StreamView, Streamer, VoiceEvent, VoicePhase,
} from './voice-room.models';

export const LOCAL_ID = 'local';
const MAX_LOG_ENTRIES = 50;
export const STREAM_LABELS: Record<StreamKind, string> = { screen: 'a tela', camera: 'a câmera' };

/** Chave do bloco de transmissão de alguém no palco. */
export const streamKey = (connectionId: string) => `stream:${connectionId}`;

const NO_VIDEO: PerKind<null> = { camera: null, screen: null };

/**
 * Estado e orquestração da voz: microfone, sinalização, malha WebRTC, participantes,
 * transmissão (com assistir sob demanda) e dispositivos no canal atual. Os componentes só leem
 * os signals e chamam os métodos *Async.
 */
@Injectable({ providedIn: 'root' })
export class VoiceRoomStore {
  private readonly config = inject(VOICE_CONFIG);
  private readonly signaling = inject(VoiceSignalingService);
  private readonly auth = inject(AuthStore);

  // ---- estado da chamada -------------------------------------------------
  private readonly _phase = signal<VoicePhase>('idle');
  private readonly _channel = signal<ChannelRef | null>(null);
  /** Último canal que o servidor avisou que foi excluído (para a lista de canais se atualizar). */
  private readonly _deletedChannelId = signal<string | null>(null);
  /** O servidor nos tirou da chamada (motivo), para a tela reagir. */
  private readonly _kicked = signal<{ reason: string; at: number } | null>(null);
  private readonly _name = signal('');
  private readonly _muted = signal(false);
  private readonly _deafened = signal(false);
  private mutedBeforeDeafen = false;
  private readonly _joinedAt = signal<number | null>(null);
  private readonly _participants = signal<ReadonlyMap<string, RoomParticipant>>(new Map());
  private readonly _status = signal<StatusEntry | null>(null);
  private readonly _log = signal<readonly StatusEntry[]>([]);
  private logSeq = 0;

  // ---- transmissão -----------------------------------------------------
  /**
   * Quem transmite no canal e o quê, por connectionId (nós também). Várias pessoas podem
   * transmitir ao mesmo tempo, cada uma com câmera e/ou tela.
   */
  private readonly _streams = signal<ReadonlyMap<string, Streamer>>(new Map());
  /** O que estamos transmitindo, por tipo. */
  private readonly _localVideo = signal<PerKind<MediaStream | null>>(NO_VIDEO);
  private readonly _starting = signal<PerKind<boolean>>({ camera: false, screen: false });
  private readonly _remoteVideo = signal<ReadonlyMap<string, PerKind<MediaStreamTrack | null>>>(new Map());
  /** Quem assiste: de quem estamos recebendo vídeo (só chega vídeo de quem escolhemos assistir). */
  private readonly _watching = signal<ReadonlySet<string>>(new Set());
  /** Quem transmite: connectionIds de quem está nos assistindo (só eles recebem vídeo). */
  private readonly _viewers = signal<ReadonlySet<string>>(new Set());
  private readonly _preview = signal<PreviewRequest | null>(null);
  private previewResolve: ((media: MediaStream | null) => void) | null = null;
  /**
   * Durante a entrada no canal: transmissões (id:tipo) que mudaram por evento antes da resposta do
   * JoinChannel. A resposta é um retrato anterior a esses eventos e não pode desfazê-los.
   */
  private streamEventsDuringJoin: Set<string> | null = null;

  // ---- palco (quem está fora da tela da chamada pede e vê o bloco ampliado) ----
  /** Pedido para ampliar um bloco no palco (ex.: "Assistir" no cartão da lista de participantes). */
  private readonly _focusRequest = signal<{ key: string; seq: number } | null>(null);
  private focusSeq = 0;
  /** Bloco ampliado no palco agora (a tela da chamada informa). */
  private readonly _stageFocus = signal<string | null>(null);

  // ---- preferências ------------------------------------------------------
  private readonly _autoWatch = signal(readBool('pq.autoWatch', false));
  private readonly _quality = signal<Record<StreamKind, VideoQuality>>({ camera: loadQuality('camera'), screen: loadQuality('screen') });
  private readonly _uploadBudget = signal(loadUploadBudget());
  private readonly _alwaysPreview = signal<Record<StreamKind, boolean>>({
    camera: readBool('pq.preview.camera', true),
    screen: readBool('pq.preview.screen', true),
  });
  private readonly _cameraId = signal<string | null>(savedDevice('videoinput'));
  private readonly _micId = signal<string | null>(savedDevice('audioinput'));
  private readonly _speakerId = signal<string | null>(savedDevice('audiooutput'));
  private readonly _outputVolume = signal(readNumber('pq.volume', 1, 0, 1));

  private localStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private speaking: SpeakingDetector | null = null;
  private session: MeshVoiceSession | null = null;
  /** Codec de vídeo preferido (H.264 se houver codificador por hardware); decidido uma vez. */
  private readonly codecChoice: Promise<CodecChoice> = pickVideoCodec();
  private readonly _codec = signal<CodecChoice | null>(null);

  /** Entradas, saídas e transmissões — para as linhas de sistema do chat e outras telas. */
  readonly events = new Subject<VoiceEvent>();

  readonly phase = this._phase.asReadonly();
  readonly channel = this._channel.asReadonly();
  readonly deletedChannelId = this._deletedChannelId.asReadonly();
  readonly kicked = this._kicked.asReadonly();
  readonly muted = this._muted.asReadonly();
  readonly deafened = this._deafened.asReadonly();
  readonly joinedAt = this._joinedAt.asReadonly();
  readonly streamers = computed(() => [...this._streams().values()]);
  readonly focusRequest = this._focusRequest.asReadonly();
  readonly stageFocus = this._stageFocus.asReadonly();
  readonly watching = this._watching.asReadonly();
  readonly preview = this._preview.asReadonly();
  readonly autoWatch = this._autoWatch.asReadonly();
  readonly quality = this._quality.asReadonly();
  readonly uploadBudget = this._uploadBudget.asReadonly();
  readonly alwaysPreview = this._alwaysPreview.asReadonly();
  readonly cameraId = this._cameraId.asReadonly();
  readonly speakerId = this._speakerId.asReadonly();
  readonly outputVolume = this._outputVolume.asReadonly();
  readonly codec = this._codec.asReadonly();
  readonly status = this._status.asReadonly();
  readonly log = this._log.asReadonly();
  readonly canPickSpeaker = canPickSpeaker;

  readonly inRoom = computed(() => this._phase() === 'in-room');
  readonly participants = computed(() => [...this._participants().values()]);
  readonly viewerCount = computed(() => this._viewers().size);
  /** O que estamos transmitindo (câmera e/ou tela). */
  readonly localKinds = computed<PerKind<boolean>>(() => {
    const video = this._localVideo();
    return { camera: video.camera !== null, screen: video.screen !== null };
  });
  readonly isStreaming = computed(() => this.localKinds().camera || this.localKinds().screen);
  /** Capturando (seletor do navegador ou prévia) para começar a transmitir, por tipo. */
  readonly startingKinds = this._starting.asReadonly();
  /** Limite de envio por pessoa de cada vídeo no ar (o teto de upload dividido entre quem assiste). */
  readonly streamBitrates = computed(() => {
    const kinds = this.localKinds();
    const quality = this._quality();
    return perViewerBitrates(
      { camera: kinds.camera ? quality.camera : null, screen: kinds.screen ? quality.screen : null },
      this._viewers().size, this._uploadBudget());
  });
  /**
   * Um bloco por transmissor, para o palco: a nossa prévia, ou o vídeo recebido de quem
   * transmite — só se estivermos assistindo (sem assistir, nenhum vídeo chega).
   */
  readonly streamViews = computed<StreamView[]>(() => {
    const self = this.signaling.connectionId;
    const local = this._localVideo();
    const watching = this._watching();
    const remote = this._remoteVideo();
    return this.streamers().map((streamer) => {
      const isLocal = streamer.id === self;
      const watched = isLocal || watching.has(streamer.id);
      let camera: MediaStream | null = null;
      let screen: MediaStream | null = null;
      if (isLocal) {
        camera = local.camera;
        screen = local.screen;
      } else if (watched) {
        const tracks = remote.get(streamer.id);
        camera = streamer.camera && tracks?.camera ? new MediaStream([tracks.camera]) : null;
        screen = streamer.screen && tracks?.screen ? new MediaStream([tracks.screen]) : null;
      }
      return {
        ...streamer,
        key: streamKey(streamer.id),
        local: isLocal,
        participantId: isLocal ? LOCAL_ID : streamer.id,
        watching: watched,
        main: screen ?? camera,
        overlay: screen && camera ? camera : null,
      };
    });
  });

  constructor() {
    void this.codecChoice.then((choice) => this._codec.set(choice));
    this.registerSignalingHandlers();
  }

  get connectionId(): string | null {
    return this.signaling.connectionId;
  }

  /** Nome de quem está na chamada pelo connectionId do servidor (ou o nosso). */
  nameOfConnection(connectionId: string): string | null {
    if (connectionId === this.signaling.connectionId) return this._name();
    return this._participants().get(connectionId)?.name ?? null;
  }

  // ---- entrar e sair -----------------------------------------------------

  /** Entra no canal: pede o microfone e conecta. Precisa vir de um clique (Safari/AudioContext). */
  async joinAsync(channel: ChannelRef): Promise<void> {
    const name = this.auth.user()?.name;
    if (!name || this._phase() !== 'idle') return;

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      this.setStatus('O microfone só funciona em HTTPS ou em http://localhost. Abra a página por um desses endereços.', 'error');
      return;
    }

    // O AudioContext precisa nascer ANTES de qualquer await: o Safari só considera o clique
    // como gesto do usuário de forma síncrona. Depois do await, resume() pode ficar travado.
    const audioContext = new AudioContext();
    audioContext.resume().catch(() => {});

    this._phase.set('joining');
    this.setStatus('Pedindo acesso ao microfone…');

    try {
      this.localStream = await this.captureMicAsync();
    } catch (error) {
      this._phase.set('idle');
      audioContext.close().catch(() => {});
      const reason = errorName(error) === 'NotAllowedError'
        ? 'permissão negada. Libere o microfone nas configurações do site.'
        : errorName(error) === 'NotFoundError' ? 'nenhum microfone encontrado.' : errorMessage(error);
      this.setStatus(`Não foi possível usar o microfone: ${reason}`, 'error');
      return;
    }

    this.watchMicEnded(this.localStream);
    this.audioContext = audioContext;
    this.speaking = new SpeakingDetector(audioContext, this.config.speakingThreshold, this.config.speakingHoldMs,
      (id, speaking) => this.patchParticipant(id, { speaking }));

    this._name.set(name);
    this._channel.set(channel);
    this._muted.set(false);
    this._deafened.set(false);
    this._phase.set('in-room');
    this._joinedAt.set(Date.now());

    this.upsertParticipant(LOCAL_ID, { name, muted: false, connection: 'local', isLocal: true });
    this.speaking.watch(LOCAL_ID, this.localStream);

    try {
      this.setStatus('Conectando ao servidor…');
      await this.signaling.ensureConnectedAsync();
      await this.enterRoomAsync();
    } catch (error) {
      this.setStatus(`Não foi possível entrar: ${errorMessage(error)}`, 'error');
      await this.leaveAsync(false);
    }
  }

  async leaveAsync(notifyServer = true): Promise<void> {
    const wasInRoom = this.inRoom();
    this._phase.set('idle');
    this.cancelPreview(); // prévia aberta: encerra a captura sem transmitir

    if (notifyServer && this.signaling.isConnected) {
      try { await this.signaling.leaveChannelAsync(); } catch { /* vamos desconectar de qualquer jeito */ }
    }

    await this.resetSessionAsync();
    this.removeParticipant(LOCAL_ID);
    this.speaking?.stop();
    this.speaking = null;
    this.localStream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.localStream = null;
    await this.audioContext?.close().catch(() => {});
    this.audioContext = null;
    this._deafened.set(false);
    this._joinedAt.set(null);
    // A conexão continua ligada: o chat do canal segue aberto fora da chamada.

    this._channel.set(null);
    if (wasInRoom && notifyServer) this.setStatus('Você saiu do canal.');
  }

  /**
   * Troca de canal sem soltar o microfone: sai do canal atual no servidor e entra no novo com a
   * mesma conexão. Não precisa de outro clique, porque o AudioContext já existe.
   */
  async switchChannelAsync(channel: ChannelRef): Promise<void> {
    if (!this.inRoom() || this._channel()?.id === channel.id) return;

    // Marca o canal novo antes de sair do antigo, para a tela já mostrar o destino.
    this._channel.set(channel);
    this._joinedAt.set(Date.now());
    try { await this.signaling.leaveChannelAsync(); } catch { /* a conexão pode ter caído; o enterRoomAsync trata */ }
    try {
      await this.enterRoomAsync();
    } catch (error) {
      this.setStatus(`Não foi possível entrar em #${channel.name}: ${errorMessage(error)}`, 'error');
      await this.leaveAsync(false);
    }
  }

  // ---- microfone, áudio e dispositivos -------------------------------------

  /** Botão de mute. Com o áudio desativado, desmutar também reativa o áudio (como no Discord). */
  async toggleMuteAsync(): Promise<void> {
    if (!this.localStream) return;
    if (this._deafened()) {
      await this.setDeafenedAsync(false, false);
      await this.setMutedAsync(false);
    } else {
      await this.setMutedAsync(!this._muted());
    }
  }

  async setMutedAsync(muted: boolean): Promise<void> {
    if (!this.localStream || this._muted() === muted) return;
    this._muted.set(muted);
    // enabled=false manda silêncio sem renegociar a conexão.
    this.localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    this.patchParticipant(LOCAL_ID, { muted });

    try {
      await this.signaling.setMutedAsync(muted);
    } catch (error) {
      this.addLog(`Não foi possível avisar a sala sobre o mute: ${errorMessage(error)}`, 'warn');
    }
  }

  /**
   * "Desativar áudio": silencia todo mundo e muta o microfone. Só local: a sala vê você como
   * "mutado" (pelo aviso de mute que já existe).
   */
  async setDeafenedAsync(deafened: boolean, restoreMute = true): Promise<void> {
    if (this._deafened() === deafened || !this.inRoom()) return;
    this._deafened.set(deafened);
    if (deafened) {
      this.mutedBeforeDeafen = this._muted();
      await this.setMutedAsync(true);
    } else if (restoreMute) {
      await this.setMutedAsync(this.mutedBeforeDeafen);
    }
    this.setStatus(deafened ? 'Áudio desativado: você não ouve ninguém e está mutado.' : 'Áudio reativado.');
  }

  /** Troca o microfone durante a chamada (sem renegociar), mantendo o mute e o indicador de fala. */
  async selectMicAsync(deviceId: string | null, announce = true): Promise<void> {
    this._micId.set(deviceId || null);
    saveDevice('audioinput', this._micId());
    if (!this.localStream) return;

    let stream: MediaStream;
    try {
      stream = await this.captureMicAsync();
    } catch (error) {
      this.setStatus(`Não foi possível usar esse microfone: ${errorMessage(error)}`, 'error');
      return;
    }
    if (!this.inRoom() || !this.localStream) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const old = this.localStream;
    stream.getAudioTracks().forEach((t) => { t.enabled = !this._muted(); });
    this.watchMicEnded(stream);
    this.localStream = stream;
    await this.session?.replaceAudioTrackAsync(stream);
    this.speaking?.watch(LOCAL_ID, stream);
    old.getTracks().forEach((t) => { t.onended = null; t.stop(); });

    const label = stream.getAudioTracks()[0]?.label;
    this.setStatus(announce
      ? (label ? `Microfone: ${label}` : 'Microfone trocado.')
      : (label ? `Usando o microfone: ${label}` : 'Usando o microfone padrão.'));
  }

  /** Microfone em uso agora (para marcar no menu). */
  currentMicId(): string | null {
    return this.localStream?.getAudioTracks()[0]?.getSettings().deviceId ?? this._micId();
  }

  selectSpeaker(deviceId: string | null): void {
    this._speakerId.set(deviceId || null);
    saveDevice('audiooutput', this._speakerId());
  }

  setOutputVolume(volume: number): void {
    const value = Math.min(1, Math.max(0, volume));
    this._outputVolume.set(value);
    writePref('pq.volume', value);
  }

  /**
   * Analisador do microfone atual para o medidor de nível (só enquanto o menu está aberto).
   * Devolve null fora da chamada; chame o `dispose` ao fechar.
   */
  createMicAnalyser(): { analyser: AnalyserNode; dispose: () => void } | null {
    if (!this.audioContext || !this.localStream) return null;
    const source = this.audioContext.createMediaStreamSource(this.localStream);
    const analyser = this.audioContext.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    return { analyser, dispose: () => source.disconnect() };
  }

  /** O navegador bloqueou o autoplay do áudio de alguém. */
  reportPlaybackBlocked(): void {
    this.setStatus('O navegador bloqueou a reprodução de áudio. Clique na página para liberar.', 'warn');
  }

  // ---- transmissão -----------------------------------------------------

  /** Botões de câmera/tela: ligam a transmissão daquele tipo ou, se já está no ar, desligam. */
  async toggleStreamAsync(kind: StreamKind): Promise<void> {
    if (this._localVideo()[kind]) await this.stopStreamAsync(kind);
    else await this.startStreamAsync(kind);
  }

  /** Começa a transmitir a câmera ou a tela (a outra pode já estar no ar). */
  async startStreamAsync(kind: StreamKind): Promise<void> {
    if (!this.session || this._localVideo()[kind] || this._starting()[kind]) return;

    this.setStarting(kind, true);
    let media: MediaStream | null;
    try {
      // Pede a mídia primeiro (o seletor precisa do clique); só depois avisa o servidor, para não
      // anunciar à sala uma transmissão que o usuário cancelou no seletor.
      media = await this.captureVideoAsync(kind);
    } catch (error) {
      this.setStarting(kind, false);
      if (errorName(error) !== 'NotAllowedError' && errorName(error) !== 'AbortError') {
        this.setStatus(`Não foi possível capturar ${STREAM_LABELS[kind]}: ${errorMessage(error)}`, 'error');
      }
      return;
    }

    if (this._alwaysPreview()[kind]) {
      // Nada vai para a sala enquanto a prévia está aberta; cancelar encerra a captura. Uma prévia
      // só por vez: se a do outro tipo ainda está aberta (dois cliques seguidos), ela é cancelada.
      this.cancelPreview();
      media = await new Promise<MediaStream | null>((resolve) => {
        this.previewResolve = resolve;
        this._preview.set({ kind, media: media! });
      });
      if (!media) {
        this.setStarting(kind, false);
        return;
      }
      if (!this.inRoom() || !this.session) {
        media.getTracks().forEach((t) => t.stop());
        this.setStarting(kind, false);
        return;
      }
    }

    const [track] = media.getVideoTracks();
    track.contentHint = kind === 'screen' ? 'detail' : 'motion';

    try {
      await this.signaling.startStreamAsync(kind);
    } catch (error) {
      media.getTracks().forEach((t) => t.stop());
      this.setStarting(kind, false);
      this.setStatus(`Não foi possível transmitir: ${errorMessage(error)}`, 'error');
      return;
    }

    this.setStarting(kind, false);
    if (!this.inRoom() || !this.session) {
      // Saímos da sala enquanto o servidor respondia.
      media.getTracks().forEach((t) => t.stop());
      return;
    }

    this._localVideo.update((video) => ({ ...video, [kind]: media }));
    // "Parar compartilhamento" na barra do navegador (ou a câmera desconectada) também encerra.
    track.onended = () => void this.stopStreamAsync(kind);
    // StreamStarted também chega para nós; marcamos já para a prévia aparecer sem esperar.
    this.setStream(this.signaling.connectionId!, this._name(), kind, true);
    await this.applyStreamBitrateAsync();
    await this.session.setVideoTrackAsync(kind, track);
    this.setStatus(`Você está transmitindo ${STREAM_LABELS[kind]}.`);
  }

  /** Para de transmitir a câmera ou a tela (a outra continua no ar). */
  async stopStreamAsync(kind: StreamKind, notifyServer = true): Promise<void> {
    const media = this._localVideo()[kind];
    if (!media) return;
    this._localVideo.update((video) => ({ ...video, [kind]: null }));

    for (const t of media.getTracks()) {
      t.onended = null;
      t.stop();
    }
    await this.session?.setVideoTrackAsync(kind, null);
    const self = this.signaling.connectionId;
    if (self) this.setStream(self, this._name(), kind, false);
    if (!this.isStreaming()) {
      // Próxima transmissão começa sem ninguém assistindo (cada pessoa escolhe de novo).
      await this.session?.clearVideoViewersAsync();
      this._viewers.set(new Set());
    } else {
      await this.applyStreamBitrateAsync(); // o que sobrou fica com o upload todo
    }

    if (notifyServer && this.signaling.isConnected) {
      try {
        await this.signaling.stopStreamAsync(kind);
      } catch (error) {
        this.addLog(`Não foi possível avisar a sala do fim da transmissão: ${errorMessage(error)}`, 'warn');
      }
    }
  }

  /** Para tudo o que estamos transmitindo. */
  async stopAllStreamsAsync(notifyServer = true): Promise<void> {
    for (const kind of VIDEO_KINDS) await this.stopStreamAsync(kind, notifyServer);
  }

  /**
   * Começa/para de assistir a transmissão de alguém (câmera e tela juntas). Quem transmite só
   * envia (e codifica) vídeo para quem avisou que está assistindo.
   */
  async setWatchingAsync(streamerId: string, watching: boolean): Promise<void> {
    if (!this._streams().has(streamerId) || streamerId === this.signaling.connectionId) return;
    if (this._watching().has(streamerId) === watching) return;
    this.setWatchingLocal(streamerId, watching);
    try {
      await this.signaling.watchStreamAsync(streamerId, watching);
    } catch (error) {
      this.setStatus(`Não foi possível ${watching ? 'começar a assistir' : 'parar de assistir'}: ${errorMessage(error)}`, 'warn');
    }
  }

  /** Começa a assistir (se não for a nossa) e pede para o palco ampliar o bloco dessa pessoa. */
  async watchAndFocusAsync(streamerId: string): Promise<void> {
    if (!this._streams().has(streamerId)) return;
    this._focusRequest.set({ key: streamKey(streamerId), seq: ++this.focusSeq });
    await this.setWatchingAsync(streamerId, true);
  }

  /** A tela da chamada informa qual bloco está ampliado (null = grade). */
  setStageFocus(key: string | null): void {
    this._stageFocus.set(key);
  }

  isWatching(streamerId: string): boolean {
    return this._watching().has(streamerId);
  }

  setAutoWatch(on: boolean): void {
    this._autoWatch.set(on);
    writePref('pq.autoWatch', on);
    if (!on) return;
    for (const streamer of this.streamers()) void this.setWatchingAsync(streamer.id, true);
  }

  /** "Alterar a transmissão": abre o seletor de novo e troca a tela sem parar a transmissão. */
  async changeScreenAsync(): Promise<void> {
    if (!this._localVideo().screen) return;
    let media: MediaStream;
    try {
      media = await this.captureVideoAsync('screen');
    } catch (error) {
      if (errorName(error) !== 'NotAllowedError' && errorName(error) !== 'AbortError') {
        this.setStatus(`Não foi possível trocar a tela: ${errorMessage(error)}`, 'error');
      }
      return; // cancelou o seletor: segue transmitindo a tela anterior
    }
    if (!this._localVideo().screen) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    await this.replaceLocalVideoAsync(media, 'screen');
    this.setStatus('Transmissão alterada.');
  }

  /** Câmera escolhida no menu. Se já estamos transmitindo a câmera, troca na hora. */
  async selectCameraAsync(deviceId: string | null): Promise<void> {
    this._cameraId.set(deviceId || null);
    saveDevice('videoinput', this._cameraId());
    if (!this._localVideo().camera) return;
    try {
      let media: MediaStream;
      try {
        media = await this.captureVideoAsync('camera');
      } catch (error) {
        // Em muitos celulares só uma câmera pode ficar aberta: solta a atual e tenta de novo.
        if (errorName(error) !== 'NotReadableError') throw error;
        this._localVideo().camera?.getVideoTracks().forEach((t) => { t.onended = null; t.stop(); });
        media = await this.captureVideoAsync('camera');
      }
      if (!this._localVideo().camera) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      await this.replaceLocalVideoAsync(media, 'camera');
      this.setStatus('Câmera trocada.');
    } catch (error) {
      this.setStatus(`Não foi possível trocar a câmera: ${errorMessage(error)}`, 'error');
      if (this._localVideo().camera?.getVideoTracks().every((t) => t.readyState === 'ended')) await this.stopStreamAsync('camera');
    }
  }

  /** Câmera em uso (para marcar no menu). */
  currentCameraId(): string | null {
    return this._localVideo().camera?.getVideoTracks()[0]?.getSettings().deviceId ?? this._cameraId();
  }

  setQualityPref(kind: StreamKind, q: VideoQuality): void {
    const quality = normalizeQuality(kind, q);
    this._quality.update((all) => ({ ...all, [kind]: quality }));
    saveQuality(kind, quality);
  }

  /**
   * Qualidade escolhida no menu. Se esse tipo está no ar, aplica na hora: novo teto de captura
   * (applyConstraints, sem recapturar) e novo limite de envio em todas as conexões.
   */
  async changeQualityAsync(kind: StreamKind, q: VideoQuality): Promise<void> {
    this.setQualityPref(kind, q);
    const quality = this._quality()[kind];
    const media = this._localVideo()[kind];
    if (!media) return;
    try {
      await media.getVideoTracks()[0].applyConstraints(constraintsFor(kind, quality));
    } catch (error) {
      this.setStatus(`Não foi possível aplicar ${qualityLabel(quality)}: ${errorMessage(error)}`, 'warn');
      return;
    }
    await this.applyStreamBitrateAsync();
    this.setStatus(`Qualidade de ${STREAM_LABELS[kind]}: ${qualityLabel(quality)}.`);
  }

  async setUploadBudgetAsync(bps: number): Promise<void> {
    this._uploadBudget.set(bps);
    saveUploadBudget(bps);
    await this.applyStreamBitrateAsync();
  }

  setAlwaysPreview(kind: StreamKind, always: boolean): void {
    this._alwaysPreview.update((all) => ({ ...all, [kind]: always }));
    writePref(`pq.preview.${kind}`, always);
  }

  // ---- prévia antes de transmitir -----------------------------------------

  /** Prévia confirmada: transmite esta mídia (pode ser outra captura que a original). */
  confirmPreview(media: MediaStream): void {
    const resolve = this.previewResolve;
    this.previewResolve = null;
    this._preview.set(null);
    resolve?.(media);
  }

  /** Prévia cancelada (ou saímos do canal): encerra a captura sem transmitir. */
  cancelPreview(): void {
    const request = this._preview();
    const resolve = this.previewResolve;
    this.previewResolve = null;
    this._preview.set(null);
    request?.media.getTracks().forEach((t) => t.stop());
    resolve?.(null);
  }

  /** Recaptura para a prévia (outra tela, outra câmera ou outra qualidade). Para a captura anterior. */
  async recapturePreviewAsync(): Promise<void> {
    const request = this._preview();
    if (!request) return;
    let media: MediaStream;
    try {
      media = await this.captureVideoAsync(request.kind);
    } catch (error) {
      if (errorName(error) !== 'NotAllowedError' && errorName(error) !== 'AbortError') {
        this.setStatus(`Não foi possível capturar ${STREAM_LABELS[request.kind]}: ${errorMessage(error)}`, 'warn');
      }
      return;
    }
    if (this._preview() !== request) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    request.media.getTracks().forEach((t) => t.stop());
    this._preview.set({ kind: request.kind, media });
  }

  // ---- estatísticas ------------------------------------------------------

  collectStatsAsync(): Promise<PeerStats[]> {
    return this.session?.collectStatsAsync() ?? Promise.resolve([]);
  }

  // ---- sessão ----------------------------------------------------------

  /** Entra (ou reentra, após reconexão) na sala com a conexão SignalR atual. */
  private async enterRoomAsync(): Promise<void> {
    await this.resetSessionAsync();
    const session = await this.createSessionAsync();
    this.session = session;

    const channel = this._channel()!;
    const joinEvents = new Set<string>();
    this.streamEventsDuringJoin = joinEvents;
    let existing: ParticipantDto[];
    try {
      ({ participants: existing } = await this.signaling.joinChannelAsync(channel.id));
    } finally {
      if (this.streamEventsDuringJoin === joinEvents) this.streamEventsDuringJoin = null;
    }
    for (const p of existing) {
      this.upsertParticipant(p.connectionId, { name: p.name, muted: p.muted });
      // StreamStarted/StreamStopped podem ter chegado antes da resposta: valem mais que o retrato.
      for (const kind of VIDEO_KINDS) {
        if (p[kind] && !joinEvents.has(`${p.connectionId}:${kind}`)) this.setStream(p.connectionId, p.name, kind, true);
      }
    }
    if (this._muted()) await this.signaling.setMutedAsync(true);

    // Nós acabamos de entrar: somos quem manda as offers.
    await session.connectToAsync(existing.map((p) => p.connectionId));

    this.setStatus(existing.length === 0
      ? `Você está em #${channel.name}. Aguardando mais alguém…`
      : `Você está em #${channel.name} com ${existing.length} ${existing.length === 1 ? 'pessoa' : 'pessoas'}.`);
  }

  private async createSessionAsync(): Promise<MeshVoiceSession> {
    const codec = await this.codecChoice;
    return new MeshVoiceSession({
      signaling: this.signaling,
      localStream: this.localStream!,
      iceServers: this.config.iceServers,
      videoMaxBitrate: { camera: this.config.videoMaxBitrate, screen: this.config.videoMaxBitrate },
      preferredVideoCodec: codec.mimeType,
      onPeerState: (id, connection) => {
        if (!this._participants().has(id)) return;
        this.patchParticipant(id, { connection });
        if (connection === 'connected') this.addLog(`Áudio conectado com ${this.nameOf(id)}`);
      },
      onRemoteStream: (id, stream) => {
        this.upsertParticipant(id, { audio: stream });
        this.speaking?.watch(id, stream);
      },
      onRemoteVideo: (id, kind, track) => {
        this._remoteVideo.update((map) => new Map(map).set(id, { ...(map.get(id) ?? NO_VIDEO), [kind]: track }));
      },
      onPeerFailed: (id) => this.setStatus(
        `Não foi possível conectar o áudio com ${this.nameOf(id)}. Em algumas redes (NAT simétrico, firewall corporativo, 4G) é preciso um servidor TURN — configure em core/config/voice.config.ts.`,
        'error'),
      onError: (id, error) => this.addLog(`Erro de sinalização com ${this.nameOf(id)}: ${errorMessage(error)}`, 'error'),
    });
  }

  private async resetSessionAsync(): Promise<void> {
    // O servidor encerra as transmissões sozinho quando saímos ou caímos; aqui só soltamos a captura.
    await this.stopAllStreamsAsync(false);
    this.session?.close();
    this.session = null;
    this._streams.set(new Map());
    this._watching.set(new Set());
    this._viewers.set(new Set());
    this._remoteVideo.set(new Map());
    for (const id of this._participants().keys()) {
      if (id !== LOCAL_ID) this.removeParticipant(id);
    }
  }

  private setStarting(kind: StreamKind, starting: boolean): void {
    this._starting.update((all) => ({ ...all, [kind]: starting }));
  }

  /**
   * Alguém (ou nós) ligou/desligou câmera ou tela. Quem começa a transmitir do zero ainda não tem
   * ninguém assistindo (a não ser por "assistir automaticamente"); quem para tudo some do palco.
   */
  private setStream(id: string, name: string, kind: StreamKind, on: boolean): void {
    const current = this._streams().get(id);
    if ((current?.[kind] ?? false) === on) return;
    const next: Streamer = { id, name: current?.name ?? name, camera: false, screen: false, ...current, [kind]: on };
    const streaming = next.camera || next.screen;
    this._streams.update((map) => {
      const copy = new Map(map);
      if (streaming) copy.set(id, next); else copy.delete(id);
      return copy;
    });
    if (!streaming) {
      // A pessoa parou tudo: do lado dela, quem assistia é esquecido.
      this.setWatchingLocal(id, false);
    } else if (!current && id !== this.signaling.connectionId && this._autoWatch()) {
      void this.setWatchingAsync(id, true);
    }
  }

  private setWatchingLocal(id: string, watching: boolean): void {
    if (this._watching().has(id) === watching) return;
    this._watching.update((set) => {
      const next = new Set(set);
      if (watching) next.add(id); else next.delete(id);
      return next;
    });
  }

  /** Limite de envio por pessoa de cada vídeo, com o teto de upload dividido entre quem assiste. */
  private async applyStreamBitrateAsync(): Promise<void> {
    if (!this.session || !this.isStreaming()) return;
    await this.session.setVideoMaxBitrateAsync(this.streamBitrates());
  }

  /** Troca o vídeo de uma transmissão em andamento sem avisar o servidor nem renegociar. */
  private async replaceLocalVideoAsync(media: MediaStream, kind: StreamKind): Promise<void> {
    const old = this._localVideo()[kind];
    const [track] = media.getVideoTracks();
    track.contentHint = kind === 'screen' ? 'detail' : 'motion';
    track.onended = () => void this.stopStreamAsync(kind);
    this._localVideo.update((video) => ({ ...video, [kind]: media }));
    await this.session?.setVideoTrackAsync(kind, track);
    for (const t of old?.getTracks() ?? []) {
      t.onended = null;
      t.stop();
    }
  }

  /** Captura a tela (seletor do navegador) ou a câmera escolhida, na qualidade escolhida. */
  private async captureVideoAsync(kind: StreamKind): Promise<MediaStream> {
    const constraints = constraintsFor(kind, this._quality()[kind]);
    if (kind === 'screen') {
      return navigator.mediaDevices.getDisplayMedia({ video: constraints, audio: false });
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ video: withDevice(constraints, this._cameraId()), audio: false });
    } catch (error) {
      if (!this._cameraId() || !isMissingDevice(error)) throw error;
      // A câmera escolhida foi desconectada (ou o id mudou): volta para a padrão.
      this.setStatus('A câmera escolhida não está disponível. Usando a câmera padrão.', 'warn');
      this._cameraId.set(null);
      saveDevice('videoinput', null);
      return navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
    }
  }

  /** Abre o microfone escolhido; se ele não existir mais, usa o padrão. */
  private async captureMicAsync(): Promise<MediaStream> {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: withDevice(this.config.audioConstraints, this._micId()), video: false });
    } catch (error) {
      if (!this._micId() || !isMissingDevice(error)) throw error;
      this.addLog('O microfone escolhido não está disponível; usando o padrão.', 'warn');
      this._micId.set(null);
      saveDevice('audioinput', null);
      return navigator.mediaDevices.getUserMedia({ audio: this.config.audioConstraints, video: false });
    }
  }

  /** Microfone desconectado no meio da chamada (ex.: fone Bluetooth): volta para o padrão. */
  private watchMicEnded(stream: MediaStream): void {
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (!this.inRoom() || this.localStream !== stream) return;
        this.setStatus('O microfone foi desconectado. Tentando o microfone padrão…', 'warn');
        void this.selectMicAsync(null, false);
      };
    }
  }

  private registerSignalingHandlers(): void {
    this.signaling.setHandlers({
      userJoined: (id, name) => {
        if (!this.inRoom()) return;
        this.upsertParticipant(id, { name });
        this.setStatus(`${name} entrou no canal`);
        this.events.next({ type: 'joined', id, name });
        // Não criamos a conexão aqui: quem entrou é quem manda a offer.
      },
      userLeft: (id) => {
        const name = this._participants().get(id)?.name;
        if (this._viewers().has(id)) {
          this._viewers.update((set) => new Set([...set].filter((v) => v !== id)));
          void this.applyStreamBitrateAsync();
        }
        void this.session?.setPeerVideoEnabledAsync(id, false);
        const streams = this._streams().get(id);
        for (const kind of VIDEO_KINDS) {
          if (streams?.[kind]) this.setStream(id, streams.name, kind, false);
        }
        this.session?.removePeer(id);
        this.removeParticipant(id);
        if (name) {
          this.addLog(`${name} saiu do canal`);
          this.events.next({ type: 'left', id, name });
        }
      },
      userMuted: (id, muted) => this.patchParticipant(id, { muted }),
      streamStarted: (id, name, kind) => {
        if (!this.inRoom()) return;
        this.streamEventsDuringJoin?.add(`${id}:${kind}`);
        const self = id === this.signaling.connectionId;
        if (this._streams().get(id)?.[kind]) return; // já sabíamos (ex.: nós mesmos)
        this.setStream(id, name, kind, true);
        if (!self) this.setStatus(`${name} começou a transmitir ${STREAM_LABELS[kind]}`);
        this.events.next({ type: 'stream-started', id, name, kind, self });
      },
      streamStopped: (id, kind) => {
        this.streamEventsDuringJoin?.add(`${id}:${kind}`);
        const streamer = this._streams().get(id);
        if (!streamer?.[kind]) return;
        this.setStream(id, streamer.name, kind, false);
        const self = id === this.signaling.connectionId;
        if (!self) this.addLog(`${streamer.name} parou de transmitir ${STREAM_LABELS[kind]}`);
        this.events.next({ type: 'stream-stopped', id, name: streamer.name, kind, self });
      },
      viewerChanged: (id, watching) => {
        if (!this.isStreaming()) return; // a transmissão acabou no caminho
        this._viewers.update((set) => {
          const next = new Set(set);
          if (watching) next.add(id); else next.delete(id);
          return next;
        });
        void this.session?.setPeerVideoEnabledAsync(id, watching);
        void this.applyStreamBitrateAsync(); // o teto de upload é dividido entre quem assiste
      },
      channelDeleted: (channelId) => {
        this._deletedChannelId.set(channelId);
        if (this._channel()?.id !== channelId || !this.inRoom()) return;
        // O servidor já tirou todo mundo do canal; aqui só soltamos microfone e conexões.
        void this.leaveAsync(false).then(() => this.setStatus('Este canal foi excluído pelo dono do servidor.', 'warn'));
      },
      kicked: (reason, call) => {
        // Só o que era do servidor de onde saímos foi desfeito: a chamada pode ser de outro servidor.
        const left = call ? this.leaveAsync(false) : Promise.resolve();
        void left.then(() => {
          this.setStatus(reason, 'warn');
          this._kicked.set({ reason, at: Date.now() });
        });
      },
      receiveOffer: (fromId, offer) => {
        if (!this._participants().has(fromId)) this.upsertParticipant(fromId, {});
        void this.session?.handleOfferAsync(fromId, offer);
      },
      receiveAnswer: (fromId, answer) => void this.session?.handleAnswerAsync(fromId, answer),
      receiveIceCandidate: (fromId, candidate) => void this.session?.handleIceCandidateAsync(fromId, candidate),
    });

    this.signaling.onReconnecting(() => {
      if (!this.inRoom()) return;
      this.setStatus('Conexão com o servidor caiu. Reconectando…', 'warn');
      // O servidor já nos tirou do canal; os outros vão fechar as conexões conosco.
      void this.resetSessionAsync();
    });

    this.signaling.onReconnected(async () => {
      if (!this.inRoom()) return;
      this.setStatus('Reconectado. Voltando para o canal…');
      try {
        await this.enterRoomAsync();
      } catch (error) {
        this.setStatus(`Não foi possível voltar para o canal: ${errorMessage(error)}`, 'error');
        await this.leaveAsync(false);
      }
    });

    this.signaling.onClose((error) => {
      if (!this.inRoom()) return;
      this.setStatus(`Conexão com o servidor perdida${error ? `: ${error.message}` : ''}.`, 'error');
      void this.leaveAsync(false);
    });
  }

  // ---- participantes ---------------------------------------------------

  private upsertParticipant(id: string, patch: Partial<RoomParticipant>): void {
    this._participants.update((map) => {
      const current = map.get(id) ?? {
        id, name: '…', muted: false, speaking: false, connection: 'waiting', audio: null, isLocal: false,
      };
      return new Map(map).set(id, { ...current, ...patch, id });
    });
  }

  /** Como upsert, mas ignora quem não está na lista. */
  private patchParticipant(id: string, patch: Partial<RoomParticipant>): void {
    if (this._participants().has(id)) this.upsertParticipant(id, patch);
  }

  private removeParticipant(id: string): void {
    if (!this._participants().has(id)) return;
    this.speaking?.unwatch(id);
    this._participants.update((map) => {
      const next = new Map(map);
      next.delete(id);
      return next;
    });
    this._remoteVideo.update((map) => {
      if (!map.has(id)) return map;
      const next = new Map(map);
      next.delete(id);
      return next;
    });
  }

  private nameOf(id: string): string {
    return this._participants().get(id)?.name ?? id;
  }

  // ---- status ----------------------------------------------------------

  setStatus(message: string, level: StatusLevel = 'info'): void {
    this._status.set(this.addLog(message, level));
  }

  private addLog(message: string, level: StatusLevel = 'info'): StatusEntry {
    const entry: StatusEntry = { id: ++this.logSeq, at: new Date(), message, level };
    this._log.update((log) => [entry, ...log].slice(0, MAX_LOG_ENTRIES));
    (level === 'error' ? console.error : console.log)(`[voz] ${message}`);
    return entry;
  }
}
