// Quacc Attacc: every duck on screen swoops down on a park guest, grabs the guest with its feet like a bird of prey, flies
// away with the guest dangling below it for 15 to 35 seconds and then lets go, so the guest falls back to the ground.
//
// Picking up and dropping goes through the same "peeppickup" game action as the pincer tool, so the guest is taken off rides
// and out of queues properly, and lands exactly like a guest dropped by the pincer. The pincer can only hold one guest per
// player, so after picking a guest up the pickup is cancelled again with a null location: that frees the pincer while leaving
// the guest in the "picked up" state, so every duck can carry its own guest. While carried, the guest is shown in the same
// "hanging" animation that the pincer tool shows, with its raised hands at the duck's feet. When the duck lets go, the guest is
// handed back to the game, which lets it fall with its normal falling animation and speed.
//
// Ducks only go after guests in the park who are standing on a footpath, so never guests on rides or inside shops and toilets.

import { store } from "openrct2-flexui";

// Scripting properties added to ducks by the local OpenRCT2 fork.
interface AttackDuck extends Entity
{
	positionFrozen: boolean;
	animationFrozen: boolean;
	animation: string;
	orientation: number;
}

const ticksPerSecond = 40;
const minCarryTicks = 15 * ticksPerSecond;
const maxCarryTicks = 35 * ticksPerSecond;
const dropRetryTicks = 2 * ticksPerSecond; // When the guest cannot be dropped here, try again after this long

const huntSpeed = 3; // Map units per tick while swooping down on the guest
const takeoffSpeed = 1.5; // Map units per tick while a duck on the water climbs out of it
const takeoffHeight = 64; // How high above the water a duck climbs before it swoops at its guest
const takeoffReach = 24; // How far towards its guest a duck moves while climbing out of the water
const waterAnimations = ["swim", "drink", "doubleDrink"]; // Duck animations of ducks that are on the water
const carrySpeed = 0.825; // Map units per tick while flying away with the guest (ducks normally fly at 0.5)
const grabDistance = 8; // How close the duck needs to be to grab the guest
const minFlightHeight = 128; // How high above the pickup point the duck flies with the guest
const maxFlightHeight = 208;
const minLegLength = 12 * 32; // Distance between the points the duck flies to while carrying the guest
const maxLegLength = 24 * 32;
const maxTurn = Math.PI / 3; // How much the duck turns at most between legs, so it keeps flying away rather than circling
const hangingFrameTicks = 4; // Same speed as the pincer tool animation

// Sprites, to put the guest's hands at the duck's feet.
const duckSpriteBase = 23133; // SPR_DUCK
const duckFlyingFrames = [8, 9, 10, 11, 12, 13]; // Frames of the flying animations; each has 4 directions
const gripOverlap = 2; // Pixels the guest's hands overlap the duck's feet, so the duck holds on to them
const fallbackFeetToHands = 34; // Used when the sprite sizes cannot be read

const locationNull = -32768;

// Types of the "peeppickup" game action.
const PickupType = { pickup: 0, cancel: 1, place: 2 };

/** Whether ducks are attacking right now. */
export const isAttacking = store<boolean>(false);
/** Whether the tool to make ducks drop their guests by clicking them is active. */
export const isSwatting = store<boolean>(false);
/** Roughly how many seconds until every duck has dropped its guest, while ducks are attacking. */
export const secondsLeft = store<number>(0);

const swatterToolId = "quacc-swatter";

type Phase = "takingOff" | "hunting" | "busy" | "carrying";

interface Attack
{
	duckId: number;
	guestId: number;
	phase: Phase;
	/** Where the guest was picked up, used as a safe fallback when dropping fails. */
	origin: CoordsXYZ;
	/** Where the duck is flying to: the point above the water while taking off, or the next point while carrying. */
	waypoint: CoordsXYZ;
	/** Direction the duck is flying away in, in radians. */
	heading: number;
	carryTicksLeft: number;
	hangingTicks: number;
	/** How far the guest hangs below the duck, in map units. */
	hangDepth: number;
	/** Exact position of the duck; entity positions are whole numbers, which would round slow speeds up. */
	position: CoordsXYZ;
	/** Guests this duck failed to pick up, so it does not try them again. */
	rejected: number[];
}

