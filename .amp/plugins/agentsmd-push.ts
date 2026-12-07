import type { PluginAPI, WebhookEvent, WebhookHandlerContext } from '@ampcode/plugin'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const description =
	'Receives GitHub push webhooks for agentsmd and asks the owning thread to sync skills and Global AGENTS.md after each push to main.'

const REPOSITORY = 'jorgerodrigues/agentsmd'
const BRANCH_REF = 'refs/heads/main'
const MAX_SEEN = 500

// Survives orb restarts: Amp restores .amp/in/orb-backup/ in a new orb.
const SEEN_FILE = join(
	process.env.AMP_WORKING_DIRECTORY ?? process.cwd(),
	'.amp/in/orb-backup/agentsmd-push-seen.json',
)

const URL_DIR = join(process.env.HOME ?? '/tmp', '.config/amp-webhooks')

type PushPayload = {
	ref?: unknown
	after?: unknown
	deleted?: unknown
	repository?: { full_name?: unknown }
}

function isPushPayload(value: unknown): value is PushPayload {
	return typeof value === 'object' && value !== null
}

function signatureIsValid(body: Uint8Array, header: string | undefined, secret: string): boolean {
	if (!header?.startsWith('sha256=')) return false
	const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
	const received = Buffer.from(header)
	return expected.length === received.length && timingSafeEqual(expected, received)
}

async function readSeen(): Promise<string[]> {
	try {
		const parsed: unknown = JSON.parse(await readFile(SEEN_FILE, 'utf8'))
		if (Array.isArray(parsed)) return parsed.filter((id): id is string => typeof id === 'string')
	} catch {
		// A missing or unreadable file means nothing was seen yet.
	}
	return []
}

async function markSeen(seen: string[], ids: string[]): Promise<void> {
	const next = [...seen, ...ids].slice(-MAX_SEEN)
	await mkdir(dirname(SEEN_FILE), { recursive: true })
	await writeFile(SEEN_FILE, JSON.stringify(next), { mode: 0o600 })
}

function syncPrompt(sha: string, deliveryID: string): string {
	return `A signed GitHub push to main of ${REPOSITORY} arrived (head commit ${sha}, delivery ${deliveryID}).

Run the agentsmd sync now. Read this thread's schedule with get_schedule and follow its saved prompt exactly: skills as an exact copy into the user-skills repository, then Global AGENTS.md, with notify_user on any failure or if agents.md is over 8,000 characters. Use the latest origin/main, which may already be newer than ${sha}. If the skills repository already matches, do not commit.

End with a short reply: what changed in skills by name, and whether Global AGENTS.md was updated.`
}

async function handlePush(amp: PluginAPI, event: WebhookEvent, ctx: WebhookHandlerContext): Promise<void> {
	const secret = process.env.AGENTSMD_WEBHOOK_SECRET
	if (!secret) {
		// Throwing retries the event, so a secret that arrives after a restart still gets it.
		throw new Error('AGENTSMD_WEBHOOK_SECRET is not set in this orb')
	}
	if (!signatureIsValid(event.body, event.headers['x-hub-signature-256'], secret)) {
		ctx.logger.log('Ignored webhook event with a missing or invalid signature', event.id)
		return
	}

	const githubEvent = event.headers['x-github-event']
	const deliveryID = event.headers['x-github-delivery'] ?? event.id
	if (githubEvent === 'ping') {
		ctx.logger.log('GitHub ping received', deliveryID)
		return
	}
	if (githubEvent !== 'push') return

	const seen = await readSeen()
	if (seen.includes(event.id) || seen.includes(deliveryID)) {
		ctx.logger.log('Ignored duplicate push event', event.id, deliveryID)
		return
	}

	let payload: unknown
	try {
		payload = JSON.parse(new TextDecoder().decode(event.body))
	} catch {
		ctx.logger.log('Ignored push event with a body that is not JSON', event.id)
		await markSeen(seen, [event.id, deliveryID])
		return
	}
	if (
		!isPushPayload(payload) ||
		payload.repository?.full_name !== REPOSITORY ||
		payload.ref !== BRANCH_REF ||
		payload.deleted === true ||
		typeof payload.after !== 'string' ||
		!/^[0-9a-f]{40}$/.test(payload.after)
	) {
		await markSeen(seen, [event.id, deliveryID])
		return
	}

	await ctx.thread.appendUserMessage(
		{ type: 'user-message', content: syncPrompt(payload.after, deliveryID) },
		{ steer: false },
	)
	await markSeen(seen, [event.id, deliveryID])
	amp.logger.log('Queued agentsmd sync for', payload.after)
}

export default async function (amp: PluginAPI) {
	try {
		const { url } = await amp.createWebhook({
			key: 'agentsmd-push',
			headers: ['x-hub-signature-256', 'x-github-event', 'x-github-delivery'],
			handler: (event, ctx) => handlePush(amp, event, ctx),
		})
		// The URL is a credential: keep it out of logs and the repository, readable only by the owner.
		await mkdir(URL_DIR, { recursive: true, mode: 0o700 })
		await writeFile(join(URL_DIR, 'agentsmd-push-url'), url, { mode: 0o600 })
	} catch (error) {
		amp.logger.log('agentsmd-push webhook not registered outside an orb thread:', error)
	}
}
