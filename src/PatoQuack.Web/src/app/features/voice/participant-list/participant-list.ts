import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild,
} from '@angular/core';
import { Avatar, Icon } from '../../../shared/ui';
import { PeerConnectionState, StreamView } from '../data/voice-room.models';
import { VoiceRoomStore } from '../data/voice-room.store';
import { StreamCard } from '../stream-card/stream-card';

/** Tempo parado em cima antes de abrir: atravessar a lista não pisca o cartão. */
const OPEN_DELAY_MS = 350;
/** Folga para levar o mouse da linha até o cartão. */
const CLOSE_DELAY_MS = 200;
const GAP = 8;
const MARGIN = 8;

const CONNECTION_LABELS: Partial<Record<PeerConnectionState, string>> = {
  waiting: 'aguardando',
  new: 'conectando',
  connecting: 'conectando',
  disconnected: 'instável',
  failed: 'falhou',
};

/**
 * Quem está na chamada (fica na barra lateral, abaixo do canal). Na linha de quem transmite, um
 * cartão de prévia abre ao passar o mouse (com uma pequena espera) ou ao clicar/tocar/apertar
 * Enter — no toque não existe "passar o mouse"; aberto assim, ele fica até Esc ou um clique fora.
 * O cartão é um popover (camada superior): não é cortado pela barra lateral.
 */
