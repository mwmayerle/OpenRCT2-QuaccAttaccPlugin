import { button, Colour, compute, window } from "openrct2-flexui";
import { isAttacking, quaccAttacc, secondsLeft } from "../quaccAttacc";

const buttonPadding = 6; // Extra space around the button, on top of the window's own padding

export const quaccAttaccWindow = window({
	title: "Quacc Attacc",
	width: 160 + 2 * buttonPadding,
	height: 46 + 2 * buttonPadding,
	position: "center",
	padding: 8 + buttonPadding,
	colours: [Colour.Grey, Colour.Grey],
	content: [
		button({
			// While the ducks are out, count down until the button can be used again.
			text: compute(isAttacking, secondsLeft, (attacking, seconds) =>
				attacking ? `Quacc Attacc (${seconds}s)` : "Quacc Attacc"),
			height: 24,
			tooltip: "Send every duck on screen after a park guest",
			disabled: isAttacking,
			onClick: () => quaccAttacc()
		})
	]
});
