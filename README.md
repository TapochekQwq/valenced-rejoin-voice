# Rejoin Voice for Valenced

Puts you back into your voice channel after the app reloads, for example after Reload App in Valenced.

The plugin remembers your voice channel while you are connected. After the app starts, it joins that channel again.
It does not rejoin when you left the channel yourself, or when the last confirmation is older than 90 seconds.

Turn the plugin off in Valenced, or use the switch in the plugin settings, to stop rejoining.

## Build

Push to `main`. GitHub Actions builds `tapochekqwq.rejoin-voice@<version>.zip` and attaches it to a release.
Local build: `bun install` then `./gradlew packageAllPlugins`.
