import { pluginVersion, pluginName, pluginAuthor } from "./pluginInfo";
import { releaseStrandedGuests } from "./quaccAttacc";
import { quaccAttaccWindow } from "./ui/window";

registerPlugin({
	name: pluginName,
	version: pluginVersion,
	authors: [ pluginAuthor ],
	type: "local",
	licence: "MIT",
	/**
	 * Needs the duck scripting API (`positionFrozen`, `animation`, `orientation`, ...) added in OpenRCT2 v0.5.8.
	 */
	targetApiVersion: 125,
	main: () =>
	{
		ui.registerMenuItem("Quacc Attacc", () => quaccAttaccWindow.open());

		// Free guests left hanging in the air by an attack that was cut short by a reload or a park load.
		releaseStrandedGuests();
		context.subscribe("map.changed", releaseStrandedGuests);
	}
});
