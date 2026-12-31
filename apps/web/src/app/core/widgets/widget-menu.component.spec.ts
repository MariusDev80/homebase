import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import {
  WidgetMenuComponent,
  type WidgetMenuAnchor,
  type WidgetMenuItem,
} from './widget-menu.component';

const ITEMS: readonly WidgetMenuItem[] = [
  { id: 'a', label: 'A', icon: 'pi pi-cog', role: 'menuitem' },
  { id: 'off', label: 'Off', icon: 'pi pi-cog', role: 'menuitem', disabled: true },
  { id: 'b', label: 'B', icon: 'pi pi-cog', role: 'menuitemradio', checked: true },
];

@Component({
  imports: [WidgetMenuComponent],
  template: `
    <div data-testid="board">
      <button type="button" #opener>open</button>
    </div>
    <app-widget-menu
      [items]="items"
      [anchor]="anchor()"
      [opener]="opener"
      label="Menu de X"
      (chosen)="chosen.push($event)"
      (closed)="anchor.set(null)"
    />
  `,
})
class HostComponent {
  readonly items = ITEMS;
  readonly anchor = signal<WidgetMenuAnchor | null>(null);
  readonly chosen: string[] = [];
}

describe('WidgetMenuComponent', () => {
  async function setup() {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: '**', children: [] }])],
    });
    const fixture = TestBed.createComponent(HostComponent);
    const el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    await fixture.whenStable();
    const menu = el.querySelector('[role="menu"]') as HTMLElement;
    const opener = el.querySelector('button') as HTMLButtonElement;
    const item = (id: string) =>
      el.querySelector(`[data-testid="widget-menu-${id}"]`) as HTMLButtonElement;
    const isOpen = () => !menu.classList.contains('hidden');
    const open = async (anchor: WidgetMenuAnchor = { x: 20, y: 30 }) => {
      fixture.componentInstance.anchor.set(anchor);
      await fixture.whenStable();
    };
    const press = async (key: string) => {
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
      await fixture.whenStable();
    };
    return { fixture, el, menu, opener, item, isOpen, open, press };
  }

  afterEach(() => (document.body.innerHTML = ''));

  it('is closed without an anchor, and opens with the first entry focused', async () => {
    const { menu, item, isOpen, open } = await setup();
    expect(isOpen()).toBe(false);
    expect(menu.getAttribute('popover')).toBe('manual');
    expect(menu.getAttribute('aria-label')).toBe('Menu de X');
    await open();
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(item('a'));
    expect(menu.style.left).toBe('20px');
    expect(menu.style.top).toBe('30px');
    expect(item('b').getAttribute('aria-checked')).toBe('true');
    expect(item('a').hasAttribute('aria-checked')).toBe(false);
  });

  it('stays inside the window', async () => {
    const { menu, open } = await setup();
    await open({ x: 100_000, y: -50 });
    expect(menu.style.left).toBe(`${window.innerWidth - 8}px`);
    expect(menu.style.top).toBe('8px');
  });

  it('moves with the arrows, Home and End, skipping disabled entries', async () => {
    const { item, open, press } = await setup();
    await open();
    for (const [key, expected] of [
      ['ArrowDown', 'b'],
      ['ArrowDown', 'a'],
      ['ArrowUp', 'b'],
      ['Home', 'a'],
      ['End', 'b'],
    ] as const) {
      await press(key);
      expect(document.activeElement, key).toBe(item(expected));
    }
  });

  it.each(['Escape', 'Tab'])('closes on %s and gives the focus back to the opener', async (key) => {
    const { opener, isOpen, open, press } = await setup();
    await open();
    await press(key);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('emits the chosen entry and closes', async () => {
    const { fixture, item, isOpen, open } = await setup();
    await open();
    item('b').click();
    await fixture.whenStable();
    expect(fixture.componentInstance.chosen).toEqual(['b']);
    expect(isOpen()).toBe(false);
  });

  it('closes on a press outside, not inside nor on the opener', async () => {
    const { fixture, menu, opener, isOpen, open } = await setup();
    await open();
    for (const target of [menu, opener]) {
      target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    }
    await fixture.whenStable();
    expect(isOpen()).toBe(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await fixture.whenStable();
    expect(isOpen()).toBe(false);
  });

  it('closes on a resize, a scroll of the board and a navigation, not on its own scroll', async () => {
    const { fixture, el, menu, isOpen, open } = await setup();
    await open();
    menu.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    expect(isOpen()).toBe(true);
    el.querySelector('[data-testid="board"]')?.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    expect(isOpen()).toBe(false);
    await open();
    window.dispatchEvent(new Event('resize'));
    await fixture.whenStable();
    expect(isOpen()).toBe(false);
    await open();
    await TestBed.inject(Router).navigateByUrl('/elsewhere');
    await fixture.whenStable();
    expect(isOpen()).toBe(false);
  });

  it('suppresses the native menu inside itself', async () => {
    const { menu } = await setup();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    menu.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe('WidgetMenuComponent held keys and destruction', () => {
  afterEach(() => (document.body.innerHTML = ''));

  async function openMenu() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(HostComponent);
    const el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    fixture.componentInstance.anchor.set({ x: 20, y: 30 });
    await fixture.whenStable();
    return { fixture, el };
  }

  it.each(['Enter', ' '])('ignores a repeated "%s", so that no entry is activated', async (key) => {
    await openMenu();
    const press = (repeat: boolean): boolean => {
      const event = new KeyboardEvent('keydown', {
        key,
        repeat,
        bubbles: true,
        cancelable: true,
      });
      document.activeElement?.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press(true)).toBe(true);
    expect(press(false)).toBe(false);
  });

  it('is gone with its host, its listeners too', async () => {
    const { fixture } = await openMenu();
    const removed = vi.spyOn(fixture.componentInstance.anchor, 'set');
    fixture.destroy();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(escape);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(escape.defaultPrevented).toBe(false);
    expect(removed).not.toHaveBeenCalled();
  });
});
