import { test, expect, Locator } from '@playwright/test';
import { useTable, Strategies, TableConfig, TableContext } from '../src';
import type { ViewportStrategy, RowIndexResult } from '../src/types';
import type { StabilizationStrategy } from '../src/strategies/stabilization';

const PaginationStrategies = Strategies.Pagination;
const StabilizationStrategies = Strategies.Stabilization;

const ROW_HEIGHT = 36;
const VIEWPORT_HEIGHT = 264;
const TOTAL_ROWS = 100;
const OVERSCAN = 5;

/**
 * Builds an HTML fixture that mimics Grafana's react-window FixedSizeList:
 * - Absolute-positioned rows with style.top
 * - No data-index, aria-rowindex, or data-rowindex attributes
 * - Fixed row count in DOM (~visible + 2*overscan), recycling via remove/create
 * - Async rendering via requestAnimationFrame (like React reconciliation)
 * - Sortable columns
 */
function makeGrafanaTableHtml() {
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: sans-serif; padding: 20px; }
        .table-wrap { width: 900px; }
        [role="columnheader"], [role="cell"] {
          flex: 1;
          padding: 8px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        [role="columnheader"] {
          font-weight: bold;
          background: #f4f4f4;
          cursor: pointer;
          user-select: none;
          border-bottom: 2px solid #ddd;
        }
        [role="columnheader"]:hover { background: #e8e8e8; }
        [role="columnheader"].sorted-asc::after { content: ' ▲'; }
        [role="columnheader"].sorted-desc::after { content: ' ▼'; }
        [role="cell"] { border-bottom: 1px solid #eee; }
        [role="row"]:not(.header-row) { position: absolute; left: 0; width: 100%; display: flex; }
        .header-row { display: flex; width: 100%; }
        #scroll-container {
          position: relative;
          height: ${VIEWPORT_HEIGHT}px;
          width: 100%;
          overflow: hidden auto;
          will-change: transform;
          direction: ltr;
        }
        #inner-container { width: 100%; position: relative; }
      </style>
    </head>
    <body>
      <div class="table-wrap">
        <div role="table" id="the-table">
          <div role="row" class="header-row">
            <div role="columnheader" data-col="name">Name</div>
            <div role="columnheader" data-col="type">Type</div>
            <div role="columnheader" data-col="location">Location</div>
            <div role="columnheader" data-col="value">Value</div>
          </div>
          <div role="rowgroup">
            <div id="scroll-container">
              <div id="inner-container"></div>
            </div>
          </div>
        </div>
      </div>

      <script>
        const ROW_HEIGHT = ${ROW_HEIGHT};
        const VIEWPORT_HEIGHT = ${VIEWPORT_HEIGHT};
        const TOTAL_ROWS = ${TOTAL_ROWS};
        const OVERSCAN = ${OVERSCAN};

        const types = ['Dashboard', 'Folder', 'Panel', 'Alert', 'Plugin'];
        const locations = ['General', 'Monitoring', 'Alerts', 'Infrastructure', 'Application'];

        let data = [];
        for (let i = 0; i < TOTAL_ROWS; i++) {
          data.push({
            name: 'Item ' + String(i).padStart(3, '0'),
            type: types[i % types.length],
            location: locations[i % locations.length],
            value: String(i * 7 + 13),
          });
        }

        let sortCol = null;
        let sortDir = 'asc';

        const scrollContainer = document.getElementById('scroll-container');
        const innerContainer = document.getElementById('inner-container');
        let pendingRender = null;

        innerContainer.style.height = (TOTAL_ROWS * ROW_HEIGHT) + 'px';

        function render() {
          const scrollTop = scrollContainer.scrollTop;
          const firstVisible = Math.floor(scrollTop / ROW_HEIGHT);
          const lastVisible = Math.ceil((scrollTop + VIEWPORT_HEIGHT) / ROW_HEIGHT) - 1;
          const startIdx = Math.max(0, firstVisible - OVERSCAN);
          const endIdx = Math.min(TOTAL_ROWS - 1, lastVisible + OVERSCAN);

          // Remove rows outside the range (recycling)
          const existing = innerContainer.querySelectorAll('[role="row"]');
          existing.forEach(row => {
            const idx = parseInt(row.dataset.logicalIndex, 10);
            if (idx < startIdx || idx > endIdx) {
              row.remove();
            }
          });

          // Add rows inside the range that don't exist yet
          for (let i = startIdx; i <= endIdx; i++) {
            if (innerContainer.querySelector('[role="row"][data-logical-index="' + i + '"]')) continue;

            const row = document.createElement('div');
            row.setAttribute('role', 'row');
            row.dataset.logicalIndex = String(i);
            row.dataset.testid = 'search-row-' + data[i].name.replace(/\\s+/g, '-');
            row.style.position = 'absolute';
            row.style.left = '0px';
            row.style.top = (i * ROW_HEIGHT) + 'px';
            row.style.height = ROW_HEIGHT + 'px';
            row.style.width = '100%';
            row.style.display = 'flex';

            const d = data[i];
            ['name', 'type', 'location', 'value'].forEach(col => {
              const cell = document.createElement('div');
              cell.setAttribute('role', 'cell');
              cell.textContent = d[col];
              row.appendChild(cell);
            });

            innerContainer.appendChild(row);
          }
        }

        // Async rendering like React: scroll → requestAnimationFrame → DOM update
        scrollContainer.addEventListener('scroll', () => {
          if (pendingRender) cancelAnimationFrame(pendingRender);
          pendingRender = requestAnimationFrame(() => {
            pendingRender = null;
            render();
          });
        });

        render(); // initial synchronous render

        // Sorting: click header to sort
        document.querySelectorAll('[role="columnheader"]').forEach(header => {
          header.addEventListener('click', () => {
            const col = header.dataset.col;
            if (sortCol === col) {
              sortDir = sortDir === 'asc' ? 'desc' : 'asc';
            } else {
              sortCol = col;
              sortDir = 'asc';
            }

            document.querySelectorAll('[role="columnheader"]').forEach(h => {
              h.classList.remove('sorted-asc', 'sorted-desc');
            });
            header.classList.add('sorted-' + sortDir);

            data.sort((a, b) => {
              const va = a[col], vb = b[col];
              const cmp = col === 'value'
                ? (parseInt(va, 10) - parseInt(vb, 10))
                : va.localeCompare(vb);
              return sortDir === 'asc' ? cmp : -cmp;
            });

            innerContainer.querySelectorAll('[role="row"]').forEach(r => r.remove());
            render();
          });
        });
      </script>
    </body>
    </html>
  `;
}

function grafanaTableConfig(): TableConfig {
  const viewport: ViewportStrategy = {
    getVisibleRowIndices: async ({ root, config }: TableContext) => {
      return root.evaluate((el: HTMLElement, rowSel: string) => {
        const scroller = el.querySelector('[role="rowgroup"] > div');
        const rows = Array.from(el.querySelectorAll(rowSel));
        const scrollerRect = scroller?.getBoundingClientRect() ?? null;
        const visible: number[] = [];
        rows.forEach((row, index) => {
          if (!scrollerRect) { visible.push(index); return; }
          const rect = row.getBoundingClientRect();
          if (rect.height === 0) return;
          if (rect.bottom > scrollerRect.top && rect.top < scrollerRect.bottom) {
            visible.push(index);
          }
        });
        return visible;
      }, config.rowSelector as string);
    },
    scrollToRow: async ({ root }: TableContext, rowIndex: number) => {
      await root.evaluate((el: HTMLElement, args: { idx: number }) => {
        const scroller = el.querySelector('[role="rowgroup"] > div') as HTMLElement;
        if (!scroller) return;
        scroller.scrollTop = Math.max(0, args.idx * 36 - 20);
      }, { idx: rowIndex });
      await root.page().waitForTimeout(50);
    },
  };

  return {
    rowSelector: '[role="rowgroup"] [role="row"]',
    cellSelector: '[role="cell"]',
    headerSelector: '[role="columnheader"]',
    maxPages: 500,
    strategies: {
      viewport,
      resolveRowIndex: async (row: Locator): Promise<RowIndexResult | undefined> => {
        const top = await row.evaluate((el: HTMLElement) => parseFloat(el.style.top));
        if (!Number.isFinite(top)) return undefined;
        const height = await row.evaluate(
          (el: HTMLElement) => el.getBoundingClientRect().height || 36,
        );
        return Math.round(top / height);
      },
      pagination: PaginationStrategies.infiniteScroll({
        action: 'js-scroll',
        scrollTarget: (root: Locator) => root.locator('[role="rowgroup"] > div').first(),
        scrollAmount: 100,
        stabilization: StabilizationStrategies.contentChanged({
          scope: 'all',
          timeout: 5000,
        }),
      }),
    },
  };
}

/**
 * Builds a variant where scrolling updates style.top immediately but defers
 * cell content via setTimeout — simulating React's async reconciliation in
 * react-window / react-virtuoso. Without contentReady, atomic toJSON captures
 * stale cell content from the previous occupant of the DOM slot.
 */
function makeAsyncContentTableHtml(opts?: { contentDelay?: number }) {
  const contentDelay = opts?.contentDelay ?? 30;
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: sans-serif; padding: 20px; }
        .table-wrap { width: 900px; }
        [role="columnheader"], [role="cell"] {
          flex: 1; padding: 8px; overflow: hidden;
          text-overflow: ellipsis; white-space: nowrap;
        }
        [role="columnheader"] { font-weight: bold; background: #f4f4f4; border-bottom: 2px solid #ddd; }
        [role="cell"] { border-bottom: 1px solid #eee; }
        [role="row"]:not(.header-row) { position: absolute; left: 0; width: 100%; display: flex; }
        .header-row { display: flex; width: 100%; }
        #scroll-container-async {
          position: relative; height: ${VIEWPORT_HEIGHT}px; width: 100%;
          overflow: hidden auto; will-change: transform; direction: ltr;
        }
        #inner-container-async { width: 100%; position: relative; }
      </style>
    </head>
    <body>
      <div class="table-wrap">
        <div role="table" id="the-table">
          <div role="row" class="header-row">
            <div role="columnheader">Name</div>
            <div role="columnheader">Value</div>
          </div>
          <div role="rowgroup">
            <div id="scroll-container-async">
              <div id="inner-container-async"></div>
            </div>
          </div>
        </div>
      </div>

      <script>
        const ROW_HEIGHT = ${ROW_HEIGHT};
        const TOTAL_ROWS = ${TOTAL_ROWS};
        const VIEWPORT_HEIGHT = ${VIEWPORT_HEIGHT};
        const OVERSCAN = ${OVERSCAN};

        const data = [];
        for (let i = 0; i < TOTAL_ROWS; i++) {
          data.push({ name: 'Row-' + String(i).padStart(3, '0'), value: String(i) });
        }

        const scrollContainer = document.getElementById('scroll-container-async');
        const innerContainer = document.getElementById('inner-container-async');
        innerContainer.style.height = (TOTAL_ROWS * ROW_HEIGHT) + 'px';

        // Pool of reusable row elements — simulates react-window's slot reuse
        const pool = [];
        const POOL_SIZE = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + 2 * OVERSCAN;
        for (let i = 0; i < POOL_SIZE; i++) {
          const row = document.createElement('div');
          row.setAttribute('role', 'row');
          row.style.position = 'absolute';
          row.style.left = '0px';
          row.style.height = ROW_HEIGHT + 'px';
          row.style.width = '100%';
          row.style.display = 'flex';
          const nameCell = document.createElement('div');
          nameCell.setAttribute('role', 'cell');
          const valueCell = document.createElement('div');
          valueCell.setAttribute('role', 'cell');
          row.appendChild(nameCell);
          row.appendChild(valueCell);
          row.dataset.logicalIndex = String(i);
          pool.push(row);
          innerContainer.appendChild(row);
        }

        let contentTimers = [];

        function render() {
          // Cancel any pending content updates
          contentTimers.forEach(t => clearTimeout(t));
          contentTimers = [];

          const scrollTop = scrollContainer.scrollTop;
          const firstVisible = Math.floor(scrollTop / ROW_HEIGHT);
          const startIdx = Math.max(0, firstVisible - OVERSCAN);

          for (let slot = 0; slot < pool.length; slot++) {
            const dataIdx = startIdx + slot;
            const row = pool[slot];
            if (dataIdx >= TOTAL_ROWS) {
              row.style.display = 'none';
              continue;
            }
            row.style.display = 'flex';

            // Position updates SYNCHRONOUSLY (like react-window)
            row.style.top = (dataIdx * ROW_HEIGHT) + 'px';
            row.dataset.logicalIndex = String(dataIdx);

            // Content updates ASYNCHRONOUSLY (like React reconciliation)
            const d = data[dataIdx];
            const cells = row.querySelectorAll('[role="cell"]');
            contentTimers.push(setTimeout(() => {
              cells[0].textContent = d.name;
              cells[1].textContent = d.value;
            }, ${contentDelay}));
          }
        }

        scrollContainer.addEventListener('scroll', () => {
          requestAnimationFrame(render);
        });

        // Initial render — synchronous content for first batch
        for (let slot = 0; slot < pool.length && slot < TOTAL_ROWS; slot++) {
          const row = pool[slot];
          row.style.top = (slot * ROW_HEIGHT) + 'px';
          row.dataset.logicalIndex = String(slot);
          const cells = row.querySelectorAll('[role="cell"]');
          cells[0].textContent = data[slot].name;
          cells[1].textContent = data[slot].value;
        }
      </script>
    </body>
    </html>
  `;
}

function asyncContentConfig(opts?: {
  contentReady?: boolean | 'mutationSettled' | 'until';
  positionOnlyStabilization?: boolean;
}): TableConfig {
  const isMutation = opts?.contentReady === 'mutationSettled';
  const viewport: ViewportStrategy = {
    getVisibleRowIndices: async ({ root, config }: TableContext) => {
      return root.evaluate((el: HTMLElement, rowSel: string) => {
        const scroller = el.querySelector('#scroll-container-async');
        const rows = Array.from(el.querySelectorAll(rowSel));
        const scrollerRect = scroller?.getBoundingClientRect() ?? null;
        const visible: number[] = [];
        rows.forEach((row, index) => {
          if (!scrollerRect) { visible.push(index); return; }
          const rect = row.getBoundingClientRect();
          if (rect.height === 0) return;
          if (rect.bottom > scrollerRect.top && rect.top < scrollerRect.bottom) {
            visible.push(index);
          }
        });
        return visible;
      }, config.rowSelector as string);
    },
    scrollToRow: async ({ root }: TableContext, rowIndex: number) => {
      await root.evaluate((el: HTMLElement, args: { idx: number }) => {
        const scroller = el.querySelector('#scroll-container-async') as HTMLElement;
        if (!scroller) return;
        scroller.scrollTop = Math.max(0, args.idx * 36 - 20);
      }, { idx: rowIndex });
      await root.page().waitForTimeout(50);
    },
  };

  // For mutationSettled: wait just for rAF to update positions, not for
  // content text. Returns false when scrollTop didn't move (EOF). This lets
  // contentReady's MutationObserver catch the in-flight content mutation.
  const stabilization: StabilizationStrategy = opts?.positionOnlyStabilization
    ? async (ctx, action) => {
        const pre = await ctx.root.locator('#scroll-container-async').evaluate(
          (el: HTMLElement) => el.scrollTop,
        );
        await action();
        await ctx.page.waitForTimeout(50);
        const post = await ctx.root.locator('#scroll-container-async').evaluate(
          (el: HTMLElement) => el.scrollTop,
        );
        return post !== pre;
      }
    : StabilizationStrategies.contentChanged({ scope: 'all', timeout: 5000 });

  return {
    rowSelector: '#inner-container-async [role="row"]',
    cellSelector: '[role="cell"]',
    headerSelector: '[role="columnheader"]',
    maxPages: 500,
    strategies: {
      viewport,
      resolveRowIndex: async (row: Locator): Promise<RowIndexResult | undefined> => {
        const top = await row.evaluate((el: HTMLElement) => parseFloat(el.style.top));
        if (!Number.isFinite(top)) return undefined;
        return Math.round(top / ROW_HEIGHT);
      },
      ...(isMutation ? {
        contentReady: Strategies.ContentReady.mutationSettled({ timeout: 500, quietPeriod: 50 }),
      } : opts?.contentReady === 'until' ? {
        contentReady: Strategies.ContentReady.until(
          (row) => row.children[1]?.textContent === (row as HTMLElement).dataset.logicalIndex,
          { timeout: 1000 },
        ),
      } : opts?.contentReady ? {
        contentReady: Strategies.ContentReady.textStable({ timeout: 500, interval: 30 }),
      } : {}),
      pagination: PaginationStrategies.infiniteScroll({
        action: 'js-scroll',
        scrollTarget: (root: Locator) => root.locator('#scroll-container-async').first(),
        scrollAmount: 100,
        stabilization,
      }),
    },
  };
}

test.describe('Grafana-style virtualized table (#417)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setContent(makeGrafanaTableHtml());
    await page.waitForSelector('[role="row"]');
  });

  test('map() collects all rows from a recycling virtualized table', async ({ page }) => {
    const table = useTable(page.locator('#the-table'), grafanaTableConfig());
    await table.init();

    const rows = await table.map(async ({ row }) => {
      return await row.toJSON();
    }, { concurrency: 'sequential' });

    expect(rows.length).toBe(TOTAL_ROWS);

    const names = rows.map((r: Record<string, string>) => r.Name);
    const uniqueNames = new Set(names);
    expect(uniqueNames.size).toBe(TOTAL_ROWS);

    expect(names).toContain('Item 000');
    expect(names).toContain('Item 099');
  });

  test('membership is consistent between unsorted and sorted snapshots', async ({ page }) => {
    test.slow(); // two full iterations + sort on slow CI
    const table = useTable(page.locator('#the-table'), grafanaTableConfig());
    await table.init();

    const unsortedRows = await table.map(async ({ row }) => {
      return await row.toJSON();
    }, { concurrency: 'sequential' });

    // Reset scroll to top and wait for the virtualizer to render top-of-list rows
    const scroller = page.locator('#scroll-container');
    await scroller.evaluate((el: HTMLElement) => { el.scrollTop = 0; });
    await expect(page.locator('[role="rowgroup"] [role="row"][data-logical-index="0"]'))
      .toBeAttached();

    // Sort by Name descending — click twice (first asc, then desc)
    const nameHeader = page.locator('[role="columnheader"][data-col="name"]');
    await nameHeader.click();
    await nameHeader.click();
    await expect(nameHeader).toHaveClass(/sorted-desc/);

    const table2 = useTable(page.locator('#the-table'), grafanaTableConfig());
    await table2.init();

    const sortedRows = await table2.map(async ({ row }) => {
      return await row.toJSON();
    }, { concurrency: 'sequential' });

    expect(sortedRows.length).toBe(unsortedRows.length);

    const unsortedNames = new Set(unsortedRows.map((r: Record<string, string>) => r.Name));
    const sortedNames = new Set(sortedRows.map((r: Record<string, string>) => r.Name));
    expect(sortedNames).toEqual(unsortedNames);
  });

  test('final scan collects overscan rows not deferred by viewport filter', async ({ page }) => {
    // Use a small scrollAmount so at EOF some overscan rows may sit below
    // the visible area. Without the final-scan fix, those rows would be
    // deferred with no further page to pick them up.
    const config = grafanaTableConfig();
    const table = useTable(page.locator('#the-table'), {
      ...config,
      strategies: {
        ...config.strategies,
        pagination: PaginationStrategies.infiniteScroll({
          action: 'js-scroll',
          scrollTarget: (root: Locator) => root.locator('[role="rowgroup"] > div').first(),
          scrollAmount: 50,
          stabilization: StabilizationStrategies.contentChanged({
            scope: 'all',
            timeout: 2000,
          }),
        }),
      },
    });
    await table.init();

    const rows = await table.map(async ({ row }) => {
      return await row.toJSON();
    }, { concurrency: 'sequential' });

    expect(rows.length).toBe(TOTAL_ROWS);
  });

  test('scroll-position EOF detection continues past stabilization timeout', async ({ page }) => {
    const alwaysTimeoutStabilization: StabilizationStrategy = async (_ctx, action) => {
      await action();
      return false;
    };

    const config = grafanaTableConfig();
    const table = useTable(page.locator('#the-table'), {
      ...config,
      maxPages: 1000,
      strategies: {
        ...config.strategies,
        pagination: PaginationStrategies.infiniteScroll({
          action: 'js-scroll',
          scrollTarget: (root: Locator) => root.locator('[role="rowgroup"] > div').first(),
          scrollAmount: 200,
          stabilization: alwaysTimeoutStabilization,
        }),
      },
    });
    await table.init();

    const rows = await table.map(async ({ row }) => {
      return await row.toJSON();
    }, { concurrency: 'sequential' });

    expect(rows.length).toBe(TOTAL_ROWS);
  });
});

