# Quacc Attacc

Quacc Attacc is an OpenRCT2 plugin that turns the park's ducks into birds of prey. Open **Quacc Attacc** from the plugin menu.

## How it works

Click **Quacc Attacc** and every duck on screen swoops down on a park guest, grabs the guest by the hands with its feet and
flies off with the guest dangling below it in the pincer tool's "hanging" animation. After 15 to 35 seconds the duck lets go
and the guest falls back to the ground. A red "Ducks are attacking!" message is posted to the park messages.

- Ducks only let go where the pincer tool could place the guest. Anywhere else, they keep flying and try again 2 seconds later.
- While ducks attack, clicking a duck (or the guest it carries) makes it drop the guest right there. Press Esc to stop this
  for the rest of the attack.
- The **Quacc Attacc** button is disabled until the attack is over.

Guests are picked up and placed with the same game action as the pincer tool, so they are taken off rides and out of queues
properly.

## Requirements

Needs the duck scripting API (`positionFrozen`, `animationFrozen`, `animation`, `orientation`) from the OpenRCT2 build that
the Duck Editor plugin uses. Single player only: ducks and guests are moved directly by the plugin, which would desync in
multiplayer.

## Build

Install the dependencies with `npm install`.

- `npm run build:dev` builds an unminified development version into the OpenRCT2 plugin folder.
- `npm start` watches `src` and rebuilds the development version when source files change.
- `npm run build` creates a minified release build in `dist/QuaccAttacc.js`.

The development output path can be changed in `rollup.config.js`.
