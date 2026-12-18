import { BaseClientSideWebPart } from '@microsoft/sp-webpart-base'
import { AadHttpClient } from '@microsoft/sp-http'
import {
	IPropertyPaneConfiguration,
	PropertyPaneDropdown,
	PropertyPaneSlider,
	PropertyPaneTextField
} from '@microsoft/sp-property-pane'

interface WebPartSettings {
	connectionId?: string
	heading?: string
	height?: number
	theme?: string
	welcome?: string
}
interface Session {
	connectionId: string
	id: string
	signature: string
	expiresAt: number
	identify: { name?: string; email?: string }
	storageScope: string
}
interface Widget {
	el?: HTMLElement
	mountSignedInline(host: HTMLElement, props: object): Promise<boolean | void>
	unmount(): Promise<unknown>
}
const tokenUrl = 'https://docsbot.ai/api/sharepoint/token'
let loading: Promise<Widget> | undefined
function loadWidget(): Promise<Widget> {
	const page = window as Window & { DocsBotAI?: Widget }
	if (page.DocsBotAI) return Promise.resolve(page.DocsBotAI)
	if (!loading)
		loading = new Promise<Widget>((resolve, reject) => {
			const script = document.createElement('script')
			script.src = 'https://widget.docsbot.ai/chat.js'
			script.onload = () => (page.DocsBotAI ? resolve(page.DocsBotAI) : reject())
			script.onerror = () => {
				loading = undefined
				reject()
			}
			document.head.appendChild(script)
		})
	return loading
}

export default class DocsBotWebPart extends BaseClientSideWebPart<WebPartSettings> {
	private generation = 0
	private timer?: number
	private active?: Widget
	private host?: HTMLElement

	protected onDispose(): void {
		this.clearChat()
	}
	private clearChat(): void {
		this.generation++
		window.clearTimeout(this.timer)
		if (this.active?.el && this.host?.contains(this.active.el)) void this.active.unmount()
		this.active = undefined
		this.host = undefined
		this.domElement.replaceChildren()
	}

	public render(): void {
		this.clearChat()
		const current = this.generation
		this.domElement.textContent = 'Connecting to DocsBot…'
		this.timer = window.setTimeout(() => this.failed(current), 30000)
		this.connect(current).catch(() => this.failed(current))
	}

	private failed(current: number, duplicate = false): void {
		if (this.generation !== current) return
		this.clearChat()
		this.domElement.textContent = duplicate
			? 'Only one DocsBot chat can run on this page. '
			: 'Employee chat unavailable. Check your sign-in and access. '
		const retry = document.createElement('button')
		retry.type = 'button'
		retry.textContent = 'Retry'
		retry.onclick = () => this.render()
		this.domElement.appendChild(retry)
	}

	private async connect(current: number): Promise<void> {
		// Public routing reference only. The exchange validates the signed Entra token.
		const connection = this.properties.connectionId?.trim()
		if (!connection || !/^[a-f0-9]{64}$/.test(connection)) {
			this.domElement.textContent = 'Enter the connection ID from DocsBot Deploy in the web part settings.'
			window.clearTimeout(this.timer)
			return
		}
		const endpoint = tokenUrl + '?connection=' + connection
		const info = await fetch(endpoint, { credentials: 'omit', redirect: 'error' })
		if (!info.ok) throw Error()
		const { audience, connectionId } = await info.json()
		if (connectionId !== connection || current !== this.generation) throw Error()
		if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(audience)) throw Error()
		const client = await this.context.aadHttpClientFactory.getClient('api://' + audience)
		const result = await client.post(endpoint, AadHttpClient.configurations.v1, {
			body: '',
			credentials: 'omit',
			redirect: 'error'
		})
		if (!result.ok) throw Error()
		const session: Session = await result.json()
		if (
			!/^[\w-]+\/[\w-]+$/.test(session.id) ||
			!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(session.signature) ||
			!/^[a-f0-9]{64}$/.test(session.storageScope) ||
			!Number.isInteger(session.expiresAt) ||
			session.connectionId !== connection
		)
			throw Error()
		// Response consistency only. DocsBot API verifies the actual signature.
		const payload = JSON.parse(
			atob(session.signature.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
		)
		if (payload.team_id + '/' + payload.bot_id !== session.id || payload.exp !== session.expiresAt)
			throw Error()
		const widget = await loadWidget()
		if (current !== this.generation) return
		const ttl = session.expiresAt * 1000 - Date.now()
		if (ttl < 10000 || ttl > 3610000) throw Error()
		if (widget.el || document.getElementById('docsbotai-root')) return this.failed(current, true)
		const { heading, height, theme, welcome } = this.properties
		this.domElement.replaceChildren()
		if (heading?.trim()) {
			const title = document.createElement('h2')
			title.textContent = heading.trim()
			title.style.overflowWrap = 'anywhere'
			this.domElement.appendChild(title)
		}
		const host = (this.host = document.createElement('div'))
		host.style.cssText = 'width:100%;max-width:100%;min-width:0;overflow:auto'
		host.style.height = Math.max(360, Math.min(900, Number(height) || 560)) + 'px'
		this.domElement.appendChild(host)
		this.active = widget
		const mounted = await widget.mountSignedInline(host, {
			id: session.id,
			signature: session.signature,
			identify: session.identify,
			options: {
				storageScope: session.storageScope,
				...(theme === 'light' || theme === 'dark' ? { theme } : {}),
				...(welcome?.trim() ? { labels: { firstMessage: welcome.trim() } } : {})
			}
		})
		if (current !== this.generation) return
		if (mounted === false || !widget.el || !host.contains(widget.el)) throw Error()
		window.clearTimeout(this.timer)
		this.timer = window.setTimeout(
			() => this.render(),
			Math.max(0, session.expiresAt * 1000 - Date.now() - 5000)
		)
	}

	protected getPropertyPaneConfiguration(): IPropertyPaneConfiguration {
		return {
			pages: [
				{
					groups: [
						{
							groupName: 'Connection',
							groupFields: [
								PropertyPaneTextField('connectionId', {
									label: 'DocsBot connection ID',
									description: 'Copy this public ID from Deploy → Microsoft SharePoint.'
								})
							]
						},
						{
							groupName: 'Display',
							groupFields: [
								PropertyPaneTextField('heading', { label: 'Heading' }),
								PropertyPaneSlider('height', {
									label: 'Height (px)',
									min: 360,
									max: 900,
									step: 10
								}),
								PropertyPaneDropdown('theme', {
									label: 'Theme',
									selectedKey: this.properties.theme || '',
									options: [
										{ key: '', text: 'DocsBot default' },
										{ key: 'light', text: 'Light' },
										{ key: 'dark', text: 'Dark' }
									]
								}),
								PropertyPaneTextField('welcome', {
									label: 'Welcome text for new chats',
									multiline: true
								})
							]
						}
					]
				}
			]
		}
	}
}
