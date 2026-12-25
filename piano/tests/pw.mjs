// Playwright is installed globally on the test machine, where ES module
// imports cannot see it, so load it through require.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');
