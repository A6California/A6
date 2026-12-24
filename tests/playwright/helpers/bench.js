/** Relative to Playwright `baseURL` (local `a6 serve`, not a hosted origin). */
export const BENCH_PATH = '/canvas-bench'

export function benchUrl(search = '') {
  return search ? `${BENCH_PATH}?${search}` : BENCH_PATH
}