@Component({
  selector: 'pq-participant-list',
  imports: [Avatar, Icon, StreamCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (elapsed(); as time) {
      <time class="timer" title="Tempo na chamada">{{ time }}</time>
    }
    <ul class="list" aria-label="Participantes da chamada">
      @for (p of voice.participants(); track p.id) {
        @let stream = streamOf(p.id);
        <li class="row" [class.speaking]="p.speaking && !p.muted" [class.has-card]="!!stream" [attr.data-id]="p.id"
            [attr.tabindex]="stream ? 0 : null" [attr.aria-haspopup]="stream ? 'dialog' : null"
            [attr.aria-expanded]="stream ? openId() === p.id : null"
            [attr.title]="stream ? (stream.local ? 'Sua transmissão' : 'Ver a transmissão de ' + p.name) : null"
            (pointerenter)="onRowEnter($event, p.id)" (pointerleave)="onLeave($event)"
            (click)="activate(p.id, false)" (keydown)="onRowKey($event, p.id)">
          <pq-avatar [name]="p.name" size="sm" [highlighted]="p.speaking && !p.muted" />
          <span class="name">{{ p.name }}</span>
          @if (p.isLocal) {
            <span class="you">você</span>
          }
          @if (stream) {
            <span class="live">AO VIVO</span>
          }
          @if (!p.isLocal && connectionLabel(p.connection); as conn) {
            <span class="conn" [attr.data-state]="p.connection">{{ conn }}</span>
          }
          @if (p.muted) {
            <pq-icon name="mic-off" class="muted" /><span class="visually-hidden">mutado</span>
          }
        </li>
      }
    </ul>

    <div #card class="card" popover="manual" role="dialog" aria-labelledby="pq-stream-card-name"
         (pointerenter)="cancelClose()" (pointerleave)="onLeave($event)">
      @if (openView(); as view) {
        <pq-stream-card [view]="view" [enlarged]="view.watching && voice.stageFocus() === view.key" (watch)="watch(view)" />
      }
    </div>
  `,
  styles: `
    :host { display: grid; gap: 4px; }
    .timer { font-size: .75rem; color: var(--pq-success); font-variant-numeric: tabular-nums; padding-left: 6px; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    .row {
      display: flex; align-items: center; gap: var(--pq-space-2); min-width: 0; padding: 4px 6px;
      border-radius: var(--pq-radius-sm); font-size: .85rem; color: var(--pq-text-muted);
    }
    .row.speaking .name { color: var(--pq-text); }
    .row.has-card { cursor: pointer; }
    .row.has-card:hover, .row[aria-expanded="true"] { background: var(--pq-surface-2); color: var(--pq-text); }
    .row:focus-visible { outline: 2px solid var(--pq-accent); outline-offset: 1px; }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .you { font-size: .7rem; color: var(--pq-text-muted); }
    .live { font-size: .6rem; font-weight: 700; letter-spacing: .06em; padding: 1px 5px; border-radius: 4px; background: var(--pq-danger); color: var(--pq-text); }
    .conn { font-size: .7rem; color: var(--pq-warning); }
    .conn[data-state="failed"] { color: var(--pq-danger); }
    .muted { color: var(--pq-danger); --pq-icon-size: 14px; }
    .card {
      position: fixed; inset: auto; margin: 0; padding: var(--pq-space-3); border: 1px solid var(--pq-surface-2);
      border-radius: var(--pq-radius); background: var(--pq-surface); color: var(--pq-text);
      box-shadow: 0 8px 28px rgb(0 0 0 / .45);
    }
  `,
})
export class ParticipantList {
  protected readonly voice = inject(VoiceRoomStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly cardRef = viewChild.required<ElementRef<HTMLElement>>('card');

  /** Participante (id da lista) cujo cartão está aberto. */
  protected readonly openId = signal<string | null>(null);
  /** Aberto por clique/teclado: não fecha ao tirar o mouse. */
  private pinned = false;
  private openTimer = 0;
  private closeTimer = 0;

  private readonly streamsByParticipant = computed(
    () => new Map(this.voice.streamViews().map((v) => [v.participantId, v])));
  private readonly now = signal(Date.now());
  protected readonly elapsed = computed(() => {
    const since = this.voice.joinedAt();
    if (!since) return '';
    const total = Math.max(0, Math.floor((this.now() - since) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(total % 60)}` : `${pad(m)}:${pad(total % 60)}`;
  });

  protected readonly openView = computed(() => {
    const id = this.openId();
    return id === null ? null : this.streamsByParticipant().get(id) ?? null;
  });

  constructor() {
    // Parou de transmitir ou saiu da chamada: o cartão fecha.
    effect(() => {
      if (this.openId() !== null && !this.openView()) untracked(() => this.hide());
    });

    const onDocPointerDown = (e: PointerEvent) => {
      if (this.openId() === null) return;
      const target = e.target as Node;
      if (this.cardRef().nativeElement.contains(target) || this.rowOf(this.openId())?.contains(target)) return;
      this.hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.openId() !== null) {
        e.stopPropagation();
        this.hide(true);
      }
    };
    const onScroll = (e: Event) => {
      if (this.openId() !== null && !this.cardRef().nativeElement.contains(e.target as Node)) this.position();
    };
    const onResize = () => this.hide();
    const timer = window.setInterval(() => this.now.set(Date.now()), 1000);
    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    inject(DestroyRef).onDestroy(() => {
      this.cancelTimers();
      clearInterval(timer);
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    });
  }

  protected streamOf(participantId: string): StreamView | undefined {
    return this.streamsByParticipant().get(participantId);
  }

  protected connectionLabel(state: PeerConnectionState): string | null {
    return CONNECTION_LABELS[state] ?? null;
  }

  // ---- mouse ----

  protected onRowEnter(event: PointerEvent, id: string): void {
    // Fixado por clique/teclado: o mouse não troca nem fecha o cartão (só Esc ou clique fora).
    if (event.pointerType !== 'mouse' || this.pinned) return;
    if (!this.streamOf(id)) {
      this.scheduleClose();
      return;
    }
    this.cancelClose();
    if (this.openId() === id) return;
    clearTimeout(this.openTimer);
    // Já aberto para outra pessoa: troca na hora, como num menu.
    if (this.openId() !== null && !this.pinned) {
      this.show(id);
      return;
    }
    this.openTimer = window.setTimeout(() => { this.openTimer = 0; this.show(id); }, OPEN_DELAY_MS);
  }

  protected onLeave(event: PointerEvent): void {
    if (event.pointerType === 'mouse') this.scheduleClose();
  }

  protected cancelClose(): void {
    clearTimeout(this.closeTimer);
    this.closeTimer = 0;
  }

  // ---- clique / toque / teclado: fixa o cartão aberto (ou fecha, se já fixado) ----

  protected activate(id: string, viaKeyboard: boolean): void {
    if (!this.streamOf(id)) return;
    if (this.openId() === id && this.pinned) {
      this.hide(true);
      return;
    }
    this.show(id, true);
    if (viaKeyboard) {
      // Depois de desenhar o conteúdo: foca a ação do cartão.
      setTimeout(() => this.cardRef().nativeElement.querySelector<HTMLElement>('button:not([disabled])')?.focus(), 0);
    }
  }

  protected onRowKey(event: KeyboardEvent, id: string): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this.activate(id, true);
  }

  /** "Assistir transmissão": começa a receber e amplia o bloco no palco. */
  protected watch(view: StreamView): void {
    this.hide();
    void this.voice.watchAndFocusAsync(view.id);
  }

  // ---- abrir, fechar, posicionar ----

  private show(id: string, pin = false): void {
    this.cancelTimers();
    if (!this.streamOf(id)) return;
    this.openId.set(id);
    this.pinned = pin;
    const card = this.cardRef().nativeElement;
    if (!card.matches(':popover-open')) {
      card.style.visibility = 'hidden'; // posiciona antes de aparecer, sem piscar no canto
      card.showPopover?.();
    }
    // O conteúdo do cartão é desenhado na próxima detecção de mudanças: posiciona depois dela.
    requestAnimationFrame(() => {
      this.position();
      card.style.visibility = '';
    });
  }

  private hide(restoreFocus = false): void {
    this.cancelTimers();
    const id = this.openId();
    if (id === null) return;
    const card = this.cardRef().nativeElement;
    const hadFocus = card.contains(document.activeElement);
    this.openId.set(null);
    this.pinned = false;
    if (card.matches(':popover-open')) card.hidePopover?.();
    if (hadFocus && restoreFocus) this.rowOf(id)?.focus({ preventScroll: true });
  }

  private scheduleClose(): void {
    clearTimeout(this.openTimer);
    this.openTimer = 0;
    if (this.openId() === null || this.pinned || this.closeTimer) return;
    this.closeTimer = window.setTimeout(() => { this.closeTimer = 0; this.hide(); }, CLOSE_DELAY_MS);
  }

  private cancelTimers(): void {
    clearTimeout(this.openTimer);
    clearTimeout(this.closeTimer);
    this.openTimer = this.closeTimer = 0;
  }

  private rowOf(id: string | null): HTMLElement | null {
    if (id === null) return null;
    return [...this.host.querySelectorAll<HTMLElement>('li[data-id]')].find((li) => li.dataset['id'] === id) ?? null;
  }

  /** Ao lado direito da linha (fora da barra lateral); em tela estreita, abaixo (ou acima). */
  private position(): void {
    const row = this.rowOf(this.openId());
    if (!row) return;
    const card = this.cardRef().nativeElement;
    const r = row.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const maxLeft = innerWidth - c.width - MARGIN;
    const maxTop = innerHeight - c.height - MARGIN;
    let left: number;
    let top: number;
    if (r.right + GAP <= maxLeft) {
      left = r.right + GAP;
      top = Math.min(r.top, maxTop);
    } else {
      left = Math.min(r.left, maxLeft);
      top = r.bottom + GAP <= maxTop ? r.bottom + GAP : r.top - c.height - GAP;
    }
    card.style.left = `${Math.max(MARGIN, left)}px`;
    card.style.top = `${Math.max(MARGIN, top)}px`;
  }
}