let attacks: Attack[] = [];
let tickSubscription: IDisposable | null = null;
let duckFeetY: number | null = null;

interface PickupArgs
{
	type: number;
	id: number;
	x: number;
	y: number;
	z: number;
	playerId: number;
}

/**
 * Runs a "peeppickup" action, but asks the game first whether it would work. A failed action that is executed shows an error
 * window (for a guest that cannot be picked up that is "Can't place person here..."); a failed query does not.
 */
function runPickup(args: PickupArgs, callback?: (result: GameActionResult) => void): void
{
	context.queryAction("peeppickup", args, query =>
	{
		if (query.error)
		{
			if (callback)
				callback(query);
			return;
		}
		context.executeAction("peeppickup", args, callback);
	});
}

function playerId(): number
{
	return network.mode === "none" ? 0 : network.currentPlayer.id;
}

function getDuck(id: number): AttackDuck | null
{
	const entity = map.getEntity(id);
	return entity && entity.type === "duck" ? entity as AttackDuck : null;
}

function getGuest(id: number): Guest | null
{
	const entity = map.getEntity(id);
	return entity && entity.type === "guest" ? entity as Guest : null;
}

function randomInt(min: number, max: number): number
{
	return min + Math.floor(Math.random() * (max - min + 1));
}

function randomBetween(min: number, max: number): number
{
	return min + Math.random() * (max - min);
}

/**
 * Projects a map position onto the main viewport, the same way OpenRCT2 draws the map for each rotation.
 */
function isOnScreen(position: CoordsXYZ): boolean
{
	const viewport = ui.mainViewport;
	const { x, y, z } = position;
	let screenX: number, screenY: number;
	switch (viewport.rotation & 3)
	{
		case 0: screenX = y - x; screenY = (x + y) / 2 - z; break;
		case 1: screenX = -x - y; screenY = (y - x) / 2 - z; break;
		case 2: screenX = x - y; screenY = (-x - y) / 2 - z; break;
		default: screenX = x + y; screenY = (x - y) / 2 - z; break;
	}
	return screenX >= viewport.left && screenX <= viewport.right && screenY >= viewport.top && screenY <= viewport.bottom;
}

function distanceSquared(a: CoordsXY, b: CoordsXY): number
{
	const dx = a.x - b.x, dy = a.y - b.y;
	return dx * dx + dy * dy;
}

/**
 * The lowest point of the flying duck sprites (its feet), in screen pixels below the duck's position.
 */
function getDuckFeetY(): number | null
{
	if (duckFeetY !== null)
		return duckFeetY;

	let feet = Infinity;
	for (const frame of duckFlyingFrames)
	{
		for (let direction = 0; direction < 4; direction++)
		{
			const info = ui.imageManager.getImageInfo(duckSpriteBase + frame * 4 + direction);
			if (info)
				feet = Math.min(feet, info.offset.y + info.height);
		}
	}
	if (feet === Infinity)
		return null;
	duckFeetY = feet;
	return feet;
}

/**
 * How far below the duck the guest hangs, so that the hands of the guest's hanging sprite are at the duck's feet. On screen,
 * one map unit of height is one pixel.
 */
function getHangDepth(guest: Guest): number
{
	const feet = getDuckFeetY();
	let hands = Infinity;
	for (const id of guest.getAnimationSpriteIds("hanging", 0))
	{
		const info = ui.imageManager.getImageInfo(id);
		if (info)
			hands = Math.min(hands, info.offset.y);
	}
	if (feet === null || hands === Infinity)
		return fallbackFeetToHands;
	return feet - gripOverlap - hands;
}

/**
 * Whether the guest is in the park and standing on a footpath on park land. Guests on rides, inside shops and toilets, or
 * falling are not. The cheap checks go first and the tile is only looked up once, as this runs for every guest in the park.
 */
