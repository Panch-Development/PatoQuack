import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MediaStreamDirective } from '../../../shared/media/media-stream';
import { Avatar, Icon } from '../../../shared/ui';
import { StreamView } from '../data/voice-room.models';

/**
 * Conteúdo do cartão de prévia de quem transmite (a lista de participantes abre, posiciona e
 * fecha). Quem não assiste não recebe vídeo: a prévia só existe para quem já assiste (ou para a
 * nossa própria transmissão).
 */
@Component({
  selector: 'pq-stream-card',
  imports: [Avatar, Icon, MediaStreamDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <pq-avatar [name]="view().name" size="sm" />
      <span class="name" [id]="nameId()">{{ view().local ? view().name + ' (você)' : view().name }}</span>
    </header>
    <p class="row"><span>Transmitindo {{ what() }}</span><span class="live">AO VIVO</span></p>
    <div class="preview">
      <video [pqMediaStream]="view().main" autoplay playsinline muted aria-label="Prévia da transmissão"></video>
      @if (!view().main) {
        <span class="waiting">{{ view().watching ? 'Conectando vídeo…' : 'Clique em Assistir para ver' }}</span>
      }
    </div>
    @if (view().local) {
      <p class="action self"><pq-icon name="screen" />Você está transmitindo!</p>
    } @else {
      <button type="button" class="action" [disabled]="enlarged()" (click)="watch.emit()">
        <pq-icon name="screen" />{{ enlarged() ? 'Assistindo' : 'Assistir transmissão' }}
      </button>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--pq-space-2); width: 260px; font-size: .85rem; --pq-icon-size: 16px; }
    .head { display: flex; align-items: center; gap: var(--pq-space-2); min-width: 0; }
    .name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row { margin: 0; display: flex; align-items: center; justify-content: space-between; gap: var(--pq-space-2); color: var(--pq-text-muted); }
    .live { font-size: .65rem; font-weight: 700; letter-spacing: .06em; padding: 2px 6px; border-radius: 4px; background: var(--pq-danger); color: var(--pq-text); }
    .preview { position: relative; display: grid; place-items: center; aspect-ratio: 16 / 9; overflow: hidden; border-radius: var(--pq-radius-sm); background: #000; }
    video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
    .waiting { position: relative; font-size: .8rem; color: var(--pq-text-muted); text-align: center; padding: 0 var(--pq-space-2); }
    .action {
      display: flex; align-items: center; justify-content: center; gap: 8px; margin: 0; padding: 8px 12px;
      border: 0; border-radius: var(--pq-radius-sm); font: inherit; font-weight: 600;
      background: var(--pq-accent); color: var(--pq-text); cursor: pointer;
    }
    .action:disabled { background: var(--pq-surface-2); color: var(--pq-text-muted); cursor: default; }
    .action.self { background: var(--pq-surface-2); color: var(--pq-success); cursor: default; }
  `,
})
export class StreamCard {
  readonly view = input.required<StreamView>();
  /** O bloco dessa transmissão está ampliado no palco (e estamos assistindo). */
  readonly enlarged = input(false);
  /** Id do nome (para o aria-labelledby do cartão). */
  readonly nameId = input('pq-stream-card-name');
  readonly watch = output<void>();

  protected readonly what = computed(() => {
    const v = this.view();
    return v.camera && v.screen ? 'a tela e a câmera' : v.screen ? 'a tela' : 'a câmera';
  });
}
