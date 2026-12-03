import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Dialog } from './dialog';

@Component({
  imports: [Dialog],
  template: `<pq-dialog [open]="open()" heading="Prévia" (closed)="closed = closed + 1">corpo</pq-dialog>`,
})
class Host {
  readonly open = signal(false);
  closed = 0;
}

describe('Dialog', () => {
  let showModal: typeof HTMLDialogElement.prototype.showModal;
  let close: typeof HTMLDialogElement.prototype.close;

  beforeAll(() => {
    showModal = HTMLDialogElement.prototype.showModal;
    close = HTMLDialogElement.prototype.close;
    // Como no navegador (o jsdom não implementa): o evento 'close' chega numa tarefa depois.
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      setTimeout(() => this.dispatchEvent(new Event('close')), 0);
    };
  });

  afterAll(() => {
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
  });

  const nextTask = () => new Promise((r) => setTimeout(r, 10));

  async function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
    return { fixture, host: fixture.componentInstance, dialog: (fixture.nativeElement as HTMLElement).querySelector('dialog')! };
  }

  it('fechar e reabrir pelo input em seguida: o close atrasado não fecha o conteúdo novo', async () => {
    const { fixture, host, dialog } = await render();

    host.open.set(false);
    await fixture.whenStable();
    host.open.set(true); // reabre antes do 'close' chegar
    await fixture.whenStable();
    await nextTask();

    expect(host.closed).toBe(0);
    expect(dialog.hasAttribute('open')).toBe(true);
  });

  it('a pessoa fechando (Esc, fundo, botão) avisa closed', async () => {
    const { host, dialog } = await render();

    dialog.close(); // o que o navegador faz no Esc
    await nextTask();

    expect(host.closed).toBe(1);
  });
});