function isTargetable(guest: Guest): boolean
{
	if (!guest.isInPark || guest.x === locationNull || guest.id === null)
		return false;

	let onPath = false, owned = false;
	const tile = map.getTile(Math.floor(guest.x / 32), Math.floor(guest.y / 32));
	for (const element of tile.elements)
	{
		if (element.type === "surface")
			owned = (element as SurfaceElement).hasOwnership;
		// Guests on sloped paths are between the bottom and the top of the slope.
		else if (element.type === "footpath" && guest.z >= element.baseZ && guest.z <= element.baseZ + 16)
			onPath = true;
	}
	return onPath && owned;
}

interface Candidate
{
	guest: Guest;
	onScreen: boolean;
}

/**
 * All guests a duck could go after right now.
 */
function getCandidates(): Candidate[]
{
	const candidates: Candidate[] = [];
	for (const guest of map.getAllEntities("guest"))
	{
		if (isTargetable(guest))
			candidates.push({ guest, onScreen: isOnScreen(guest) });
	}
	return candidates;
}

function isTargeted(guestId: number, except: Attack | null): boolean
{
	for (const attack of attacks)
	{
		if (attack !== except && attack.guestId === guestId)
			return true;
	}
	return false;
}

/**
 * Finds the nearest guest that no other duck is after, preferring guests that are on screen.
 */
function findTarget(duck: AttackDuck, attack: Attack | null, candidates: Candidate[] = getCandidates()): Guest | null
{
	const rejected = attack ? attack.rejected : [];
	let best: Guest | null = null;
	let bestDistance = Infinity;
	let bestOnScreen = false;
	for (const { guest, onScreen } of candidates)
	{
		if (isTargeted(guest.id as number, attack) || rejected.indexOf(guest.id as number) >= 0)
			continue;

		const distance = distanceSquared(duck, guest);
		if ((onScreen && !bestOnScreen) || (onScreen === bestOnScreen && distance < bestDistance))
		{
			best = guest;
			bestDistance = distance;
			bestOnScreen = onScreen;
		}
	}
	return best;
}

/**
 * Moves the duck a step towards the target and turns it to face where it is flying. Returns true when it arrived.
 */
function flyTowards(attack: Attack, duck: AttackDuck, target: CoordsXYZ, speed: number): boolean
{
	const position = attack.position;
	// Follow the duck if something else moved it, such as the Duck Editor.
	if (Math.round(position.x) !== duck.x || Math.round(position.y) !== duck.y || Math.round(position.z) !== duck.z)
		attack.position = { x: duck.x, y: duck.y, z: duck.z };

	const from = attack.position;
	const dx = target.x - from.x, dy = target.y - from.y, dz = target.z - from.z;
	const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
	const arrived = distance <= speed;
	attack.position = arrived ? { x: target.x, y: target.y, z: target.z } : {
		x: from.x + dx / distance * speed,
		y: from.y + dy / distance * speed,
		z: from.z + dz / distance * speed
	};
	duck.x = Math.round(attack.position.x);
	duck.y = Math.round(attack.position.y);
	duck.z = Math.round(attack.position.z);

	// Duck directions: 0 = -x, 1 = +y, 2 = +x, 3 = -y.
	if (!arrived && (dx !== 0 || dy !== 0))
	{
		const direction = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
		const orientation = direction * 8;
		if (duck.orientation !== orientation)
			duck.orientation = orientation;
	}
	return arrived;
}

function hangGuestBelowDuck(attack: Attack, guest: Guest, duck: AttackDuck): void
{
	guest.x = duck.x;
	guest.y = duck.y;
	guest.z = duck.z - attack.hangDepth;
}

function animateHanging(attack: Attack, guest: Guest): void
{
	if (++attack.hangingTicks < hangingFrameTicks)
		return;

	attack.hangingTicks = 0;
	const length = guest.animationLength;
	if (length > 0)
		guest.animationOffset = (guest.animationOffset + 1) % length;
}

function getSurface(x: number, y: number): SurfaceElement | null
{
	const tile = map.getTile(Math.floor(x / 32), Math.floor(y / 32));
	for (const element of tile.elements)
	{
		if (element.type === "surface")
			return element as SurfaceElement;
	}
	return null;
}

