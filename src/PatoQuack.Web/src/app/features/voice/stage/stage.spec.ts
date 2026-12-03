import { TestBed } from '@angular/core/testing';
import { RoomParticipant, StreamView } from '../data/voice-room.models';
import { Stage } from './stage';

const person = (id: string, name: string, extra: Partial<RoomParticipant> = {}): RoomParticipant => ({
  id, name, muted: false, speaking: false, connection: 'connected', audio: null, isLocal: false, ...extra,
});

describe('Stage', () => {
  async function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(Stage);
    fixture.componentRef.setInput('participants', [person('local', 'Ana', { isLocal: true }), person('b', 'Bia', { muted: true })]);
    for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  const view = (id: string, name: string, extra: Partial<StreamView> = {}): StreamView => ({
    id, name, camera: false, screen: true, key: `stream:${id}`, local: false, participantId: id,
    watching: false, main: null, overlay: null, ...extra,
  });

  it('mostra uma transmissão por pessoa (para assistir) e os participantes em grade', async () => {
    const el = await render({
      streams: [
        view('b', 'Bia', { camera: true }),
        view('c', 'Caio', { watching: true }),
        view('a', 'Ana', { local: true, participantId: 'local', camera: true, screen: false, watching: true }),
      ],
    });

    const labels = [...el.querySelectorAll('.grid .tile')].map((t) => t.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Transmissão de Bia (tela e câmera), ao vivo. Clique para assistir',
      'Transmissão de Caio (tela), ao vivo',
      'Sua transmissão (câmera), ao vivo',
      'Ana (você)',
      'Bia, mutado',
    ]);
    // "AO VIVO" no bloco de quem transmite.
    expect(el.querySelectorAll('.person .tile-live-inline').length).toBe(2);
    expect(el.querySelector('.strip')).toBeNull();
  });

  // jsdom não tem MediaStream: basta algo com getTracks() para a diretiva do <video>.
  const fakeStream = () => ({ getTracks: () => [] }) as unknown as MediaStream;

  it('câmera por cima da tela só quando os dois estão no ar e fora das miniaturas', async () => {
    // jsdom não reproduz mídia: play() devolve undefined; a diretiva espera uma Promise.
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    try {
      const both = view('b', 'Bia', { camera: true, watching: true, main: fakeStream(), overlay: fakeStream() });
      const grid = await render({ streams: [both] });
      expect(grid.querySelectorAll('.grid .cam-overlay').length).toBe(1);

      TestBed.resetTestingModule();
      const compact = await render({ streams: [both], compact: true });
      expect(compact.querySelector('.cam-overlay')).toBeNull();

      TestBed.resetTestingModule();
      const screenOnly = await render({ streams: [view('b', 'Bia', { watching: true, main: fakeStream() })] });
      expect(screenOnly.querySelector('.cam-overlay')).toBeNull();
    } finally {
      HTMLMediaElement.prototype.play = play;
    }
  });

  it('ampliado: um bloco grande e o resto em miniatura; compacto: só miniaturas', async () => {
    const focused = await render({ focus: 'b' });
    expect(focused.querySelectorAll('.grid .tile').length).toBe(1);
    expect(focused.querySelectorAll('.strip .tile').length).toBe(1);

    TestBed.resetTestingModule();
    const compact = await render({ compact: true });
    expect(compact.querySelector('.grid')).toBeNull();
    expect(compact.querySelectorAll('.strip .tile').length).toBe(2);
  });
});
