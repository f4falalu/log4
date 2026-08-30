import type { Page } from '@playwright/test';

export interface DesignIssue {
  rule: string;
  severity: 'error' | 'warn';
  detail: string;
  selector: string;
}

/**
 * Runs a set of layout / accessibility checks inside the page.
 *
 * These are deliberately conservative — each rule targets a defect that is
 * visible to a user (clipped content, unreadable text, an unlabelled control)
 * rather than a stylistic preference, so a failure is actionable.
 */
export async function auditDesign(page: Page): Promise<DesignIssue[]> {
  return page.evaluate(() => {
    const issues: {
      rule: string;
      severity: 'error' | 'warn';
      detail: string;
      selector: string;
    }[] = [];

    const describe = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const cls = (el.getAttribute('class') || '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 3)
        .map((c) => `.${c}`)
        .join('');
      const text = (el.textContent || '').trim().slice(0, 40);
      return `${tag}${id}${cls}${text ? ` "${text}"` : ''}`;
    };

    const visible = (el: Element): boolean => {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0')
        return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const push = (
      rule: string,
      severity: 'error' | 'warn',
      detail: string,
      el: Element,
    ) => issues.push({ rule, severity, detail, selector: describe(el) });

    // ---- 1. Horizontal page overflow -------------------------------------
    const docW = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > docW + 1) {
      issues.push({
        rule: 'page-horizontal-overflow',
        severity: 'error',
        detail: `document scrollWidth ${document.documentElement.scrollWidth}px > viewport ${docW}px`,
        selector: 'html',
      });

      // Attribute the overflow to the widest offending elements.
      const offenders = Array.from(document.querySelectorAll<HTMLElement>('body *'))
        .filter((el) => {
          if (!visible(el)) return false;
          const r = el.getBoundingClientRect();
          // Ignore elements inside a container that scrolls horizontally on purpose.
          let p: HTMLElement | null = el.parentElement;
          while (p && p !== document.body) {
            const ov = getComputedStyle(p).overflowX;
            if (ov === 'auto' || ov === 'scroll' || ov === 'hidden') return false;
            p = p.parentElement;
          }
          return r.right > docW + 1;
        })
        .slice(0, 5);
      for (const el of offenders)
        push(
          'element-overflows-viewport',
          'error',
          `right edge ${Math.round(el.getBoundingClientRect().right)}px past ${docW}px viewport`,
          el,
        );
    }

    // ---- 2. Unlabelled interactive controls ------------------------------
    const interactive = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [role=switch], [role=checkbox]',
      ),
    ).filter(visible);

    for (const el of interactive) {
      const tag = el.tagName.toLowerCase();
      const label =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        (el.getAttribute('aria-labelledby') &&
          document.getElementById(el.getAttribute('aria-labelledby')!)?.textContent) ||
        el.textContent?.trim() ||
        (tag === 'input' &&
          (document.querySelector(`label[for="${el.id}"]`)?.textContent ||
            el.closest('label')?.textContent ||
            (el as HTMLInputElement).placeholder)) ||
        (el.querySelector('img')?.getAttribute('alt') ?? '');

      if (!label || !String(label).trim()) {
        push('control-without-accessible-name', 'error', `<${tag}> has no accessible name`, el);
      }
    }

    // ---- 3. Tap targets that are too small -------------------------------
    for (const el of interactive) {
      const r = el.getBoundingClientRect();
      // Inline links inside a paragraph legitimately inherit line-height.
      if (el.tagName === 'A' && el.closest('p, li, td, span')) continue;
      if (r.width < 24 || r.height < 24) {
        push(
          'tap-target-too-small',
          'warn',
          `${Math.round(r.width)}x${Math.round(r.height)}px (min 24x24)`,
          el,
        );
      }
    }

    // ---- 4. Text contrast -------------------------------------------------
    const parseColor = (c: string): [number, number, number, number] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(',').map((x) => parseFloat(x));
      return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]];
    };
    const lum = (r: number, g: number, b: number) => {
      const f = (v: number) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    /**
     * Walks up for the first opaque background colour. Returns null when the
     * backdrop cannot be determined from `backgroundColor` alone — a gradient
     * or image lives in `background-image`, so continuing to walk up would
     * compare the text against some far ancestor and report a false positive.
     */
    const effectiveBg = (el: Element): [number, number, number] | null => {
      let node: Element | null = el;
      while (node) {
        const s = getComputedStyle(node);
        if (s.backgroundImage && s.backgroundImage !== 'none') return null;
        const c = parseColor(s.backgroundColor);
        if (c && c[3] > 0.5) return [c[0], c[1], c[2]];
        node = node.parentElement;
      }
      return [255, 255, 255];
    };

    const textNodes = Array.from(
      document.querySelectorAll<HTMLElement>('p, span, a, li, h1, h2, h3, h4, h5, h6, td, th, label, button, div'),
    ).filter((el) => {
      if (!visible(el)) return false;
      // Only elements whose own direct text is rendered.
      const own = Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && (n.textContent || '').trim().length > 1,
      );
      return own;
    });

    const seen = new Set<string>();
    for (const el of textNodes.slice(0, 400)) {
      const s = getComputedStyle(el);
      const fg = parseColor(s.color);
      if (!fg) continue;
      if (fg[3] < 0.1) {
        push('invisible-text', 'error', `color alpha ${fg[3]}`, el);
        continue;
      }
      const bg = effectiveBg(el);
      if (!bg) continue; // backdrop is a gradient/image — not measurable here
      const l1 = lum(fg[0], fg[1], fg[2]);
      const l2 = lum(bg[0], bg[1], bg[2]);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(s.fontSize);
      const bold = parseInt(s.fontWeight, 10) >= 700;
      const large = size >= 24 || (size >= 18.66 && bold);
      const min = large ? 3 : 4.5;
      if (ratio < min) {
        const key = `${s.color}|${bg.join(',')}|${Math.round(size)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        push(
          'low-contrast-text',
          ratio < min - 1.5 ? 'error' : 'warn',
          `contrast ${ratio.toFixed(2)}:1 (needs ${min}:1) — ${s.color} on rgb(${bg.join(',')}) @ ${s.fontSize}`,
          el,
        );
      }
    }

    // ---- 5. Images without alt text --------------------------------------
    for (const img of Array.from(document.querySelectorAll('img')).filter(visible)) {
      if (img.getAttribute('alt') === null && img.getAttribute('role') !== 'presentation') {
        push('image-without-alt', 'warn', `src=${img.getAttribute('src')?.slice(0, 80)}`, img);
      }
    }

    // ---- 6. Duplicate element ids ----------------------------------------
    const ids = new Map<string, number>();
    for (const el of Array.from(document.querySelectorAll('[id]'))) {
      ids.set(el.id, (ids.get(el.id) || 0) + 1);
    }
    for (const [id, count] of ids) {
      if (count > 1) {
        issues.push({
          rule: 'duplicate-id',
          severity: 'warn',
          detail: `id "${id}" used ${count} times — breaks label/for and aria-labelledby`,
          selector: `#${id}`,
        });
      }
    }

    return issues;
  });
}

/**
 * True when the route rendered nothing meaningful — a white screen, a crashed
 * error boundary, or a Suspense spinner that never resolved.
 */
export async function detectBlankOrCrashed(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const body = document.body;
    const text = (body.innerText || '').trim();

    const boundary = Array.from(document.querySelectorAll('*')).find((el) =>
      /something went wrong|unexpected error|application error/i.test(
        (el.textContent || '').slice(0, 200),
      ),
    );
    if (boundary) return `error boundary rendered: "${(boundary.textContent || '').trim().slice(0, 160)}"`;

    if (text.length < 20) return `blank page — only ${text.length} chars of text rendered`;

    if (/^loading\.{0,3}$/i.test(text)) return 'stuck on loading state';

    const spinners = document.querySelectorAll('.animate-spin');
    if (spinners.length > 0 && text.length < 60)
      return `stuck on spinner (${spinners.length} spinners, ${text.length} chars of text)`;

    return null;
  });
}

export function formatIssues(issues: DesignIssue[]): string {
  return issues
    .map((i) => `  [${i.severity}] ${i.rule}: ${i.detail}\n      at ${i.selector}`)
    .join('\n');
}