function isOverParkLand(position: CoordsXY): boolean
{
	const mapSize = map.size;
	if (position.x < 32 || position.y < 32 || position.x >= (mapSize.x - 1) * 32 || position.y >= (mapSize.y - 1) * 32)
		return false;
	const surface = getSurface(position.x, position.y);
	return surface !== null && surface.hasOwnership;
}

/**
 * Picks the next point to fly to, roughly straight ahead so the duck flies away with the guest. Only park land is used, so
 * the guest can be dropped wherever the duck is when it lets go. When there is no park land ahead, the duck turns around.
 */
function pickNextWaypoint(attack: Attack, from: CoordsXYZ): CoordsXYZ
{
	for (let attempt = 0; attempt < 24; attempt++)
	{
		// Look straight ahead first, then turn more and more, until turning around completely.
		const turnLimit = attempt < 12 ? maxTurn : Math.PI;
		const heading = attack.heading + randomBetween(-turnLimit, turnLimit);
		const length = randomBetween(minLegLength, maxLegLength);
		const x = Math.round(from.x + Math.cos(heading) * length);
		const y = Math.round(from.y + Math.sin(heading) * length);
		if (isOverParkLand({ x, y }))
		{
			attack.heading = heading;
			return { x, y, z: attack.origin.z + randomInt(minFlightHeight, maxFlightHeight) };
		}
	}
	// No park land around: head back over the pickup point.
	attack.heading = Math.atan2(attack.origin.y - from.y, attack.origin.x - from.x);
	return { x: attack.origin.x, y: attack.origin.y, z: attack.origin.z + minFlightHeight };
}

/**
 * Finds the footpath the pincer tool would place a guest on at this position: the highest footpath below it.
 */
function getFootpathBelow(tile: Tile, z: number): FootpathElement | null
{
	let path: FootpathElement | null = null;
	for (const element of tile.elements)
	{
		if (element.type === "footpath" && element.baseZ <= z && (!path || element.baseZ > path.baseZ))
			path = element as FootpathElement;
	}
	return path;
}

/**
 * Where the pincer tool would place a guest dropped at this position: on the footpath below, or on the land otherwise.
 */
function getDropLocation(position: CoordsXYZ): CoordsXYZ
{
	const tile = map.getTile(Math.floor(position.x / 32), Math.floor(position.y / 32));
	const path = getFootpathBelow(tile, position.z);
	const surface = getSurface(position.x, position.y);
	return { x: position.x, y: position.y, z: path ? path.baseZ : surface ? surface.baseZ : 0 };
}

function setCarried(guest: Guest, carried: boolean): void
{
	guest.setFlag("positionFrozen", carried);
	guest.setFlag("animationFrozen", carried);
}

function endAttack(attack: Attack): void
{
	const index = attacks.indexOf(attack);
	if (index >= 0)
		attacks.splice(index, 1);
	stopIfDone();
}

/**
 * Lets the duck go, so it flies off the map the way ducks normally leave.
 */
function releaseDuck(attack: Attack): void
{
	const duck = getDuck(attack.duckId);
	if (duck)
	{
		duck.animation = "flyAway";
		duck.animationFrozen = false;
		duck.positionFrozen = false;
	}
}

