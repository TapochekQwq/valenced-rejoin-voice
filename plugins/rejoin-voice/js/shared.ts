export interface Settings {
	enabled: boolean
	/** Last voice channel seen, empty after you left on your own. */
	channelId: string
	/** Last time the channel was confirmed, in ms since epoch. */
	lastSeen: number
}

export const DefaultSettings: Settings = {
	enabled: true,
	channelId: '',
	lastSeen: 0,
}

/** A restart later than this after the last confirmation is not a reload. */
export const MAX_AGE_MS = 90_000
export const HEARTBEAT_MS = 10_000
export const RESTORE_TRIES = 45
