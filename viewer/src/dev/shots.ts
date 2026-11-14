// Dev only, loaded with ?shots: an emulated Quest 3 (IWER) that browser automation drives to take screenshots.
// main.ts imports this behind import.meta.env.DEV, so production builds leave it, and IWER, out.
// The runner and the list of shots are in viewer/shots; see doc/screenshots.md.
import { metaQuest3, XRDevice } from 'iwer';
import * as THREE from 'three';

type Hand = 'left' | 'right';
type Vec = [number, number, number];
/** Degrees. Yaw turns left, pitch looks up, roll tilts left: the same as a head turning. */
type Turn = { yaw?: number; pitch?: number; roll?: number };
/** A pose in the headset's tracking space: metres above the floor, -z is straight ahead at the start. */
type Pose = { pos?: Vec } & Turn;

type Tako = {
  xr: Record<string, any>;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  current: () => { nav: unknown; group: THREE.Group } | null;
  tool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  open: (file: string) => Promise<void>;
};

const tako = () => (window as unknown as { __tako: Tako }).__tako;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(test: () => unknown, what: string, timeout = 120_000) {
  const start = performance.now();
  while (!test()) {
    if (performance.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

const quat = ({ yaw = 0, pitch = 0, roll = 0 }: Turn) => new THREE.Quaternion().setFromEuler(
  new THREE.Euler(THREE.MathUtils.degToRad(pitch), THREE.MathUtils.degToRad(yaw), THREE.MathUtils.degToRad(roll), 'YXZ'),
);

export function install() {
  const device = new XRDevice(metaQuest3, { stereoEnabled: false, fovy: THREE.MathUtils.degToRad(70) });
  device.installRuntime({ forceInstall: true });
  // The flat page hides the canvas; IWER shows it full window once a session starts.
  const style = document.createElement('style');
  style.textContent = 'canvas { display: block !important; } main, #VRButton { visibility: hidden; }';
  document.head.appendChild(style);

  const input = (hand: Hand | 'head') => (hand === 'head' ? device : device.controllers[hand]!);

  /** World point to tracking space: the app moves the rig, not the headset. */
  const local = (world: Vec) => tako().xr.rig.worldToLocal(new THREE.Vector3(...world));

  const api = {
    device,
    sleep,
    until,

    /** Opens a sample by file name; the first sample is already loading. */
    open: (file: string) => tako().open(file),

    /** Enters VR and waits until the user stands in the building and the view has faded in. */
    async enter() {
      await until(() => tako()?.current(), 'the model');
      document.getElementById('VRButton')!.click();
      const { xr } = tako();
      await until(() => xr.presenting && !xr.needsPlacement && xr.fade.describe().split(' ').every((part: string) => isNaN(Number(part)) || Number(part) === 0), 'the session to start');
      await until(() => tako().current()?.nav, 'the navmesh');
      await sleep(500);
    },

    pose(target: Hand | 'head', { pos, ...turn }: Pose) {
      const tracked = input(target);
      if (pos) tracked.position.set(...pos);
      const q = quat(turn);
      tracked.quaternion.set(q.x, q.y, q.z, q.w);
    },

    /**
     * Turns the head or a controller to face a world point, keeping its tracking position.
     * A controller's ray starts away from its tracked pose, so its aim is corrected until the ray itself goes through the point.
     */
    async aim(target: Hand | 'head', world: Vec) {
      const tracked = input(target);
      const from = new THREE.Vector3(tracked.position.x, tracked.position.y, tracked.position.z);
      const m = new THREE.Matrix4().lookAt(from, local(world), new THREE.Vector3(0, 1, 0));
      const q = new THREE.Quaternion().setFromRotationMatrix(m);
      tracked.quaternion.set(q.x, q.y, q.z, q.w);
      if (target === 'head') return;
      const { xr } = tako();
      const pointer = (xr.pointers as Array<{ ray: THREE.Object3D; source: XRInputSource | null }>)
        .find((p) => p.source?.handedness === target && p.source.targetRayMode === 'tracked-pointer');
      if (!pointer) return;
      const rig = xr.rig.getWorldQuaternion(new THREE.Quaternion());
      for (let step = 0; step < 4; step++) {
        await sleep(60);
        pointer.ray.updateWorldMatrix(true, false);
        const origin = pointer.ray.getWorldPosition(new THREE.Vector3());
        const actual = new THREE.Vector3(0, 0, -1).transformDirection(pointer.ray.matrixWorld);
        const wanted = new THREE.Vector3(...world).sub(origin).normalize();
        if (actual.angleTo(wanted) < 0.002) return;
        // The world-space correction, turned into tracking space.
        const delta = rig.clone().invert().multiply(new THREE.Quaternion().setFromUnitVectors(actual, wanted)).multiply(rig);
        const now = new THREE.Quaternion(tracked.quaternion.x, tracked.quaternion.y, tracked.quaternion.z, tracked.quaternion.w);
        const next = delta.multiply(now);
        tracked.quaternion.set(next.x, next.y, next.z, next.w);
      }
    },

    /** Vertical field of view in degrees; narrower for close-ups. */
    fov(degrees: number) {
      device.fovy = THREE.MathUtils.degToRad(degrees);
    },

    /**
     * Moves the user to the navigation point and heading with the longest views across the building,
     * so a shot isn't framed by a blank wall next to wherever the session starts. Rays that hit nothing count for nothing.
     */
    async openView() {
      const { xr, current } = tako();
      const model = current() as unknown as {
        points: Array<{ position: Vec }>;
        collision: { raycast(ray: THREE.Ray, far: number): { distance: number } | null };
      };
      const FAR = 25;
      const fan = [-0.5, -0.25, 0, 0.25, 0.5];
      let best: { at: THREE.Vector3; yaw: number; score: number } | null = null;
      for (const point of model.points) {
        const eye = new THREE.Vector3(point.position[0], point.position[1] + 1.6, point.position[2]);
        for (let k = 0; k < 16; k++) {
          const yaw = (k / 16) * Math.PI * 2;
          let score = 0;
          for (const offset of fan) {
            const a = yaw + offset;
            score += model.collision.raycast(new THREE.Ray(eye, new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a))), FAR)?.distance ?? 0;
          }
          if (!best || score > best.score) best = { at: new THREE.Vector3(...point.position), yaw, score };
        }
      }
      if (!best) throw new Error('the building has no navigation points');
      api.pose('head', { pos: [0, 1.65, 0] });
      await sleep(100);
      xr.placeHead(best.at, best.yaw);
      await sleep(300);
    },

    /** The building's navigation points (the mini model's pins), by name. */
    spots(): Array<{ name: string; type: string; level: number }> {
      const model = tako().current() as unknown as { points: Array<{ name: string; type: string; level: number }> };
      return model.points.map(({ name, type, level }) => ({ name, type, level }));
    },

    /**
     * Moves the user to a navigation point, facing the way its pin faces as pressing the pin does, then turned by `turn` degrees left.
     * `spot` is its index in `spots()` (`just shots --spots`), or its name for the first point with that name.
     */
    async goTo(spot: number | string, turn = 0) {
      const { xr, current } = tako();
      const model = current() as unknown as { points: Array<{ name: string; position: Vec; yaw: number }> };
      const point = typeof spot === 'number' ? model.points[spot] : model.points.find((p) => p.name === spot);
      if (!point) throw new Error(`no navigation point ${JSON.stringify(spot)}; \`just shots --spots\` lists them`);
      api.pose('head', { pos: [0, 1.65, 0] });
      await sleep(100);
      xr.placeHead(new THREE.Vector3(...point.position), point.yaw + THREE.MathUtils.degToRad(turn));
      await sleep(300);
    },

    /**
     * With the stick already forward, swings the controller until the teleport (right) or placement (left) aim
     * lands on valid floor between `near` and `far` metres away, preferring straight ahead.
     */
    async aimLanding(hand: Hand, near = 2, far = 6) {
      const { xr, camera } = tako();
      const aim = hand === 'right' ? xr.teleport : xr.placement;
      const head = camera.getWorldPosition(new THREE.Vector3());
      for (const yaw of [0, 10, -10, 20, -20, 30, -30, 45, -45]) {
        for (const pitch of [0, -10, 10, -20, 20, -30, -40]) {
          api.pose(hand, { yaw, pitch });
          await sleep(80);
          const destination = aim.destination as { point: THREE.Vector3; valid: boolean } | null;
          if (!destination?.valid) continue;
          const distance = Math.hypot(destination.point.x - head.x, destination.point.z - head.z);
          if (distance >= near && distance <= far) return;
        }
      }
      throw new Error('no valid landing in reach');
    },

    /** Trigger, squeeze, thumbstick, x-button, y-button, a-button, b-button; 0 to 1. */
    button(hand: Hand, id: string, value: number) {
      device.controllers[hand]!.updateButtonValue(id, value);
    },

    stick(hand: Hand, x: number, y: number) {
      device.controllers[hand]!.updateAxes('thumbstick', x, y);
    },

    /** What the head looks at, straight ahead, within `far` metres. */
    gaze(far = 30) {
      const { camera, xr } = tako();
      const ray = new THREE.Ray(camera.getWorldPosition(new THREE.Vector3()), camera.getWorldDirection(new THREE.Vector3()));
      const hit = xr.pickAt?.(ray);
      return hit && hit.point.distanceTo(ray.origin) <= far ? { point: hit.point.toArray() as Vec, id: hit.expressID as number } : null;
    },

    /** A point `distance` metres ahead of the head and `side` metres to its right, `height` above the floor it stands on. */
    ahead(distance: number, height = 0, side = 0): Vec {
      const { camera, xr } = tako();
      const dir = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
      const right = new THREE.Vector3(-dir.z, 0, dir.x);
      const at = camera.getWorldPosition(new THREE.Vector3()).addScaledVector(dir, distance).addScaledVector(right, side);
      at.y = xr.walking.floorY + height;
      return at.toArray() as Vec;
    },

    /** Places the station as the user does: left stick forward aims at the floor, letting go puts it there. */
    async placeStation(distance = 1.3) {
      api.pose('left', { pos: [-0.15, 1.2, -0.3] });
      await api.aim('left', api.ahead(distance));
      await sleep(200);
      api.stick('left', 0, -1);
      await sleep(400);
      api.stick('left', 0, 0);
      const { station } = tako().xr;
      await until(() => station.opened && station.mini.footprintRadius != null && station.arc.cards.length, 'the station');
      await sleep(800);
    },

    /** World positions of things worth framing; the parts of the station are null until it is placed. */
    where() {
      const { xr } = tako();
      const at = (object: THREE.Object3D | undefined) => (object?.visible !== false && object
        ? object.getWorldPosition(new THREE.Vector3()).toArray() as Vec : null);
      const panel = new THREE.Vector3();
      const { station } = xr;
      const opened = station.opened as boolean;
      return {
        panel: xr.controllerPanel.worldPosition(panel) ? panel.toArray() as Vec : null,
        table: opened ? station.anchor.toArray() as Vec : null,
        lip: opened ? at(station.controls.mesh) : null,
        pins: opened ? (station.mini.shown as Array<{ mesh: THREE.Object3D }>).map((pin) => at(pin.mesh)).filter((p): p is Vec => !!p) : [],
        cards: opened ? (station.arc.cards as Array<{ panel: { mesh: THREE.Object3D } }>).map((card) => at(card.panel.mesh)).filter((p): p is Vec => !!p) : [],
        change: xr.change ? xr.change.centre.toArray() as Vec : null,
      };
    },

    /** Runs a browser tool as the agent would. */
    tool: (name: string, args: Record<string, unknown>) => tako().tool(name, args),

    /** A wrist panel message, as the agent would leave it. */
    notify: (text: string, kind: 'working' | 'progress' | 'done' | 'error') => tako().xr.notify(text, kind),

    /** Sets the mini model's opacity as the lip's slider does. */
    opacity: (value: number) => tako().xr.station.controls.setOpacity(value),

    /** Presses a wrist panel button without aiming at it. */
    panel: (button: string) => tako().xr.onPanelButton(button),

    get xr() {
      return tako().xr;
    },
  };
  Object.assign(window, { __takoShots: api });
}