function grab(attack: Attack, guest: Guest): void
{
	attack.phase = "busy";
	const origin = { x: guest.x, y: guest.y, z: guest.z };
	runPickup({ type: PickupType.pickup, id: attack.guestId, x: locationNull, y: 0, z: 0, playerId: playerId() }, result =>
	{
		if (result.error)
		{
			// This guest cannot be picked up right now (for example while on a ride), so look for another one.
			attack.rejected.push(attack.guestId);
			attack.guestId = -1;
			attack.phase = "hunting";
			return;
		}

		// Free the pincer again without dropping the guest, so other ducks (and the player) can pick up guests too.
		runPickup({ type: PickupType.cancel, id: attack.guestId, x: locationNull, y: 0, z: 0, playerId: playerId() }, () =>
		{
			attack.origin = origin;
			const carriedGuest = getGuest(attack.guestId);
			const carryingDuck = getDuck(attack.duckId);
			if (!carriedGuest || !carryingDuck)
			{
				if (carriedGuest)
				{
					carriedGuest.x = origin.x;
					carriedGuest.y = origin.y;
					land(carriedGuest, origin.z);
				}
				releaseDuck(attack);
				endAttack(attack);
				return;
			}

			setCarried(carriedGuest, true);
			carriedGuest.animation = "hanging";
			carriedGuest.animationOffset = 0;
			attack.hangDepth = getHangDepth(carriedGuest);
			hangGuestBelowDuck(attack, carriedGuest, carryingDuck);

			carryingDuck.animation = "flyAway"; // Slow, heavy flaps while carrying
			// Fly off with the guest in a random direction.
			attack.heading = Math.random() * 2 * Math.PI;
			attack.waypoint = pickNextWaypoint(attack, carryingDuck);
			attack.hangingTicks = 0;
			attack.phase = "carrying";
		});
	});
}

/**
 * Lets go of the guest: the duck flies off and the game takes the guest back from where it hangs, so it falls straight down
 * with the game's normal falling animation and speed, the same as a guest dropped by the pincer tool.
 */
function letGo(attack: Attack, guest: Guest): void
{
	releaseDuck(attack);
	attack.phase = "busy";
	land(guest, guest.z);
	endAttack(attack);
}

/**
 * Asks the game whether the pincer tool could place the guest below the duck. That needs the guest in the pincer, so it is
 * picked up into the pincer for the check and taken out of it again afterwards, still hanging from the duck. Lets go of the
 * guest when it can be placed, and tries again later otherwise.
 */
function tryToLetGo(attack: Attack, guest: Guest): void
{
	attack.phase = "busy";
	const id = attack.guestId;
	const location = getDropLocation(guest);

	const done = (canDrop: boolean): void =>
	{
		// Taking the guest out of the pincer leaves it nowhere, so hang it back below the duck.
		const carriedGuest = getGuest(id);
		const duck = getDuck(attack.duckId);
		if (!carriedGuest)
		{
			releaseDuck(attack);
			endAttack(attack);
			return;
		}
		if (duck)
			hangGuestBelowDuck(attack, carriedGuest, duck);
		else
		{
			carriedGuest.x = location.x;
			carriedGuest.y = location.y;
			carriedGuest.z = location.z + 32;
		}

		if (canDrop || !duck)
			letGo(attack, carriedGuest);
		else
		{
			attack.carryTicksLeft = dropRetryTicks;
			attack.phase = "carrying";
		}
	};

	if (!isOverParkLand(guest))
	{
		done(false);
		return;
	}

	runPickup({ type: PickupType.pickup, id, x: locationNull, y: 0, z: 0, playerId: playerId() }, pickup =>
	{
		if (pickup.error)
		{
			done(false);
			return;
		}
		context.queryAction("peeppickup", { type: PickupType.place, id, x: location.x, y: location.y, z: location.z, playerId: playerId() }, place =>
		{
			runPickup({ type: PickupType.cancel, id, x: locationNull, y: 0, z: 0, playerId: playerId() }, () =>
				done(!place.error));
		});
	});
}

/**
 * Puts the guest down at its current position and the given height, and hands it back to the game. This picks the guest up
 * into the pincer and cancels, which puts a guest back where it was 8 units higher and lets it fall from there; starting it
 * 8 units lower makes it land at exactly this height, without moving it to the middle of the tile like placing does.
 */
function land(guest: Guest, z: number): void
{
	setCarried(guest, false);
	const id = guest.id as number;
	const x = guest.x;
	guest.z = z - 8;
	runPickup({ type: PickupType.pickup, id, x: locationNull, y: 0, z: 0, playerId: playerId() }, pickup =>
	{
		if (!pickup.error)
			runPickup({ type: PickupType.cancel, id, x, y: 0, z: 0, playerId: playerId() });
	});
}

