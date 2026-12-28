// Keep audit screenshots separate from earlier release evidence.
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');
const target = process.env.APP_AUDIT_DIR;
if (target) {
  const name = path.basename(process.argv[1], path.extname(process.argv[1]));
  const directory = path.join(target, 'screenshots', name);
  const patchPage = page => {
    const screenshot = page.screenshot.bind(page);
    page.screenshot = options => {
      if (options?.path) {
        fs.mkdirSync(directory, {recursive: true});
        options = {...options, path: path.join(directory, path.basename(options.path))};
      }
      return screenshot(options);
    };
    return page;
  };
  const launch = playwright.chromium.launch.bind(playwright.chromium);
  playwright.chromium.launch = async options => {
    const browser = await launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      const newPage = context.newPage.bind(context);
      context.newPage = async () => patchPage(await newPage());
      return context;
    };
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async options => patchPage(await newPage(options));
    return browser;
  };
}
