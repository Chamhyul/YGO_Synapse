'use strict';

const { before, after, test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

function sharedChromium(launchOptions) {
    let browser;
    before(async () => { browser = await chromium.launch(launchOptions); });
    after(async () => { await browser?.close(); });
    return () => browser;
}

function isolatedBrowserTest(launchOptions) {
    const getBrowser = sharedChromium(launchOptions);
    return (name, run) => test(name, async t => {
        await run({
            async newContext(options) {
                const context = await getBrowser().newContext(options);
                t.after(() => context.close());
                return context;
            },
            async newPage(options) {
                const page = await getBrowser().newPage(options);
                t.after(async () => {
                    if (!page.isClosed()) await page.close();
                });
                return page;
            },
        });
    });
}

async function captureScreenshot(target, fallbackDirectory, file, options) {
    if (process.env.BROWSER_SCREENSHOTS !== '1') return;
    const directory = process.env.TEST_ARTIFACT_DIR || fallbackDirectory;
    await fs.mkdir(directory, { recursive: true });
    await target.screenshot({ ...options, path: path.join(directory, file) });
}

module.exports = { sharedChromium, isolatedBrowserTest, captureScreenshot };