function updateHunting(attack: Attack, duck: AttackDuck): void
{
	let guest = attack.guestId >= 0 ? getGuest(attack.guestId) : null;
	if (!guest || !isTargetable(guest))
	{
		guest = findTarget(duck, attack);
		if (!guest)
		{
			releaseDuck(attack);
			endAttack(attack);
			return;
		}
		attack.guestId = guest.id as number;
		attack.hangDepth = getHangDepth(guest);
	}

	// Swoop down so the duck's feet reach the guest's raised hands.
	const target = { x: guest.x, y: guest.y, z: guest.z + attack.hangDepth };
	const arrived = flyTowards(attack, duck, target, huntSpeed);
	const closeEnough = distanceSquared(duck, target) <= grabDistance * grabDistance && Math.abs(duck.z - target.z) <= grabDistance;
	if (arrived || closeEnough)
		grab(attack, guest);
}

function updateCarrying(attack: Attack, duck: AttackDuck): void
{
	const guest = getGuest(attack.guestId);
	if (!guest)
	{
		releaseDuck(attack);
		endAttack(attack);
		return;
	}

	if (flyTowards(attack, duck, attack.waypoint, carrySpeed))
		attack.waypoint = pickNextWaypoint(attack, duck);
	hangGuestBelowDuck(attack, guest, duck);
	animateHanging(attack, guest);

	if (--attack.carryTicksLeft <= 0)
		tryToLetGo(attack, guest);
}

function onTick(): void
{
	// Copy, as attacks can end during the update.
	for (const attack of attacks.slice())
	{
		if (attack.phase === "busy")
			continue;

		const duck = getDuck(attack.duckId);
		if (!duck)
		{
			// The duck is gone, so the guest falls.
			const guest = attack.phase === "carrying" ? getGuest(attack.guestId) : null;
			if (guest)
				letGo(attack, guest);
			else
				endAttack(attack);
			continue;
		}

		if (attack.phase === "takingOff")
			updateTakingOff(attack, duck);
		else if (attack.phase === "hunting")
			updateHunting(attack, duck);
		else
			updateCarrying(attack, duck);
	}
	updateCountdown();
}

/**
 * Climbs out of the water with slow, heavy flaps, then starts swooping at the guest.
 */
function updateTakingOff(attack: Attack, duck: AttackDuck): void
{
	if (flyTowards(attack, duck, attack.waypoint, takeoffSpeed))
	{
		attack.phase = "hunting";
		duck.animation = "flyToWater"; // Quick flaps while swooping
	}
}

/**
 * Estimates how long until the last duck drops its guest: the time a hunting duck still needs to reach its guest, plus the
 * time each duck will carry its guest. It can go up a little when a guest cannot be dropped yet and the duck tries again.
 */
function updateCountdown(): void
{
	if (attacks.length === 0)
		return;

	let ticks = 0;
	for (const attack of attacks)
	{
		let left = Math.max(attack.carryTicksLeft, 0);
		if (attack.phase === "takingOff" || attack.phase === "hunting")
		{
			const guest = getGuest(attack.guestId);
			if (guest)
			{
				const dz = guest.z + attack.hangDepth - attack.position.z;
				left += Math.sqrt(distanceSquared(attack.position, guest) + dz * dz) / huntSpeed;
			}
			if (attack.phase === "takingOff")
				left += Math.abs(attack.waypoint.z - attack.position.z) / takeoffSpeed;
		}
		ticks = Math.max(ticks, left);
	}
	const seconds = Math.max(1, Math.ceil(ticks / ticksPerSecond));
	if (seconds !== secondsLeft.get())
		secondsLeft.set(seconds);
}

function stopIfDone(): void
{
	if (attacks.length === 0 && tickSubscription)
	{
		tickSubscription.dispose();
		tickSubscription = null;
		isAttacking.set(false);
		toggleSwatter(false);
	}
}

/**
 * Makes the duck drop its guest right where it is, when the clicked entity is a duck carrying a guest or a guest being
 * carried (which is the bigger thing to click on).
 */
function dropByClick(entityId: number): void
{
	for (const attack of attacks)
	{
		if (attack.phase !== "carrying" || (attack.duckId !== entityId && attack.guestId !== entityId))
			continue;

		const guest = getGuest(attack.guestId);
		if (guest)
			letGo(attack, guest);
		return;
	}
}

