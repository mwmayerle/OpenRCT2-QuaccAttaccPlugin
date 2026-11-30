import { button, Colour, compute, horizontal, label, spinner, twoway, window } from "openrct2-flexui";
import { isAttacking, maxCarrySeconds, minCarrySeconds, startAttacc, stopAttacc } from "../quaccAttacc";

const buttonPadding = 6; // Extra space around the window's content, on top of the window's own padding
const longestCarrySeconds = 300;

export const quaccAttaccWindow = window({
	title: "Quacc Attacc",
	width: 160 + 2 * buttonPadding,
	height: "auto",
	position: "center",
	padding: 8 + buttonPadding,
	colours: [Colour.Grey, Colour.Grey],
	content: [
		horizontal([
			button({
				text: "Start Attacc",
				height: 24,
				tooltip: "Send every duck on screen after a park guest, and every duck that comes on screen until stopped",
				disabled: isAttacking,
				onClick: () => startAttacc()
			}),
			button({
				text: "Stop Attacc",
				height: 24,
				tooltip: "Stop the attack: ducks drop their guests and fly off",
				disabled: compute(isAttacking, attacking => !attacking),
				onClick: () => stopAttacc()
			})
		]),
		label({
			text: "Attacc Time",
			tooltip: "How long a duck carries its guest before dropping it: a random time between these two",
			padding: { top: 4 }
		}),
		horizontal([
			// The shortest time can never go above the longest, and the other way around.
			spinner({
				value: twoway(minCarrySeconds),
				minimum: 1,
				maximum: maxCarrySeconds,
				format: value => `${value}s`,
				tooltip: "Shortest time a duck carries its guest"
			}),
			label({ text: "to", width: 14, alignment: "centred" }),
			spinner({
				value: twoway(maxCarrySeconds),
				minimum: minCarrySeconds,
				maximum: longestCarrySeconds,
				format: value => `${value}s`,
				tooltip: "Longest time a duck carries its guest"
			})
		])
	]
});
