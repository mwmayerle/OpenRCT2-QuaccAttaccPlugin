// Quacc Attacc: every duck on screen swoops down on a park guest, grabs the guest with its feet like a bird of prey, flies
// away with the guest dangling below it for a while (the "Attacc Time" in the window) and then lets go, so the guest falls back
// to the ground. About one in ten ducks instead carries its guest off the edge of the map, into the void, where the guest is
// removed from the game just like a guest dropped into the void with the pincer tool.
//
// Picking up and dropping goes through the same "peeppickup" game action as the pincer tool, so the guest is taken off rides
// and out of queues properly, and lands exactly like a guest dropped by the pincer. The pincer can only hold one guest per
// player, so after picking a guest up the pickup is cancelled again with a null location: that frees the pincer while leaving
// the guest in the "picked up" state, so every duck can carry its own guest. While carried, the guest is shown in the same
// "hanging" animation that the pincer tool shows, with its raised hands at the duck's feet. When the duck lets go, the guest is
// handed back to the game, which lets it fall with its normal falling animation and speed.
//
// Ducks go after any guest in the park, except guests the game will not let be picked up: guests on rides, inside shops and
// toilets, at the front of a queue, and so on.

import { store } from "openrct2-flexui";


const minimumApiVersion = 125; // First plugin API version with the duck scripting API (OpenRCT2 v0.5.8)
const audioApiVersion = 127; // First plugin API version with the audio scripting API (OpenRCT2 v0.5.8)
const screams: SoundName[] = ["scream_1", "scream_2", "scream_3", "scream_4", "scream_5", "scream_6", "scream_7", "scream_8"];

const ticksPerSecond = 40;
const dropRetryTicks = 2 * ticksPerSecond; // When the guest cannot be dropped here, try again after this long

const huntSpeed = 3; // Map units per tick while swooping down on the guest
const takeoffSpeed = 1.5; // Map units per tick while a duck on the water climbs out of it
const takeoffHeight = 64; // How high above the water a duck climbs before it swoops at its guest
const takeoffReach = 24; // How far towards its guest a duck moves while climbing out of the water
const waterAnimations = ["swim", "drink", "doubleDrink"]; // Duck animations of ducks that are on the water
const carrySpeed = 0.825; // Map units per tick while flying away with the guest (ducks normally fly at 0.5)
const voidChance = 0.1; // Share of the ducks that carry their guest into the void instead of dropping it
const voidSpeed = 8; // Map units per tick while carrying a guest into the void out of sight, so it does not take minutes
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

/** Whether the attack is on: from "Start Attacc" until "Stop Attacc". */
export const isAttacking = store<boolean>(false);
/** Whether the tool to make ducks drop their guests by clicking them is active. */
export const isSwatting = store<boolean>(false);
/** The shortest and longest time a duck carries its guest before dropping it, in seconds. */
export const minCarrySeconds = store<number>(5);
export const maxCarrySeconds = store<number>(20);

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
	/** Whether this duck carries its guest into the void instead of dropping it. */
	toVoid: boolean;
}

let attacks: Attack[] = [];
/** Ducks that joined the current attack, so ducks that dropped their guest and are flying off do not join again. */
let usedDuckIds: number[] = [];
let joinTicks = 0;
const joinIntervalTicks = ticksPerSecond; // How often ducks on screen that are not attacking yet are sent after a guest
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

