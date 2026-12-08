import { ToastActionCreators } from '@valenced/discord/actions'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import SettingsComponent from './settings'
import {
	DefaultSettings,
	HEARTBEAT_MS,
	MAX_AGE_MS,
	RESTORE_TRIES,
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
	Stores.ChannelStore as unknown as { getChannel(id: string): Channel | undefined }
const users = () =>
	Stores.UserStore as unknown as { getCurrentUser(): { id: string } | undefined }
const permissions = () =>
	Stores.PermissionStore as unknown as {
		can(permission: bigint, channel: Channel): boolean
	}
const selected = () =>
	Stores.SelectedChannelStore as unknown as { getVoiceChannelId(): string | null }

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

		// Channel to return to, only when the last confirmation is recent.
		const saved = read()
		const wanted =
			saved.enabled &&
			saved.channelId &&
			Date.now() - saved.lastSeen <= MAX_AGE_MS
				? saved.channelId
				: ''
		let restoring = Boolean(wanted)
		let tries = 0

		const remember = (channelId: string) =>
			write({ channelId, lastSeen: Date.now() })
		const forget = () => write({ channelId: '', lastSeen: 0 })

		const restoreTimer = setInterval(() => {
			if (!restoring) return clearInterval(restoreTimer)
			try {
				// Already connected, or you joined something yourself.
				if (selected().getVoiceChannelId()) {
					restoring = false
					return clearInterval(restoreTimer)
				}

				if (++tries > RESTORE_TRIES) {
					restoring = false
					return clearInterval(restoreTimer)
				}

				const channel = channels().getChannel(wanted)
				if (!channel || !voiceActions) return
				if (!isPrivate(channel) && !permissions().can(CONNECT, channel)) return

				restoring = false
				clearInterval(restoreTimer)
				voiceActions.selectVoiceChannel(wanted)
				ToastActionCreators.open(`rejoin-voice-${Date.now()}`, {
					text: 'Rejoined your voice channel',
					variant: 'success',
				})
			} catch (e) {
				self.reportError(e)
			}
		}, 1000)

		const heartbeat = setInterval(() => {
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
			getModules(withProps('selectVoiceChannel'), exports => {
				voiceActions = exports as VoiceActions
			}),
			onFluxEventDispatched<{ voiceStates: VoiceState[] }>(
				'VOICE_STATE_UPDATES',
				payload => {
					try {
						const me = users().getCurrentUser()?.id
						const mine = (payload.voiceStates ?? []).find(s => s.userId === me)
						if (mine && read().enabled) {
							if (mine.channelId) {
								// You joined a channel yourself: stop restoring.
								restoring = false
								remember(mine.channelId)
							} else if (mine.oldChannelId && !restoring) forget()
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
