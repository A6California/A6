import { test, expect } from '@playwright/test';
import { benchUrl } from './helpers/bench.js';

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function medianOf(nums) {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

function summarizeDeltas(deltas) {
  const sorted = [...deltas].sort((a, b) => a - b);
  const count = sorted.length;
  const over8_3 = count ? (sorted.filter((d) => d > 8.33).length / count) * 100 : 0;
  const over16_7 = count ? (sorted.filter((d) => d > 16.67).length / count) * 100 : 0;
  return {
    samples: count,
    p50: Number(percentile(sorted, 50).toFixed(2)),
    p95: Number(percentile(sorted, 95).toFixed(2)),
    p99: Number(percentile(sorted, 99).toFixed(2)),
    over8_3Pct: Number(over8_3.toFixed(1)),
    over16_7Pct: Number(over16_7.toFixed(1)),
  };
}

function readCdpMetrics(metrics) {
  const map = new Map(metrics.map((m) => [m.name, m.value]));
  return {
    script: map.get('ScriptDuration') ?? 0,
    layout: map.get('LayoutDuration') ?? 0,
    style: map.get('RecalcStyleDuration') ?? 0,
  };
}

function formatTable(rows) {
  const header = 'gesture | p50(ms) | p95(ms) | p99(ms) | >8.3ms(%) | >16.7ms(%) | script(ms/step) | layout(ms/step) | style(ms/step)';
  const sep = '--------|---------|---------|---------|-----------|------------|-----------------|-----------------|---------------';
  const body = rows.map(
    (r) =>
      `${r.name.padEnd(7)} | ${String(r.p50).padStart(7)} | ${String(r.p95).padStart(7)} | ${String(r.p99).padStart(7)} | ${String(r.over8_3Pct).padStart(9)} | ${String(r.over16_7Pct).padStart(10)} | ${String(r.scriptMs).padStart(15)} | ${String(r.layoutMs).padStart(15)} | ${String(r.styleMs).padStart(13)}`,
  );
  return [header, sep, ...body].join('\n');
}

async function settleRafs(page, count = 2) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

async function waitForCameraSettled(page) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise((resolve) => {
              const s = window.__canvasStore();
              const a = { ...s.camera };
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  const b = window.__canvasStore().camera;
                  resolve(
                    Math.abs(a.x - b.x) < 0.05 &&
                      Math.abs(a.y - b.y) < 0.05 &&
                      Math.abs(a.z - b.z) < 0.0002 &&
                      b.z < 1,
                  );
                });
              });
            }),
        ),
      { timeout: 10000 },
    )
    .toBe(true);
}