/**
 * Turns the tool on or off with which clicking a duck makes it drop its guest. A plugin cannot see normal clicks on ducks
 * (the game only makes them quack), so this needs a tool.
 */
export function toggleSwatter(active: boolean): void
{
	const tool = ui.tool;
	if (!active)
	{
		if (tool && tool.id === swatterToolId)
			tool.cancel();
		isSwatting.set(false);
		return;
	}
	if (!isAttacking.get())
		return;

	ui.activateTool({
		id: swatterToolId,
		cursor: "hand_point",
		filter: ["entity"],
		onDown: args =>
		{
			if (args.entityId !== undefined)
				dropByClick(args.entityId);
		},
		onFinish: () => isSwatting.set(false)
	});
	isSwatting.set(true);
}

/**
 * Sends every duck on screen after a guest. Returns how many ducks joined the attack.
 */
export function quaccAttacc(): number
{
	let started = 0;
	let ducksOnScreen = 0;
	let candidates: Candidate[] | null = null; // Looked up once, and only when there is a duck to send
	for (const entity of map.getAllEntities("duck"))
	{
		const duck = entity as AttackDuck;
		if (duck.id === null || !isOnScreen(duck))
			continue;
		ducksOnScreen++;
		if (attacks.some(a => a.duckId === duck.id))
			continue;

		const position = { x: duck.x, y: duck.y, z: duck.z };
		const attack: Attack = {
			duckId: duck.id,
			guestId: -1,
			phase: "hunting",
			origin: position,
			waypoint: position,
			heading: 0,
			carryTicksLeft: randomInt(minCarryTicks, maxCarryTicks), // Chosen up front so the countdown can include it
			hangingTicks: 0,
			hangDepth: fallbackFeetToHands,
			position: position,
			rejected: []
		};
		if (!candidates)
			candidates = getCandidates();
		const guest = findTarget(duck, attack, candidates);
		if (!guest)
			break; // No guests left to attack

		attack.guestId = guest.id as number;
		attack.hangDepth = getHangDepth(guest);
		duck.positionFrozen = true;
		duck.animationFrozen = false;
		if (waterAnimations.indexOf(duck.animation) >= 0)
		{
			// On the water: climb out of it first, a little towards the guest, with slow, heavy flaps.
			const dx = guest.x - duck.x, dy = guest.y - duck.y;
			const distance = Math.sqrt(dx * dx + dy * dy);
			const reach = distance > 0 ? Math.min(takeoffReach, distance) / distance : 0;
			attack.waypoint = { x: duck.x + dx * reach, y: duck.y + dy * reach, z: duck.z + takeoffHeight };
			attack.phase = "takingOff";
			duck.animation = "flyAway";
		}
		else
			duck.animation = "flyToWater"; // Quick flaps while swooping
		attacks.push(attack);
		started++;
	}

	if (ducksOnScreen === 0)
		park.postMessage({ type: "blank", text: "There are no ducks on screen right now." });
	else if (started > 0)
		park.postMessage({ type: "blank", text: "{RED}Ducks are attacking!" });
	if (attacks.length > 0 && !tickSubscription)
	{
		tickSubscription = context.subscribe("interval.tick", onTick);
		updateCountdown();
		isAttacking.set(true);
		toggleSwatter(true);
	}
	return started;
}

/**
 * Lets go of guests that ducks were carrying when the plugin stopped, for example when the plugin is reloaded during an
 * attack or a park saved during an attack is loaded again. Such guests are still picked up, with their position and animation
 * frozen, so they would hang in the air on one frame of the hanging animation forever. They fall to the ground instead.
 * Attacks from before a park was loaded are forgotten, as their ducks and guests belong to the old park.
 */
export function releaseStrandedGuests(): void
{
	attacks = [];
	stopIfDone();

	for (const guest of map.getAllEntities("guest"))
	{
		if (guest.id !== null && guest.x !== locationNull && guest.animation === "hanging"
			&& guest.getFlag("positionFrozen") && guest.getFlag("animationFrozen"))
			land(guest, guest.z);
	}
}
