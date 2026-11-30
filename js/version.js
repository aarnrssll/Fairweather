// Replaced with the commit id by the deploy workflow (.github/workflows/pages.yml).
const STAMP = '__BUILD__';
export const BUILD = STAMP.startsWith('__') ? 'dev' : STAMP;
