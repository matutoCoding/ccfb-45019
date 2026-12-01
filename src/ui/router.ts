import type { Page } from './page';

/**
 * 轻量 Hash 路由: #/plant, #/layout, ...
 * 不依赖 History API, 刷新/分享可复原。
 */
export class Router {
  pages = new Map<string, Page>();
  current: string | null = null;
  onNavigate?: (id: string) => void;
  private onHash = () => this.handle();

  register(page: Page): void {
    this.pages.set(page.id, page);
  }

  start(): void {
    window.addEventListener('hashchange', this.onHash);
    this.handle();
  }

  stop(): void {
    window.removeEventListener('hashchange', this.onHash);
  }

  navigate(id: string): void {
    if (location.hash === `#/${id}`) {
      this.handle();
      return;
    }
    location.hash = `#/${id}`;
  }

  private handle(): void {
    const raw = location.hash.replace(/^#\/?/, '').trim();
    const id = this.pages.has(raw) ? raw : 'plant';
    if (id === this.current) return;
    for (const [pid, page] of this.pages) {
      if (pid === id) {
        page.el.style.display = 'flex';
        page.onShow?.();
      } else {
        if (pid === this.current) page.onHide?.();
        page.el.style.display = 'none';
      }
    }
    this.current = id;
    this.onNavigate?.(id);
  }
}
