import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { readNumber, writePref } from '../../../core/media/preferences';
import { MediaStreamDirective } from '../../../shared/media/media-stream';
import { Avatar, Icon } from '../../../shared/ui';
import { PeerConnectionState, RoomParticipant, StreamView } from '../data/voice-room.models';
import { VideoQualityDirective } from '../video-quality/video-quality';

/** Rótulo de qualidade medido no vídeo principal de um bloco de transmissão. */
export interface StreamQuality {
  key: string;
  label: string;
}

/** Quanto o ponteiro anda até virar arrasto (abaixo disso é um clique). */
const DRAG_THRESHOLD_PX = 4;

const CONNECTION_LABELS: Partial<Record<PeerConnectionState, string>> = {
  waiting: 'aguardando',
  new: 'conectando',
  connecting: 'conectando',
  disconnected: 'instável',
  failed: 'falhou',
};

/**
 * Palco da chamada: blocos 16:9 de cada transmissão (um por transmissor) e de cada participante.
 * No bloco de transmissão, a tela ocupa o bloco e a câmera fica por cima num canto, arrastável
 * (a posição vale para todos os blocos e fica salva no navegador).
 * - grade: todos na área principal;
 * - ampliado (`focus`): um bloco grande e os outros em miniatura no topo;
 * - `compact`: só a faixa de miniaturas (o chat ocupa o palco).
 * Clicar num bloco amplia/volta para a grade; na transmissão que ainda não assistimos, começa a assistir.
 */
@Component({
  selector: 'pq-stage',
  imports: [NgTemplateOutlet, Avatar, Icon, MediaStreamDirective, VideoQualityDirective],
  host: { '[class.compact]': 'compact()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stage.html',
  styleUrl: './stage.css',
})
export class Stage {
  readonly participants = input.required<readonly RoomParticipant[]>();
  readonly streams = input<readonly StreamView[]>([]);
  readonly showNonVideo = input(true);
  readonly focus = input<string | null>(null);
  readonly compact = input(false);
  readonly narrow = input(false);

  readonly tileClick = output<string>();
  readonly quality = output<StreamQuality>();

  /** Posição da câmera sobre a tela: fração (0..1) do espaço livre no bloco, nos dois eixos. */
  protected readonly overlayPos = signal({ x: readNumber('pq.overlay.x', 1, 0, 1), y: readNumber('pq.overlay.y', 1, 0, 1) });
  /** O último arrasto terminou sobre o bloco: o clique que vem junto não conta. */
  private suppressClick = false;

  protected readonly keys = computed(() => {
    const keys = this.streams().map((s) => s.key);
    return this.showNonVideo() ? keys.concat(this.participants().map((p) => p.id)) : keys;
  });

  /** Participantes que estão transmitindo (selo "AO VIVO" no bloco da pessoa). */
  protected readonly liveIds = computed(() => new Set(this.streams().map((s) => s.participantId)));

  /** Bloco ampliado válido (pode ter saído da chamada). */
  protected readonly focused = computed(() => {
    const focus = this.focus();
    return focus && this.keys().includes(focus) ? focus : null;
  });

  protected readonly mainKeys = computed(() => {
    if (this.compact()) return [];
    const focused = this.focused();
    return focused ? [focused] : this.keys();
  });

  protected readonly stripKeys = computed(() => {
    if (this.compact()) return this.keys();
    const focused = this.focused();
    return focused ? this.keys().filter((k) => k !== focused) : [];
  });

  /** Colunas × linhas da grade para n blocos. */
  protected readonly shape = computed(() => {
    const n = this.mainKeys().length;
    if (n <= 1) return [1, 1];
    if (this.narrow()) return [2, Math.ceil(n / 2)];
    if (n === 2) return [2, 1];
    if (n <= 4) return [2, 2];
    if (n <= 6) return [3, 2];
    return [3, Math.ceil(n / 3)];
  });

  protected stream(key: string): StreamView | undefined {
    return this.streams().find((s) => s.key === key);
  }

  protected onTileClick(key: string): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    this.tileClick.emit(key);
  }

  /** Arrasta a câmera que fica sobre a tela. Solto, a posição é salva. */
  protected startDrag(event: PointerEvent): void {
    if (event.button !== 0) return;
    const overlay = event.currentTarget as HTMLElement;
    const tile = overlay.parentElement!;
    const tileRect = tile.getBoundingClientRect();
    const box = overlay.getBoundingClientRect();
    const freeX = Math.max(1, tileRect.width - box.width);
    const freeY = Math.max(1, tileRect.height - box.height);
    const start = { x: event.clientX, y: event.clientY, pos: this.overlayPos() };
    let moved = false;

    event.preventDefault();
    overlay.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      moved = true;
      overlay.classList.add('dragging');
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      this.overlayPos.set({ x: clamp(start.pos.x + dx / freeX), y: clamp(start.pos.y + dy / freeY) });
    };
    const end = (e: PointerEvent) => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', end);
      overlay.removeEventListener('pointercancel', end);
      overlay.classList.remove('dragging');
      if (!moved) return;
      if (e.type === 'pointerup') this.suppressClick = true;
      // Se o clique não vier (soltou fora do bloco), não engole o próximo.
      setTimeout(() => { this.suppressClick = false; }, 0);
      const { x, y } = this.overlayPos();
      writePref('pq.overlay.x', x);
      writePref('pq.overlay.y', y);
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', end);
    overlay.addEventListener('pointercancel', end);
  }

  protected participant(key: string): RoomParticipant | undefined {
    return this.participants().find((p) => p.id === key);
  }

  protected connectionLabel(p: RoomParticipant): string | null {
    return p.isLocal ? null : CONNECTION_LABELS[p.connection] ?? null;
  }

  protected hue(name: string): number {
    let hash = 0;
    for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    return hash % 360;
  }

  protected streamWhat(s: StreamView): string {
    return s.camera && s.screen ? 'tela e câmera' : s.screen ? 'tela' : 'câmera';
  }

  protected tileLabel(key: string): string {
    const s = this.stream(key);
    if (s) {
      if (s.local) return `Sua transmissão (${this.streamWhat(s)}), ao vivo`;
      const label = `Transmissão de ${s.name} (${this.streamWhat(s)}), ao vivo`;
      return s.watching ? label : `${label}. Clique para assistir`;
    }
    const p = this.participant(key);
    if (!p) return '';
    const parts = [p.isLocal ? `${p.name} (você)` : p.name];
    if (p.muted) parts.push('mutado');
    const conn = this.connectionLabel(p);
    if (conn) parts.push(conn);
    return parts.join(', ');
  }
}
