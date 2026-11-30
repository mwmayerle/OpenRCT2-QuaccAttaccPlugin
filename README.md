# Quacc Attacc

Quacc Attacc is an OpenRCT2 plugin that turns the park's ducks into birds of prey. Ducks swoop down on park guests, grab
them by the hands, fly around with them dangling below and then drop them somewhere else in the park. Now and then, a duck
carries its guest off the edge of the map and into the void.

## Requirements

- **OpenRCT2 develop build from 17 November 2026 or later** (plugin API version 125). The plugin uses the duck scripting API
  (`positionFrozen`, `animationFrozen`, `animation`, `orientation`) added in
  [OpenRCT2 #27276](https://github.com/OpenRCT2/OpenRCT2/pull/27276), which is not in a release yet. Development builds are
  available from [openrct2.io](https://openrct2.io/download/develop/) or through the launcher's develop channel.
- **Single player only.** The plugin moves ducks and guests directly, which would desync a multiplayer game, so it refuses to
  start an attack in multiplayer.

## Installation

1. Download `QuaccAttacc.js` from the [latest release](../../releases/latest).
2. Copy it into the OpenRCT2 `plugin` folder:
   - Windows: `Documents\OpenRCT2\plugin`
   - macOS: `~/Library/Application Support/OpenRCT2/plugin`
   - Linux: `~/.config/OpenRCT2/plugin`
3. Start OpenRCT2 and open **Quacc Attacc** from the map menu in the toolbar.

## How to use

- **Start Attacc** sends every duck on screen after a park guest. Until the attack is stopped, ducks that come on screen
  later join in as well. Each duck attacks once: after dropping its guest, it flies off.
- **Stop Attacc** ends the attack. Ducks on their way to a guest fly off and ducks carrying a guest drop it right where they
  are.
- **Attacc Time** sets how long a duck carries its guest: a random time between the two values, 5 to 20 seconds by default.
  Changes apply to ducks that join the attack afterwards.
- During an attack, click a duck (or the guest it carries) to make it drop the guest right there. Press Esc to stop this.

### What the ducks do

- Ducks on the water take off first, then swoop down on a random guest, preferring guests on screen.
- Ducks never go after guests the game won't let be picked up: guests on rides, inside shops, stalls and toilets, at the
  front of a queue, or buying something. Each guest is grabbed by one duck at a time.
- Ducks only drop a guest where the pincer tool could place it. Anywhere else, they keep flying and try again 2 seconds
  later. Dropped guests fall with the game's normal falling animation and speed.
- About one in ten ducks carries its guest to the nearest edge of the map instead. The guest is removed from the park, the
  same as a guest dropped into the void with the pincer tool.

Guests are picked up and put down with the same game action as the pincer tool. If the plugin is reloaded or a park is
loaded in the middle of an attack, guests left hanging in the air are dropped.

## Building from source

Install the dependencies with `npm install`.

- `npm run build:dev` builds an unminified development version into the OpenRCT2 plugin folder.
- `npm start` watches `src` and rebuilds the development version when source files change.
- `npm run build` creates a minified release build in `dist/QuaccAttacc.js`.

The development output path can be changed in `rollup.config.js`.

## License

MIT, see [LICENSE](LICENSE).