test.describe('contentReady strategy (#417 content staleness)', () => {
  test('textStable captures correct content from async-rendering virtualizer', async ({ page }) => {
    await page.setContent(makeAsyncContentTableHtml());
    await page.waitForSelector('[role="row"]');
    const table = useTable(page.locator('#the-table'), asyncContentConfig({ contentReady: true }));
    await table.init();

    const rows = await table.map(async ({ row }) => {
      return await row.toJSON({ atomic: true });
    }, { concurrency: 'sequential' });

    expect(rows.length).toBe(TOTAL_ROWS);

    const names = rows.map((r: Record<string, string>) => r.Name);
    const uniqueNames = new Set(names);
    expect(uniqueNames.size).toBe(TOTAL_ROWS);

    expect(names).toContain('Row-000');
    expect(names).toContain('Row-099');
  });

  test('mutationSettled captures correct content from async-rendering virtualizer', { timeout: 60000 }, async ({ page }) => {
    // Use a 100ms content delay with position-only stabilization so the
    // MutationObserver is installed while content is still pending (~40ms
    // Playwright overhead < 100ms delay). The observer catches the actual
    // DOM mutation rather than seeing "already settled".
    await page.setContent(makeAsyncContentTableHtml({ contentDelay: 100 }));
    await page.waitForSelector('[role="row"]');
    const table = useTable(page.locator('#the-table'), asyncContentConfig({
      contentReady: 'mutationSettled',
      positionOnlyStabilization: true,
    }));
    await table.init();

    const rows = await table.map(async ({ row }) => {
      return await row.toJSON({ atomic: true });
    }, { concurrency: 'sequential' });

    expect(rows.length).toBe(TOTAL_ROWS);

    const names = rows.map((r: Record<string, string>) => r.Name);
    const uniqueNames = new Set(names);
    expect(uniqueNames.size).toBe(TOTAL_ROWS);

    expect(names).toContain('Row-000');
    expect(names).toContain('Row-099');
  });
});

