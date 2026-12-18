import { chromium } from '@playwright/test'
import ts from 'typescript'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { mockWidgetConfig } from '../tests/accessibility/helpers/widgetMocks.mjs'

const code = ts.transpileModule(readFileSync('src/DocsBotWebPart.ts', 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
	const page = await browser.newPage()
	await page.routeWebSocket('**/*', (socket) => socket.close())
	page.setDefaultTimeout(8000)
	await page.clock.install()
	let requests = 0
	let exchanges = 0
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.pathname.endsWith('.js'))
			return route.fulfill({
				path: path.join(process.env.FIXTURE || '../build', path.basename(url.pathname))
			})
		if (url.hostname === 'example.sharepoint.com')
			return route.fulfill({
				contentType: 'text/html',
				body: '<main style="width:800px"></main><aside></aside>'
			})
		if (url.pathname === '/api/sharepoint/token') {
			exchanges++
			assert.equal(url.searchParams.get('connection'), 'b'.repeat(64))
			return route.fulfill({ json: { connectionId: 'b'.repeat(64), audience: '12345678-1234-1234-1234-123456789abc' } })
		}
		if (url.pathname === '/api/widget/team/bot') {
			requests++
			return route.fulfill({ json: { ...mockWidgetConfig, isAgent: true } })
		}
		return route.abort()
	})
	await page.goto('https://example.sharepoint.com/')
	page.on('pageerror', (error) => console.error(error.message))
	await page.evaluate((source) => {
		const exports = {}
		Function(
			'exports',
			'require',
			source
		)(exports, () => ({ BaseClientSideWebPart: class {}, AadHttpClient: { configurations: { v1: {} } } }))
		window.make = (selector) => {
			const part = new exports.default()
			part.domElement = document.querySelector(selector)
			part.properties = { connectionId: 'b'.repeat(64) }
			part.context = {
				aadHttpClientFactory: {
					getClient: async (resource) => {
						if (!resource.startsWith('api://12345678')) throw Error()
						return {
							post: async (url) => {
								if (new URL(url).searchParams.get('connection') !== 'b'.repeat(64)) throw Error()
								const expiresAt =
									Math.floor(Date.now() / 1000) + (window.mode === 'expired' ? -1 : 240)
								const body = { team_id: 'team', bot_id: 'bot', exp: expiresAt }
								const signature =
									'header.' + btoa(JSON.stringify(body)).replace(/=/g, '') + '.synthetic'
								return {
									ok: !['guest', 'tenant', 'group', 'denied'].includes(window.mode),
									json: async () => ({
										connectionId: window.mode === 'mismatch' ? 'c'.repeat(64) : 'b'.repeat(64),
										id: window.mode === 'wrong' ? 'team/other' : 'team/bot',
										signature:
											window.mode === 'missing'
												? undefined
												: window.mode === 'invalid'
													? 'bad'
													: signature,
										expiresAt,
										identify: { name: 'Test User' },
										storageScope: 'a'.repeat(64)
									})
								}
							}
						}
					}
				}
			}
			return part
		}
		window.part = make('main')
		part.properties = {}
		part.render()
	}, code)
	assert.equal(exchanges, 0)
	await page.evaluate(() => {
		part.properties = { connectionId: 'b'.repeat(64) }
		part.render()
	}, code)
	await page.getByText(mockWidgetConfig.labels.firstMessage).waitFor()
	await page.evaluate(() => {
		window.second = make('aside')
		second.render()
	})
	await page.locator('aside button').waitFor()
	assert.equal(await page.locator('#docsbotai-root').count(), 1)
	await page.evaluate(() => {
		second.onDispose()
		part.properties = { ...part.properties, height: 450, heading: 'Help', theme: 'dark', welcome: 'Custom welcome' }
		part.render()
	})
	await page.getByText('Custom welcome').waitFor()
	await page.locator('.docsbot-wrapper[data-docsbot-theme="dark"]').waitFor()
	for (const width of [800, 320]) {
		await page.locator('main').evaluate((el, w) => (el.style.width = w + 'px'), width)
		const box = await page.locator('.docsbot-iframe-box').boundingBox()
		assert.equal(box.width, width)
		assert.equal(box.height, 450)
		assert.equal(await page.locator('iframe').count(), 0)
	}
	assert.equal(requests, 2)
	const sent = page.waitForRequest((r) => r.url().endsWith('/chat-agent'))
	await page.evaluate(() => {
		void window.DocsBotAI.addUserMessage('Example question', true)
	})
	const message = await sent
	assert.ok(message.headers().authorization?.startsWith('Bearer header.'))
	assert.equal(message.postDataJSON().metadata.name, 'Test User')
	await page.evaluate(() => {
		window.mode = 'denied'
	})
	await page.clock.fastForward(236000)
	await page.locator('main button').waitFor()
	assert.equal(await page.locator('#docsbotai-root').count(), 0)
	for (const mode of ['guest', 'tenant', 'group', 'denied', 'mismatch', 'wrong', 'expired', 'invalid', 'missing']) {
		await page.evaluate((value) => {
			window.mode = value
			part.render()
		}, mode)
		await page.locator('main button').waitFor()
		assert.equal(await page.locator('#docsbotai-root').count(), 0)
	}
	await page.evaluate(() => {
		window.mode = 'ok'
	})
	await page.locator('main button').click()
	await page.getByText('Custom welcome').waitFor()
	await page.evaluate(() => part.onDispose())
	assert.equal(await page.locator('#docsbotai-root').count(), 0)
	console.log('Inline render, edits, duplicate, layout, denied sessions, retry and disposal passed')
} finally {
	await browser.close()
}
