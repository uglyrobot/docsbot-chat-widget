// Run with the local dev server on port 3005. All widget traffic is synthetic.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mockWidgetConfig } from '../tests/accessibility/helpers/widgetMocks.mjs';

const origin = new URL(process.env.WIDGET_TEST_URL || 'http://127.0.0.1:3005')
	.origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM_PATH
});

async function benchmark(turns) {
	const page = await browser.newPage();
	await page.addInitScript((turns) => {
		const messages = {};
		for (let i = 0; i < turns; i++) {
			for (const variant of ['user', 'chatbot']) {
				const id = variant + i;
				messages[id] = {
					id,
					variant,
					timestamp: Date.now(),
					message:
						variant === 'user'
							? 'Question ' + i
							: '**Answer ' +
								i +
								'**\n\nFollow [the guide](https://example.org/guide).\n\n- First step\n- Second step'
				};
			}
		}
		localStorage.setItem(
			'DocsBot_bench_chatHistory',
			JSON.stringify(messages)
		);
		const original = window.fetch.bind(window);
		window.fetch = (url, options) => {
			if (!String(url).includes('/chat-agent'))
				return original(url, options);
			const stream = new ReadableStream({
				start(controller) {
					window.sendToken = (text) =>
						controller.enqueue(
							new TextEncoder().encode(
								'event: stream\ndata: ' + text + '\n\n'
							)
						);
				}
			});
			return Promise.resolve(
				new Response(stream, {
					headers: { 'Content-Type': 'text/event-stream' }
				})
			);
		};
	}, turns);
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.pathname === '/bench')
			return route.fulfill({
				contentType: 'text/html',
				body: '<div id="docsbot-widget-embed" style="height:650px"></div><script src="/chat.js"></script><script>DocsBotAI.mount({id:"test/bench",options:{isAgent:true,questions:[]}})</script>'
			});
		if (url.pathname === '/api/widget/test/bench')
			return route.fulfill({ json: mockWidgetConfig });
		return url.origin === origin ? route.continue() : route.abort();
	});
	await page.goto(origin + '/bench');
	const input = page.locator('textarea');
	await page.getByText('Answer ' + (turns - 1), { exact: true }).waitFor();
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Performance.enable');
	async function scriptMs() {
		const { metrics } = await cdp.send('Performance.getMetrics');
		return metrics.find((m) => m.name === 'ScriptDuration').value * 1000;
	}
	async function measure(step) {
		const samples = [];
		for (let i = 0; i < 6; i++) {
			const start = await scriptMs();
			for (let j = 0; j < 10; j++) await step(i * 10 + j);
			if (i) samples.push(((await scriptMs()) - start) / 10);
		}
		return samples.sort((a, b) => a - b)[2].toFixed(2);
	}
	await input.focus();
	const key = await measure(() => page.keyboard.type('a'));
	assert.equal(await input.inputValue(), 'a'.repeat(60));
	await input.press('Enter');
	await page.waitForFunction(() => window.sendToken !== undefined);
	const token = await measure((i) =>
		input.evaluate((el, i) => {
			const root = el.getRootNode();
			return new Promise((resolve, reject) => {
				const timeout = setTimeout(() => {
					observer.disconnect();
					reject(new Error('Missing streamed token ' + i));
				}, 5000);
				const observer = new MutationObserver(() => {
					if (
						!root
							.querySelector('.docsbot-chat-message-container')
							.textContent.includes('token' + i + '.')
					)
						return;
					clearTimeout(timeout);
					observer.disconnect();
					resolve();
				});
				observer.observe(root, {
					characterData: true,
					childList: true,
					subtree: true
				});
				window.sendToken('token' + i + '. ');
			});
		}, i)
	);
	console.log(
		turns,
		'prior turns:',
		key,
		'ms/key,',
		token,
		'ms/token (Chromium script time)'
	);
	await page.close();
}

try {
	for (const turns of [5, 25, 50]) await benchmark(turns);
} finally {
	await browser.close();
}
