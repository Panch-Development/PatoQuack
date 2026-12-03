import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Traçados (viewBox 24×24, só contorno) de cada ícone. Tudo é `path` para o template não precisar
 * de um caso por forma; pontos são linhas de comprimento ~0 com ponta redonda.
 */
const ICON_PATHS = {
  camera: ['M3 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M23 7l-7 5 7 5V7z'],
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  chevron: ['M6 9l6 6 6-6'],
  close: ['M18 6L6 18', 'M6 6l12 12'],
  fullscreen: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  'fullscreen-exit': ['M8 3v3a2 2 0 0 1-2 2H3', 'M21 8h-3a2 2 0 0 1-2-2V3', 'M3 16h3a2 2 0 0 1 2 2v3', 'M16 21v-3a2 2 0 0 1 2-2h3'],
  hangup: ['M3 15.5c5-4.7 13-4.7 18 0l-2 3-3.5-1.5v-3a12 12 0 0 0-7 0v3L5 18.5z'],
  mic: ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'],
  'mic-off': [
    'M2 2l20 20', 'M9 9v3a3 3 0 0 0 5.12 2.12', 'M15 9.34V5a3 3 0 0 0-5.94-.6',
    'M17 16.95A7 7 0 0 1 5 12v-2', 'M19 10v2a7 7 0 0 1-.11 1.23', 'M12 19v3',
  ],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  pip: ['M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M13 12h6v5h-6z'],
  screen: ['M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M8 22h8', 'M12 18v4'],
  send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'],
  stop: ['M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z'],
  swap: ['M16 3l4 4-4 4', 'M20 7H4', 'M8 21l-4-4 4-4', 'M4 17h16'],
  volume: ['M11 5L6 9H2v6h4l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M19 5a10 10 0 0 1 0 14'],
} as const satisfies Record<string, readonly string[]>;

export type IconName = keyof typeof ICON_PATHS;

/**
 * Ícone decorativo em SVG que herda a cor do texto. O tamanho vem de `--pq-icon-size` (padrão 20px),
 * definido por quem usa. Fica oculto para leitores de tela: o rótulo é responsabilidade do botão.
 *
 *   <pq-icon name="mic-off" />
 */
@Component({
  selector: 'pq-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
         stroke-linecap="round" stroke-linejoin="round" focusable="false">
      @for (d of paths(); track $index) {
        <path [attr.d]="d" />
      }
    </svg>
  `,
  styles: `
    :host {
      display: inline-block; flex-shrink: 0; vertical-align: middle; line-height: 0;
      width: var(--pq-icon-size, 20px); height: var(--pq-icon-size, 20px);
    }
    svg { width: 100%; height: 100%; display: block; }
  `,
  host: { 'aria-hidden': 'true' },
})
export class Icon {
  readonly name = input.required<IconName>();

  protected readonly paths = computed(() => ICON_PATHS[this.name()]);
}