test.describe('contentReady.until (#487)', () => {
  test('awaits async false results until the readiness deadline (#551)', async ({ page }) => {
    await page.setContent('<div id="ready-row">loading</div>');
    const started = Date.now();
    await Strategies.ContentReady.until(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
      return false;
    }, { timeout: 250, interval: 10 })(page.locator('#ready-row'), page);
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
  });

  test('awaits a Promise returned by a regular function and retries false results (#551)', async ({ page }) => {
    await page.setContent('<div id="ready-row" data-checks="0">loading</div>');
    const row = page.locator('#ready-row');
    await Strategies.ContentReady.until(el => new Promise(resolve => {
      setTimeout(() => {
        const checks = Number(el.getAttribute('data-checks')) + 1;
        el.setAttribute('data-checks', String(checks));
        resolve(checks >= 2);
      }, 25);
    }), { timeout: 1000, interval: 10 })(row, page);
    expect(await row.getAttribute('data-checks')).toBe('2');
  });

  test('propagates an async predicate rejection (#551)', async ({ page }) => {
    await page.setContent('<div id="ready-row">loading</div>');
    await expect(Strategies.ContentReady.until(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
      throw new Error('readiness failed');
    }, { timeout: 1000 })(page.locator('#ready-row'), page)).rejects.toThrow('readiness failed');
  });

  test('bounds a pending native-locator predicate without polling again after timeout (#551)', async ({ page }) => {
    await page.setContent('<div id="ready-row" data-checks="0">loading</div>');
    const row = page.locator('#ready-row');
    const started = Date.now();
    await Strategies.ContentReady.until(async el => {
      el.setAttribute('data-checks', String(Number(el.getAttribute('data-checks')) + 1));
      await new Promise(resolve => setTimeout(resolve, 1000));
      return false;
    }, { timeout: 150, interval: 10 })(row, page);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(Date.now() - started).toBeLessThan(900);
    await page.waitForTimeout(1100);
    expect(await row.getAttribute('data-checks')).toBe('1');
  });

  test('fallback treats a DOM element returned by an async predicate as truthy', async ({ page }) => {
    await page.setContent('<div id="ready-row"><span class="ready">ready</span></div>');
    const row = page.locator('#ready-row');
    let evaluations = 0;
    const results: unknown[] = [];
    const target = {
      evaluate: async (...args: Parameters<Locator['evaluate']>) => {
        evaluations++;
        const result = await row.evaluate(...args);
        results.push(result);
        return result;
      },
    } as Locator;
    await Strategies.ContentReady.until(async (el, selector) => el.querySelector(selector), {
      arg: '.ready', timeout: 100, interval: 10,
    })(target, page);
    expect(evaluations).toBe(1);
    expect(results).toEqual([true]);
  });

  test('fallback resolves at its deadline when an async predicate never settles', async ({ page }) => {
    await page.setContent('<div id="ready-row">loading</div>');
    const row = page.locator('#ready-row');
    const target = { evaluate: row.evaluate.bind(row) } as Locator;
    await Strategies.ContentReady.until(() => new Promise(() => {}), { timeout: 50 })(target, page);
  });

  test('fallback preserves function truthiness and method-shorthand predicates', async ({ page }) => {
    await page.setContent('<div id="ready-row">ready</div>');
    const row = page.locator('#ready-row');
    const results: unknown[] = [];
    const target = {
      evaluate: async (...args: Parameters<Locator['evaluate']>) => {
        const result = await row.evaluate(...args);
        results.push(result);
        return result;
      },
    } as Locator;
    const predicates = {
      ready(el: HTMLElement | SVGElement) { return el.textContent === 'ready' ? () => true : null; },
      async asyncReady(el: HTMLElement | SVGElement) { return el.querySelector('span') ?? (() => true); },
    };
    for (const predicate of [predicates.ready, predicates.asyncReady]) {
      await Strategies.ContentReady.until(predicate, { timeout: 100 })(target, page);
    }
    expect(results).toEqual([true, true]);
  });

  for (const fallback of [false, true]) {
    const mode = fallback ? 'evaluate fallback' : 'full locator';

    test(`${mode} waits for replacement row content and forwards arg`, async ({ page }) => {
      await page.setContent('<div id="ready-row">loading</div>');
      const row = page.locator('#ready-row');
      const target = fallback ? { evaluate: row.evaluate.bind(row) } as Locator : row;
      await page.evaluate(() => {
        setTimeout(() => {
          const replacement = document.createElement('div');
          replacement.id = 'ready-row';
          replacement.textContent = 'ready';
          document.querySelector('#ready-row')!.replaceWith(replacement);
        }, 100);
      });

      await Strategies.ContentReady.until((el, expected) => el.textContent === expected, {
        arg: 'ready', timeout: 1000, interval: 10,
      })(target, page);
      expect(await row.textContent()).toBe('ready');
    });

    test(`${mode} resolves when an absent row exceeds the readiness budget`, async ({ page }) => {
      await page.setContent('<div>No rows</div>');
      const row = page.locator('#missing-row');
      const target = fallback ? { evaluate: row.evaluate.bind(row) } as Locator : row;
      await Strategies.ContentReady.until(() => true, { timeout: 50 })(target, page);
    });
  }

  test('waits in the browser until the recycled row shows its own content', { timeout: 60000 }, async ({ page }) => {
    // Same setup as mutationSettled: content lands 100ms after the row moves,
    // and stabilization only waits for the position change.
    await page.setContent(makeAsyncContentTableHtml({ contentDelay: 100 }));
    await page.waitForSelector('[role="row"]');
    const table = useTable(page.locator('#the-table'), asyncContentConfig({
      contentReady: 'until',
      positionOnlyStabilization: true,
    }));
    await table.init();

    const rows = await table.map(async ({ row }) => {
      return await row.toJSON({ atomic: true });
    }, { concurrency: 'sequential' });

    expect(rows.length).toBe(TOTAL_ROWS);
    for (const [i, r] of (rows as Record<string, string>[]).entries()) {
      expect(r).toEqual({ Name: `Row-${String(i).padStart(3, '0')}`, Value: String(i) });
    }
  });
});