function getDuck(id: number): Duck | null
{
	const entity = map.getEntity(id);
	return entity && entity.type === "duck" ? entity as Duck : null;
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
 * Whether the game would let this guest be picked up right now. It does not for guests on rides, inside shops, stalls and
 * toilets (which are rides too), at the front of a queue, walking into or out of a ride or the park, or buying something.
 * Asking the game is a query, so nothing changes and no error is shown.
 */
function canBePickedUp(guest: Guest): boolean
{
	let allowed = false;
	context.queryAction("peeppickup", { type: PickupType.pickup, id: guest.id, x: locationNull, y: 0, z: 0, playerId: playerId() },
		result => allowed = !result.error);
	return allowed;
}

/**
 * Whether the guest is in the park and somewhere on the map, which rules out guests sitting in ride vehicles. Cheap enough to
 * run for every guest in the park.
 */
function isInParkOnMap(guest: Guest): boolean
{
	return guest.isInPark && guest.x !== locationNull && guest.id !== null;
}

/**
 * Whether a duck can go after this guest right now: any guest in the park that is not on a ride or in a toilet or shop.
 */
function isTargetable(guest: Guest): boolean
{
	return isInParkOnMap(guest) && canBePickedUp(guest);
}

/**
 * All guests in the park that are somewhere on the map. Whether the game would let them be picked up is only asked for the
 * guests that ducks actually pick, as asking for every guest in a big park takes a while.
 */
function getCandidates(): Guest[]
{
	return map.getAllEntities("guest").filter(isInParkOnMap);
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
 * Picks a random guest that can be picked up, that no other duck is after or carrying, and that this duck has not failed to
 * pick up before. Guests on screen come first, so the attack happens where the player is looking; guests elsewhere in the
 * park are only picked when there are no free guests on screen.
 */
function findTarget(attack: Attack | null, candidates: Guest[] = getCandidates()): Guest | null
{
	const rejected = attack ? attack.rejected : [];
	const onScreen: Guest[] = [], offScreen: Guest[] = [];
	for (const guest of candidates)
	{
		if (!isTargeted(guest.id as number, attack) && rejected.indexOf(guest.id as number) < 0)
			(isOnScreen(guest) ? onScreen : offScreen).push(guest);
	}
	return pickRandom(onScreen) || pickRandom(offScreen);
}

/**
 * Picks a random guest from the list that the game lets be picked up right now. Removes the guests it tried from the list.
 */
function pickRandom(guests: Guest[]): Guest | null
{
	while (guests.length > 0)
	{
		const index = Math.floor(Math.random() * guests.length);
		const guest = guests[index];
		if (canBePickedUp(guest))
			return guest;
		guests.splice(index, 1); // On a ride, in a toilet or shop, ...: try another one
	}
	return null;
}

/**
 * Moves the duck a step towards the target and turns it to face where it is flying. Returns true when it arrived.
 */
function flyTowards(attack: Attack, duck: Duck, target: CoordsXYZ, speed: number): boolean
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

function hangGuestBelowDuck(attack: Attack, guest: Guest, duck: Duck): void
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

/**
 * Plays one of the game's ride screams at the guest's position, so it is quieter and panned when the guest is off to the side
 * or off screen. A slightly random playback speed makes repeated screams sound less alike. Silent on OpenRCT2 builds from
 * before the audio scripting API.
 */
function scream(guest: Guest): void
{
	if (context.apiVersion < audioApiVersion)
		return;
	const sound = screams[randomInt(0, screams.length - 1)];
	audio.playSound(sound, { x: guest.x, y: guest.y, z: guest.z }, randomBetween(0.9, 1.1));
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
			scream(carriedGuest);
			carriedGuest.animation = "hanging";
			carriedGuest.animationOffset = 0;
			attack.hangDepth = getHangDepth(carriedGuest);
			hangGuestBelowDuck(attack, carriedGuest, carryingDuck);

			carryingDuck.animation = "flyAway"; // Slow, heavy flaps while carrying
			if (attack.toVoid)
				// Fly off with the guest to the nearest edge of the map.
				attack.waypoint = getVoidPoint(carryingDuck, origin.z + randomInt(minFlightHeight, maxFlightHeight));
			else
			{
				// Fly off with the guest in a random direction.
				attack.heading = Math.random() * 2 * Math.PI;
				attack.waypoint = pickNextWaypoint(attack, carryingDuck);
			}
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
	scream(guest);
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

function updateHunting(attack: Attack, duck: Duck): void
{
	let guest = attack.guestId >= 0 ? getGuest(attack.guestId) : null;
	if (!guest || !isTargetable(guest))
	{
		guest = findTarget(attack);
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

function updateCarrying(attack: Attack, duck: Duck): void
{
	const guest = getGuest(attack.guestId);
	if (!guest)
	{
		releaseDuck(attack);
		endAttack(attack);
		return;
	}

	if (attack.toVoid)
	{
		const arrived = flyTowards(attack, duck, attack.waypoint, getVoidSpeed(attack));
		hangGuestBelowDuck(attack, guest, duck);
		animateHanging(attack, guest);
		if (arrived)
			vanish(attack, guest);
		return;
	}

	if (flyTowards(attack, duck, attack.waypoint, carrySpeed))
		attack.waypoint = pickNextWaypoint(attack, duck);
	hangGuestBelowDuck(attack, guest, duck);
	animateHanging(attack, guest);

	if (--attack.carryTicksLeft <= 0)
		tryToLetGo(attack, guest);
}

/**
 * The point above the void just past the nearest edge of the map: the outermost row of tiles, which is not part of the map.
 */
function getVoidPoint(from: CoordsXY, z: number): CoordsXYZ
{
	const size = map.size;
	const low = 16, highX = (size.x - 1) * 32 + 16, highY = (size.y - 1) * 32 + 16;
	const edges = [
		{ distance: from.x - low, x: low, y: from.y },
		{ distance: highX - from.x, x: highX, y: from.y },
		{ distance: from.y - low, x: from.x, y: low },
		{ distance: highY - from.y, x: from.x, y: highY }
	];
	let nearest = edges[0];
	for (const edge of edges)
	{
		if (edge.distance < nearest.distance)
			nearest = edge;
	}
	return { x: nearest.x, y: nearest.y, z };
}

/**
 * Ducks carry their guest into the void at the normal carrying speed while the player can see them, and hurry once they are
 * off screen, as the edge of the map can be far away.
 */
function getVoidSpeed(attack: Attack): number
{
	return isOnScreen(attack.position) ? carrySpeed : voidSpeed;
}

/**
 * The duck has carried its guest over the void: the guest is removed from the game, the same as a guest that falls into the
 * void, and the duck flies away.
 */
function vanish(attack: Attack, guest: Guest): void
{
	try
	{
		guest.remove();
	}
	catch
	{
		// The game would not remove the guest, so drop it instead.
		letGo(attack, guest);
		return;
	}
	releaseDuck(attack);
	endAttack(attack);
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

	// Ducks that came on screen during the attack, or that had no free guest yet, join in.
	if (++joinTicks >= joinIntervalTicks)
	{
		joinTicks = 0;
		sendDucksOnScreen();
	}
}

/**
 * Climbs out of the water with slow, heavy flaps, then starts swooping at the guest.
 */
function updateTakingOff(attack: Attack, duck: Duck): void
{
	if (flyTowards(attack, duck, attack.waypoint, takeoffSpeed))
	{
		attack.phase = "hunting";
		duck.animation = "flyToWater"; // Quick flaps while swooping
	}
}

/**
 * A random time to carry a guest for, between the shortest and longest "Attacc Time" set in the window.
 */
function getCarryTicks(): number
{
	const min = Math.max(1, Math.min(minCarrySeconds.get(), maxCarrySeconds.get()));
	const max = Math.max(min, maxCarrySeconds.get());
	return randomInt(min * ticksPerSecond, max * ticksPerSecond);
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
 * Sends the duck after a random guest. Returns false when there is no guest left for it, in which case the duck is left alone.
 */
function sendDuck(duck: Duck, candidates: Guest[]): boolean
{
	const position = { x: duck.x, y: duck.y, z: duck.z };
	const attack: Attack = {
		duckId: duck.id as number,
		guestId: -1,
		phase: "hunting",
		origin: position,
		waypoint: position,
		heading: 0,
		carryTicksLeft: getCarryTicks(),
		hangingTicks: 0,
		hangDepth: fallbackFeetToHands,
		position: position,
		rejected: [],
		toVoid: Math.random() < voidChance
	};
	const guest = findTarget(attack, candidates);
	if (!guest)
		return false;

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
	usedDuckIds.push(duck.id as number);
	return true;
}

interface SendResult
{
	onScreen: number;
	sent: number;
}

/**
 * Sends every duck on screen that has not joined the attack yet after a guest. Each duck is sent on its own, so that a duck without a free guest, or an error
 * with one duck, never keeps the other ducks from joining.
 */
function sendDucksOnScreen(): SendResult
{
	const result: SendResult = { onScreen: 0, sent: 0 };
	let candidates: Guest[] | null = null; // Looked up once, and only when there is a duck to send
	for (const entity of map.getAllEntities("duck"))
	{
		const duck = entity as Duck;
		if (duck.id === null || !isOnScreen(duck))
			continue;
		result.onScreen++;
		if (usedDuckIds.indexOf(duck.id) >= 0 || attacks.some(a => a.duckId === duck.id))
			continue;

		try
		{
			if (!candidates)
				candidates = getCandidates();
			if (sendDuck(duck, candidates))
				result.sent++;
		}
		catch
		{
			// Something went wrong with this duck; leave it out rather than keeping the other ducks from joining.
		}
	}
	return result;
}

/**
 * Starts the attack: every duck on screen is sent after a guest, and until the attack is stopped, ducks that come on screen
 * later, or that had no free guest yet, join in too (see onTick). Each duck joins once; after dropping its guest it flies off.
 */
export function startAttacc(): void
{
	if (isAttacking.get())
		return;

	// OpenRCT2 versions before v0.5.8 load the plugin but have no duck scripting API, so the ducks would not move.
	if (context.apiVersion < minimumApiVersion)
	{
		ui.showError("Quacc Attacc", "Requires OpenRCT2 v0.5.8 or later.");
		return;
	}

	// Ducks and guests are moved directly by this plugin on this computer only, which would desync a multiplayer game.
	if (network.mode !== "none")
	{
		ui.showError("Quacc Attacc", "Only works in single player games.");
		return;
	}

	usedDuckIds = [];
	joinTicks = 0;
	tickSubscription = context.subscribe("interval.tick", onTick);
	isAttacking.set(true);
	toggleSwatter(true);

	const result = sendDucksOnScreen();
	if (result.sent > 0)
		park.postMessage({ type: "blank", text: "{RED}Ducks are attacking!" });
	else if (result.onScreen === 0)
		park.postMessage({ type: "blank", text: "There are no ducks on screen yet. Ducks that come on screen will attack." });
	else
		park.postMessage({ type: "blank", text: "There are no guests the ducks can grab yet. The ducks will attack when there are." });
}

/**
 * Stops the attack: no more ducks join, ducks on their way to a guest fly off, and ducks carrying a guest drop it right
 * where they are.
 */
export function stopAttacc(): void
{
	if (tickSubscription)
	{
		tickSubscription.dispose();
		tickSubscription = null;
	}
	for (const attack of attacks.slice())
	{
		const guest = getGuest(attack.guestId);
		if (guest && (attack.phase === "carrying" || guest.getFlag("positionFrozen")))
			letGo(attack, guest);
		else
		{
			releaseDuck(attack);
			endAttack(attack);
		}
	}
	attacks = [];
	usedDuckIds = [];
	isAttacking.set(false);
	toggleSwatter(false);
}

/**
 * Lets go of guests that ducks were carrying when the plugin stopped, for example when the plugin is reloaded during an
 * attack or a park saved during an attack is loaded again. Such guests are still picked up, with their position and animation
 * frozen, so they would hang in the air on one frame of the hanging animation forever. They fall to the ground instead.
 * Attacks from before a park was loaded are forgotten, as their ducks and guests belong to the old park.
 */
export function releaseStrandedGuests(): void
{
	// The attacks belong to the old park, so forget them rather than stopping them.
	attacks = [];
	stopAttacc();

	for (const guest of map.getAllEntities("guest"))
	{
		if (guest.id !== null && guest.x !== locationNull && guest.animation === "hanging"
			&& guest.getFlag("positionFrozen") && guest.getFlag("animationFrozen"))
			land(guest, guest.z);
	}
}
