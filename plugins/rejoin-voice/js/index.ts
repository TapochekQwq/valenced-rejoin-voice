import { ToastActionCreators } from '@valenced/discord/actions'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import SettingsComponent from './settings'
import {
	DefaultSettings,
	HEARTBEAT_MS,
	LEAVE_CONFIRM_MS,
	MAX_AGE_MS,
	RESTORE_TRIES,
	RETRY_GAP_MS,
} from './shared'
import type { Settings } from './shared'

const CHANNEL_TYPE_DM = 1
const CHANNEL_TYPE_GROUP_DM = 3
const CONNECT = BigInt(1) << BigInt(20)

type Channel = { id: string; type: number; name?: string }
type VoiceState = {
	userId: string
	channelId?: string | null
	oldChannelId?: string | null
}
type VoiceActions = { selectVoiceChannel(channelId: string | null): void }

const channels = () =>
	Stores.ChannelStore as unknown as {
		getChannel(id: string): Channel | undefined
	}
const users = () =>
	Stores.UserStore as unknown as {
		getCurrentUser(): { id: string } | undefined
	}
const permissions = () =>
	Stores.PermissionStore as unknown as {
		can(permission: bigint, channel: Channel): boolean
	}
const selected = () =>
	Stores.SelectedChannelStore as unknown as {
		getVoiceChannelId(): string | null
	}

const voiceStates = () =>
	Stores.VoiceStateStore as unknown as
		| {
				getVoiceStateForUser?(
					userId: string,
				): { channelId?: string | null } | undefined
		  }
		| undefined

const isPrivate = (channel: Channel) =>
	channel.type === CHANNEL_TYPE_DM || channel.type === CHANNEL_TYPE_GROUP_DM

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: {
		load: true,
		default: DefaultSettings,
	},
	start({ cleanup, jsonStorage, plugin: self }) {
		const read = (): Settings => ({ ...DefaultSettings, ...jsonStorage.cache })
		const write = (value: Partial<Settings>) =>
			jsonStorage.set(value).catch(e => self.reportError(e))

		let voiceActions: VoiceActions | undefined

		// Storage loads from disk asynchronously: until then `cache` only holds
		// the defaults, so nothing may be decided or written before `ready`.
		let ready = false
		let restoring = false
		let wanted = ''
		let reason = 'waiting'
		let tries = 0
		let attempted = false
		let lastAttempt = 0
		let leaveTimer: ReturnType<typeof setTimeout> | undefined

		const log = (...args: unknown[]) => console.log('[rejoin-voice]', ...args)

		const remember = (channelId: string) =>
			write({ channelId, lastSeen: Date.now() })
		const forget = () => write({ channelId: '', lastSeen: 0 })

		// What the server thinks: after a reload it keeps you in the channel for
		// a while, even though this session is not connected.
		const serverChannelId = () => {
			const me = users().getCurrentUser()?.id
			if (!me) return null
			return voiceStates()?.getVoiceStateForUser?.(me)?.channelId ?? null
		}

		const target = () => {
			const s = read()
			if (!s.enabled || !s.channelId) return ''
			if (Date.now() - s.lastSeen <= MAX_AGE_MS) return s.channelId
			// Too old to trust the timer, but the server still shows you there.
			return serverChannelId() === s.channelId ? s.channelId : ''
		}

		// Restore is armed whenever a channel is saved; target() decides if it is
		// still right to rejoin it.
		const arm = () => {
			if (ready) return
			ready = true
			const saved = read()
			restoring = Boolean(saved.enabled && saved.channelId)
			let server: string | null = null
			try {
				server = serverChannelId()
			} catch {}
			log('start', {
				armed: restoring,
				saved: saved.channelId || null,
				age: saved.lastSeen ? Date.now() - saved.lastSeen : null,
				server,
			})
		}
		if (jsonStorage.loaded) arm()
		else
			jsonStorage
				.get()
				.catch(e => self.reportError(e))
				.then(arm)

		const restoreTimer = setInterval(() => {
			if (!ready) return
			if (!restoring) return clearInterval(restoreTimer)
			try {
				// SelectedChannelStore is the source of truth for this session.
				const current = selected().getVoiceChannelId()
				if (current) {
					// Connected: our rejoin worked, or you joined something yourself.
					if (attempted && current === wanted) {
						log('rejoined', current)
						ToastActionCreators.open(`rejoin-voice-${Date.now()}`, {
							text: 'Rejoined your voice channel',
							variant: 'success',
						})
					}
					restoring = false
					return clearInterval(restoreTimer)
				}

				if (++tries > RESTORE_TRIES) {
					log('gave up', { attempted, reason })
					ToastActionCreators.open(`rejoin-voice-${Date.now()}`, {
						text: `Rejoin Voice: could not rejoin (${reason})`,
						variant: 'critical',
					})
					restoring = false
					return clearInterval(restoreTimer)
				}

				// Give the last attempt time to connect before trying again.
				if (Date.now() - lastAttempt < RETRY_GAP_MS) return

				wanted = target()
				if (!wanted) return void (reason = 'channel too old')
				const channel = channels().getChannel(wanted)
				if (!channel) return void (reason = 'channel not found')
				if (!voiceActions) return void (reason = 'voice module missing')
				if (!isPrivate(channel) && !permissions().can(CONNECT, channel))
					return void (reason = 'no permission')

				lastAttempt = Date.now()
				attempted = true
				reason = 'join did not connect'
				log('joining', wanted, `try ${tries}`)
				voiceActions.selectVoiceChannel(wanted)
			} catch (e) {
				self.reportError(e)
			}
		}, 1000)

		const heartbeat = setInterval(() => {
			if (!ready) return
			try {
				const mine = selected().getVoiceChannelId()
				if (mine && read().enabled) remember(mine)
			} catch (e) {
				self.reportError(e)
			}
		}, HEARTBEAT_MS)

		cleanup(
			() => clearInterval(restoreTimer),
			() => clearInterval(heartbeat),
			() => clearTimeout(leaveTimer),
			getModules(withProps('selectVoiceChannel'), exports => {
				voiceActions = exports as VoiceActions
			}),
			onFluxEventDispatched<{ voiceStates: VoiceState[] }>(
				'VOICE_STATE_UPDATES',
				payload => {
					if (!ready) return payload
					try {
						const me = users().getCurrentUser()?.id
						const mine = (payload.voiceStates ?? []).find(s => s.userId === me)
						if (mine && read().enabled) {
							if (mine.channelId) remember(mine.channelId)
							else if (mine.oldChannelId && !restoring) {
								// A reload tears the old session down and can emit a stale
								// "left" event, so only forget if we are still out later.
								clearTimeout(leaveTimer)
								leaveTimer = setTimeout(() => {
									try {
										if (!restoring && !selected().getVoiceChannelId()) {
											log('left voice, forgetting channel')
											forget()
										}
									} catch (e) {
										self.reportError(e)
									}
								}, LEAVE_CONFIRM_MS)
							}
						}
					} catch (e) {
						self.reportError(e)
					}
					return payload
				},
			),
		)
	},
	SettingsComponent,
})