async function seedMixedBoard(page) {
  await page.evaluate(() => {
    const store = window.__canvasStore();
    if (typeof window.__resetCanvas === 'function') {
      window.__resetCanvas();
    } else if (typeof store.reset === 'function') {
      store.reset();
    }

    const cols = 15;
    const cellW = 300;
    const cellH = 240;
    const originX = 100;
    const originY = 100;

    // 2 background frames covering rows 2..5 cols 1..5 so note-0 stays outside frames
    for (let f = 0; f < 2; f += 1) {
      store.addShape({
        id: `frame-${f}`,
        type: 'frame',
        x: originX + cellW - 20,
        y: originY + (2 + f * 2) * cellH - 20,
        w: cellW * 5 + 20,
        h: cellH * 2 - 20,
        props: { label: `Section ${f + 1}`, background: '#ffffff' },
        meta: { zIndexHint: 'background' },
      });
    }

    const posAt = (idx) => ({
      x: originX + (idx % cols) * cellW,
      y: originY + Math.floor(idx / cols) * cellH,
    });

    const noteColors = ['blue', 'yellow', 'green', 'purple', 'pink'];
    for (let i = 0; i < 80; i += 1) {
      const { x, y } = posAt(i);
      const isSticky = i % 2 === 1;
      store.addShape({
        id: `note-${i}`,
        type: 'note',
        x,
        y,
        w: 200,
        h: 150,
        props: {
          content: isSticky ? `Sticky ${i}\nKey point` : `Card ${i}: quick canvas bench note`,
          color: noteColors[i % noteColors.length],
          variant: isSticky ? 'sticky' : 'card',
          fontFamily: isSticky ? 'serif' : 'sans',
          textAlign: isSticky ? 'center' : 'left',
          fontSize: isSticky ? 24 : 14,
        },
      });
    }

    for (let i = 0; i < 40; i += 1) {
      const { x, y } = posAt(80 + i);
      store.addShape({
        id: `text-${i}`,
        type: 'text',
        x,
        y,
        w: 240,
        h: 64,
        props: {
          content: `Heading label ${i} — mixed perf text`,
          fontSize: 18,
          color: 'rgba(0, 0, 0, 0.85)',
        },
      });
    }

    for (let i = 0; i < 20; i += 1) {
      const { x, y } = posAt(120 + i);
      store.addShape({
        id: `doc-${i}`,
        type: 'document',
        x,
        y,
        w: 260,
        h: 180,
        props: {
          title: `Doc ${i}`,
          content: `<h1>Document ${i}</h1><h2>Overview</h2><p>Mixed board paragraph with styled block text for layout and style measurements.</p>`,
        },
      });
    }

    const primFills = ['#FAE4E0', '#EDF3FB', '#F0F5EE', '#F3EFFE'];
    for (let i = 0; i < 8; i += 1) {
      const { x, y } = posAt(140 + i);
      store.addShape({
        id: `prim-${i}`,
        type: 'primitive',
        x,
        y,
        w: 140,
        h: 90,
        props: {
          geo: i % 2 === 0 ? 'rectangle' : 'ellipse',
          fill: primFills[i % primFills.length],
          stroke: 'rgba(0,0,0,0.18)',
          strokeWidth: 1.5,
          borderRadius: 8,
        },
      });
    }

    for (let i = 0; i < 50; i += 1) {
      const fromId = `note-${i}`;
      const toId = `note-${i + 1}`;
      const a = posAt(i);
      const b = posAt(i + 1);
      store.addShape({
        id: `arrow-${i}`,
        type: 'arrow',
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        w: Math.max(40, Math.abs(b.x - a.x)),
        h: Math.max(40, Math.abs(b.y - a.y)),
        props: {
          startX: 0,
          startY: 0,
          endX: 1,
          endY: 1,
          startBinding: { shapeId: fromId },
          endBinding: { shapeId: toId },
          routing: 'elbow',
          color: '#2A2928',
          strokeWidth: 2,
          arrowheadEnd: 'arrow',
        },
      });
    }

    store.setCurrentTool('select');
    store.clearSelection();
    store.zoomToFit(window.innerWidth, window.innerHeight);
  });
}

async function runGestureTrials(page, cdp, name, steps, trialFn) {
  const trials = [];
  for (let t = 0; t < 3; t += 1) {
    await settleRafs(page, 2);
    const { metrics: m0 } = await cdp.send('Performance.getMetrics');
    const before = readCdpMetrics(m0);
    const deltas = await trialFn();
    await settleRafs(page, 2);
    const { metrics: m1 } = await cdp.send('Performance.getMetrics');
    const after = readCdpMetrics(m1);

    const summary = summarizeDeltas(deltas);
    trials.push({
      ...summary,
      scriptMs: Number((((after.script - before.script) * 1000) / steps).toFixed(2)),
      layoutMs: Number((((after.layout - before.layout) * 1000) / steps).toFixed(2)),
      styleMs: Number((((after.style - before.style) * 1000) / steps).toFixed(2)),
    });
  }

  for (const trial of trials) {
    expect(trial.samples).toBeGreaterThanOrEqual(10);
  }

  return {
    name,
    samples: medianOf(trials.map((x) => x.samples)),
    p50: medianOf(trials.map((x) => x.p50)),
    p95: medianOf(trials.map((x) => x.p95)),
    p99: medianOf(trials.map((x) => x.p99)),
    over8_3Pct: medianOf(trials.map((x) => x.over8_3Pct)),
    over16_7Pct: medianOf(trials.map((x) => x.over16_7Pct)),
    scriptMs: medianOf(trials.map((x) => x.scriptMs)),
    layoutMs: medianOf(trials.map((x) => x.layoutMs)),
    styleMs: medianOf(trials.map((x) => x.styleMs)),
  };
}

