// Puppeteer config for every script here (slideshows, pins, X cards, headers…).
// When the browser Puppeteer downloads into ~/.cache/puppeteer is missing
// (e.g. cleared to free disk), fall back to the installed Google Chrome
// instead of failing with "Could not find Chrome".
const fs = require('fs');
const os = require('os');
const path = require('path');

const cache = path.join(os.homedir(), '.cache', 'puppeteer');
const systemChrome = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].find((p) => fs.existsSync(p));

const hasDownloaded = fs.existsSync(path.join(cache, 'chrome'));

module.exports = !hasDownloaded && systemChrome && !process.env.PUPPETEER_EXECUTABLE_PATH
  ? { executablePath: systemChrome }
  : {};
