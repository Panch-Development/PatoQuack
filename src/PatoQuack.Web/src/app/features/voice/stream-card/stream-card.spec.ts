import { TestBed } from '@angular/core/testing';
import { StreamView } from '../data/voice-room.models';
import { StreamCard } from './stream-card';

const view = (extra: Partial<StreamView> = {}): StreamView => ({
  id: 'b', name: 'Bia', camera: false, screen: true, key: 'stream:b', local: false, participantId: 'b',
  watching: false, main: null, overlay: null, ...extra,
});

describe('StreamCard', () => {
  async function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(StreamCard);
    for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
    await fixture.whenStable();
    return { el: fixture.nativeElement as HTMLElement, fixture };
  }

  it('sem assistir: sem vídeo, convida a assistir e emite watch', async () => {
    const { el, fixture } = await render({ view: view({ camera: true }) });
    let watched = 0;
    fixture.componentInstance.watch.subscribe(() => watched++);

    expect(el.querySelector('.row')?.textContent).toContain('Transmitindo a tela e a câmera');
    expect(el.querySelector('.waiting')?.textContent?.trim()).toBe('Clique em Assistir para ver');
    const button = el.querySelector<HTMLButtonElement>('button.action')!;
    expect(button.textContent?.trim()).toBe('Assistir transmissão');
    button.click();
    expect(watched).toBe(1);
  });

  it('já ampliado: "Assistindo" desabilitado; a nossa: sem botão', async () => {
    const enlarged = await render({ view: view({ watching: true }), enlarged: true });
    const button = enlarged.el.querySelector<HTMLButtonElement>('button.action')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent?.trim()).toBe('Assistindo');
    expect(enlarged.el.querySelector('.waiting')?.textContent?.trim()).toBe('Conectando vídeo…');

    TestBed.resetTestingModule();
    const own = await render({ view: view({ local: true, watching: true, name: 'Ana' }) });
    expect(own.el.querySelector('button')).toBeNull();
    expect(own.el.querySelector('.self')?.textContent).toContain('Você está transmitindo!');
    expect(own.el.querySelector('.name')?.textContent).toBe('Ana (você)');
  });
});