async function startRafSampler(page) {
  await page.evaluate(() => {
    const deltas = [];
    let prev = null;
    let active = true;
    const tick = (now) => {
      if (prev !== null) deltas.push(now - prev);
      prev = now;
      if (active) requestAnimationFrame(tick);
    };
    window.__mixedPerfRaf = {
      stop: () => {
        active = false;
        return deltas;
      },
    };
    requestAnimationFrame(tick);
  });
}

async function stopRafSampler(page) {
  return page.evaluate(() => (window.__mixedPerfRaf ? window.__mixedPerfRaf.stop() : []));
}

test('200-shape mixed board frame budget and layout cost on dot grid', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(benchUrl('test=1'));

  const root = page.locator('.nce-root[data-canvas-ready="true"]');
  await expect(root).toBeVisible({ timeout: 15000 });
  await page.waitForFunction(() => typeof window.__canvasStore === 'function');

  // Switch to dot grid via Shift+G cycle
  await root.focus();
  for (let i = 0; i < 6; i += 1) {
    const mode = await root.getAttribute('data-a6-grid-mode');
    if (mode === 'dots') break;
    await page.keyboard.press('Shift+G');
  }
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'dots');

  await seedMixedBoard(page);
  await waitForCameraSettled(page);

  await expect(page.locator('.nce-shape')).toHaveCount(150, { timeout: 10000 });
  await expect(page.locator('.nce-arrow-layer .nce-arrow')).toHaveCount(50, { timeout: 10000 });

  await page.evaluate(() => document.fonts.ready);
  await settleRafs(page, 2);

  const shapeCount = await page.evaluate(() => Object.keys(window.__canvasStore().shapes).length);
  expect(shapeCount).toBe(200);

  const fitCamera = await page.evaluate(() => ({ ...window.__canvasStore().camera }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');

  // 1. Pan (40 rAF steps)
  const panRow = await runGestureTrials(page, cdp, 'pan', 40, async () => {
    const startCam = await page.evaluate(() => ({ ...window.__canvasStore().camera }));
    const result = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const store = window.__canvasStore();
          const deltas = [];
          let i = 0;
          let prev = null;
          const step = (now) => {
            if (prev !== null) deltas.push(now - prev);
            prev = now;
            if (i >= 40) {
              const end = window.__canvasStore().camera;
              resolve({ deltas, dx: end.x - start.x, dy: end.y - start.y });
              return;
            }
            store.panCamera(-8, -5);
            i += 1;
            requestAnimationFrame(step);
          };
          const start = { ...store.camera };
          requestAnimationFrame(step);
        }),
    );
    expect(Math.hypot(result.dx, result.dy)).toBeGreaterThan(50);
    await page.evaluate((cam) => window.__canvasStore().setCamera(cam), startCam);
    return result.deltas;
  });

  // 2. Zoom (30 rAF steps oscillating camera.z around fitCamera.z)
  const zoomRow = await runGestureTrials(page, cdp, 'zoom', 30, async () => {
    const result = await page.evaluate(
      (baseCam) =>
        new Promise((resolve) => {
          const store = window.__canvasStore();
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const worldCenterX = vw / (2 * baseCam.z) - baseCam.x;
          const worldCenterY = vh / (2 * baseCam.z) - baseCam.y;
          const deltas = [];
          let i = 0;
          let prev = null;
          let minZ = Infinity;
          let maxZ = -Infinity;
          const step = (now) => {
            if (prev !== null) deltas.push(now - prev);
            prev = now;
            if (i >= 30) {
              resolve({ deltas, spanZ: maxZ - minZ });
              return;
            }
            const nextZ = baseCam.z * (1 + 0.35 * Math.sin(((i + 1) / 30) * Math.PI * 2));
            minZ = Math.min(minZ, nextZ);
            maxZ = Math.max(maxZ, nextZ);
            store.setCamera({
              x: vw / (2 * nextZ) - worldCenterX,
              y: vh / (2 * nextZ) - worldCenterY,
              z: nextZ,
            });
            i += 1;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      fitCamera,
    );
    expect(result.spanZ).toBeGreaterThan(fitCamera.z * 0.25);
    await page.evaluate((cam) => window.__canvasStore().setCamera(cam), fitCamera);
    return result.deltas;
  });

  // 3. Single-note drag (40 mouse.move steps + mouse.up + 2 rAF settle)
  const origNote = await page.evaluate(() => {
    const n = window.__canvasStore().shapes['note-0'];
    return { x: n.x, y: n.y };
  });
  const dragRow = await runGestureTrials(page, cdp, 'drag', 40, async () => {
    await page.evaluate(
      ({ x, y }) => {
        const s = window.__canvasStore();
        s.setCurrentTool('select');
        s.clearSelection();
        s.updateShape('note-0', { x, y });
      },
      origNote,
    );
    await settleRafs(page, 2);

    const box = await page.locator('.nce-shape[data-id="note-0"]').boundingBox();
    expect(box).not.toBeNull();
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await startRafSampler(page);

    for (let i = 1; i <= 40; i += 1) {
      await page.mouse.move(startX + i * 2.5, startY + i * 1.5);
      await settleRafs(page, 1);
    }
    await page.mouse.up();
    await settleRafs(page, 2);

    const deltas = await stopRafSampler(page);
    const movedNote = await page.evaluate(() => {
      const n = window.__canvasStore().shapes['note-0'];
      return { x: n.x, y: n.y };
    });
    expect(Math.hypot(movedNote.x - origNote.x, movedNote.y - origNote.y)).toBeGreaterThan(10);

    await page.evaluate(
      ({ x, y }) => {
        const s = window.__canvasStore();
        s.updateShape('note-0', { x, y });
        s.clearSelection();
      },
      origNote,
    );
    return deltas;
  });

  // 4. Plain pointermove hover sweep across shapes (40 mouse.move steps)
  const hoverPoints = await page.evaluate(() => {
    const pts = [];
    const shapes = Array.from(document.querySelectorAll('.nce-shape')).slice(0, 40);
    for (const el of shapes) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight) {
        pts.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }
    }
    return pts;
  });
  expect(hoverPoints.length).toBeGreaterThanOrEqual(20);

  const hoverRow = await runGestureTrials(page, cdp, 'hover', 40, async () => {
    await startRafSampler(page);
    for (let i = 0; i < 40; i += 1) {
      const pt = hoverPoints[i % hoverPoints.length];
      await page.mouse.move(pt.x, pt.y);
      await settleRafs(page, 1);
    }
    const deltas = await stopRafSampler(page);
    const intent = await page.evaluate(() => window.__canvasStore().getPointerIntent());
    expect(Number.isFinite(intent?.cursorPage?.x) && Number.isFinite(intent?.cursorPage?.y)).toBe(true);
    return deltas;
  });

  const rows = [panRow, zoomRow, dragRow, hoverRow];
  const table = formatTable(rows);
  console.log('\n[mixed-200-dot-grid-baseline]\n' + table + '\n');

  test.info().annotations.push({
    type: 'mixed-frame-budget',
    description: JSON.stringify(rows),
  });

  for (const r of rows) {
    for (const key of ['p50', 'p95', 'p99', 'over8_3Pct', 'over16_7Pct', 'scriptMs', 'layoutMs', 'styleMs']) {
      expect(Number.isFinite(r[key])).toBe(true);
      expect(r[key]).toBeGreaterThanOrEqual(0);
    }
    expect(r.p95).toBeLessThan(250);
    expect(r.scriptMs).toBeLessThan(150);
    expect(r.layoutMs).toBeLessThan(100);
    expect(r.styleMs).toBeLessThan(100);
  }
});
