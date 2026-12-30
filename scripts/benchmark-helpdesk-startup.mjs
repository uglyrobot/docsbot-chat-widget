// Cold entry of the shipped bundles. Only a loopback web server and intercepted
// synthetic widget configuration are available to the browser.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { mockWidgetConfig } from '../tests/accessibility/helpers/widgetMocks.mjs';

const trials = Number(process.argv[3] || 48);
assert.ok(process.argv[2], 'Pass the main build path, e.g. ../main-widget/build/chat.js');
assert.ok(Number.isInteger(trials) && trials > 0 && trials <= 300);
function asset(path) {
	const bytes = readFileSync(path);
	return {
		bytes: bytes.length, gzip: gzipSync(bytes, { level: 9 }),
		hash: createHash('sha256').update(bytes).digest('hex')
	};
}
const base = asset(process.argv[2]);
const candidate = asset(new URL('../build/chat.js', import.meta.url));
const targets = { main: base, off: candidate, on: candidate };
function chunks(filepath) {
	const directory = dirname(filepath);
	return new Map(readdirSync(directory).filter(name => /^[0-9]+\.[a-f0-9]+\.js$/.test(name))
		.map(name => [name, asset(join(directory, name))]));
}
const shared = chunks(fileURLToPath(new URL('../build/chat.js', import.meta.url)));
const scripts = { main: chunks(process.argv[2]), off: shared, on: shared };
const server = createServer((request, response) => {
	const match = /^\/(main|off|on)\/(index\.html|chat\.js|[0-9]+\.[a-f0-9]+\.js)$/.exec(request.url);
	if (!match || request.method !== 'GET') return response.writeHead(404).end();
	const [, name, filename] = match;
	response.setHeader('Cache-Control', 'no-store');
	if (filename !== 'index.html') {
		const body = (filename === 'chat.js' ? targets[name] : scripts[name].get(filename))?.gzip;
		if (!body) return response.writeHead(404).end();
		response.setHeader('Access-Control-Allow-Origin', '*');
		response.setHeader('Timing-Allow-Origin', '*');
		return response.writeHead(200, {
			'Content-Type': 'text/javascript', 'Content-Length': body.length,
			'Content-Encoding': 'gzip'
		}).end(body);
	}
	return response.writeHead(200, { 'Content-Type': 'text/html' }).end(
		'<!doctype html><html lang="en"><head><title>Demo</title>' +
		'<meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
		'<body style="margin:0"><div id="docsbot-widget-embed" style="height:95dvh;max-width:420px"></div>' +
		'<script src="chat.js"></script><script>DocsBotAI.mount({id:"test/bench",options:{isAgent:true}})</script></body></html>'
	);
});
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM_PATH,
	args: ['--disable-background-networking', '--disable-component-update',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

async function measure(name, narrow) {
	const context = await browser.newContext({
		serviceWorkers: 'block', viewport: narrow ? { width: 390, height: 844 } : { width: 1366, height: 900 },
		isMobile: narrow, hasTouch: narrow
	});
	try {
		const page = await context.newPage();
		const errors = [];
		let configs = 0;
		const loaded = [];
		page.on('pageerror', error => errors.push(error.message));
		page.on('requestfailed', request => {
			if (request.resourceType() === 'script') errors.push('Startup script unavailable');
		});
		await page.routeWebSocket('**/*', socket => {
			errors.push('Unexpected WebSocket');
			socket.close();
		});
		await page.route('**/*', route => {
			const url = new URL(route.request().url());
			if (url.origin === origin) return route.continue();
			if (url.origin === 'https://widget.docsbot.ai' && scripts[name].has(url.pathname.slice(1))) {
				loaded.push(scripts[name].get(url.pathname.slice(1)));
				// Keep the public path in the file intact. The real body travels over local HTTP.
				return route.fulfill({ status: 302, headers: { Location: origin + '/' + name + url.pathname } });
			}
			if (url.href === 'https://docsbot.ai/api/widget/test/bench') {
				configs++;
				return route.fulfill({
					headers: { 'access-control-allow-origin': origin },
					json: { ...mockWidgetConfig, questions: [], isAgent: true, useEscalation: true,
						...(name === 'on' && { helpdesk: { enabled: true, mode: 'live' } }) }
				});
			}
			if (['xhr', 'fetch', 'script', 'websocket'].includes(route.request().resourceType())) {
				errors.push('Unexpected ' + route.request().resourceType() + ' ' + url.pathname);
			}
			return route.abort();
		});
		const cdp = await context.newCDPSession(page);
		await cdp.send('Network.enable');
		await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
		if (narrow) {
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false, latency: 80, downloadThroughput: 400000, uploadThroughput: 200000
			});
		}
		await page.addInitScript(() => {
			const ready = () => {
				const mount = document.getElementById('docsbot-widget-embed');
				const root = mount?.querySelector('#docsbotai-root')?.shadowRoot || mount;
				const input = root?.querySelector('textarea');
				if (!input || input.disabled || input.readOnly || !input.getClientRects().length) {
					requestAnimationFrame(ready);
					return;
				}
				const rect = input.getBoundingClientRect();
				const top = root.elementFromPoint ? root : document;
				const hit = top.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
				if (hit !== input) {
					requestAnimationFrame(ready);
					return;
				}
				window.visibleAt = performance.now();
				input.addEventListener('input', event => {
					requestAnimationFrame(() => requestAnimationFrame(() => {
						window.inputFrames = performance.now() - event.timeStamp;
					}));
				}, { once: true });
			};
			requestAnimationFrame(ready);
		});
		await page.goto(origin + '/' + name + '/index.html');
		const input = page.locator('#docsbot-widget-embed textarea').last();
		await input.waitFor({ timeout: 10000 });
		await page.waitForFunction(() => window.visibleAt > 0, null, { timeout: 4000 });
		if (narrow) await input.tap();
		else await input.click();
		await page.keyboard.press('h');
		await page.waitForFunction(() => window.inputFrames > 0, null, { timeout: 4000 });
		// The first character must survive lazy initialization. Use the completed
		// resource entries rather than assuming the screen waits for every module.
		await page.waitForFunction(count => performance.getEntriesByType('resource')
			.filter(r => r.initiatorType === 'script').length === count, loaded.length + 1, { timeout: 10000 });
		assert.equal(await input.inputValue(), 'h');
		assert.equal(configs, 1);
		assert.deepEqual(errors, []);
		const values = await page.evaluate(() => {
			const scripts = performance.getEntriesByType('resource').filter(r => r.initiatorType === 'script');
			const timing = scripts.find(r => r.name.endsWith('/chat.js'));
			return {
				bytes: timing.decodedBodySize, gzip: timing.encodedBodySize,
				downloadMs: timing.responseEnd - timing.startTime,
				scriptsAtMs: Math.max(...scripts.map(r => r.responseEnd)),
				completed: scripts.length,
				readyMs: window.visibleAt, afterDownloadMs: window.visibleAt - timing.responseEnd,
				inputTwoFramesMs: window.inputFrames
			};
		});
		assert.ok(loaded.length > 0, 'Expected lazy production chunks');
		assert.equal(values.completed, loaded.length + 1);
		assert.equal(values.bytes, targets[name].bytes);
		assert.equal(values.gzip, targets[name].gzip.length);
		return { ...values, chunkCount: loaded.length,
			totalGzip: loaded.reduce((sum, x) => sum + x.gzip.length, values.gzip),
			totalBytes: loaded.reduce((sum, x) => sum + x.bytes, values.bytes) };
	} finally {
		await context.close();
	}
}

// Each variant runs equally often first, second and last within each block of six.
const orders = ['main off on', 'on main off', 'off on main', 'main on off', 'off main on', 'on off main'];
try {
	console.log('engine,profile,round,order,entry,sha256,decoded,gzip9,downloadMs,readyMs,afterDownloadMs,inputTwoFramesMs,chunks,requestedGzip,requestedBytes,scriptsAtMs');
	for (let i = 0; i < trials; i++) {
		for (const narrow of i % 2 ? [true, false] : [false, true]) {
			const sequence = orders[(i + (narrow ? 3 : 0)) % orders.length].split(' ');
			for (const [j, name] of sequence.entries()) {
				const r = await measure(name, narrow);
				console.log([browser.version(), narrow ? 'narrow4x' : 'desktop', i + 1, j + 1, name, targets[name].hash,
					r.bytes, r.gzip, r.downloadMs.toFixed(2), r.readyMs.toFixed(2), r.afterDownloadMs.toFixed(2),
					r.inputTwoFramesMs.toFixed(2), r.chunkCount, r.totalGzip, r.totalBytes, r.scriptsAtMs.toFixed(2)].join(','));
			}
		}
	}
} finally {
	await browser.close();
	server.close();
}
